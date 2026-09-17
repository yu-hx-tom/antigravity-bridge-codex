import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { StringDecoder } from "node:string_decoder";
import { pipeline } from "node:stream/promises";
import {
  COMMON_MODEL_ALIASES,
  chooseDefaultModel,
  createActiveCodexConfig,
  createCodexApiAuth,
  createCodexProfile,
  createModelCatalog,
  createProxyConfig,
  extractProjectId,
  isAntigravityAccount,
  normalizeModels,
  parseQuotaPayload,
} from "./core.mjs";
import {
  applyFiles,
  atomicWrite,
  atomicWriteJson,
  createSnapshot,
  hashFile,
  sha256,
  restoreSnapshot,
  updateSnapshotState,
  verifySnapshot,
} from "./transaction.mjs";
import { readHistoryInventory } from "./history.mjs";
import { friendlyProxyError, modelCapabilities } from "./protocol.mjs";
import {
  identifyCountry,
  parseCustomIspText,
  parseCustomNodesList,
  isValidWorkingNode,
  parseSubscriptionDocument,
  findLocalRawProfileContent,
  scanLocalSubscriptionUrls,
  pickRecommendedNodes,
  buildPlanFromSelectedNodes,
  selectSingaporeRelay,
  findActivatedEgress,
  createXiyouOverrideScript,
  computeNodeFingerprint,
  patchXiyouPreferences,
  inspectXiyouPreferences,
} from "./subscription.mjs";
import { globalTelemetryCollector, extractOutputTokenUsage, estimateOutputTokensFromText } from "./telemetry.mjs";
import { redactSensitive as redact } from "./security.mjs";
import { parseXiyouPreferences } from "./xiyou-runtime.mjs";
import { EmbeddedMihomo, isUsableMihomoSource } from "./mihomo-core.mjs";

const execFileAsync = promisify(execFile);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const CLIPROXY_LOCK_PATH = path.join(ROOT, "cliproxy.lock.json");
const APP_VERSION = "0.5.1";
const UI_HOST = "127.0.0.1";
const UI_PORT = Number(process.env.BRIDGE_PORT || 8787);
const MIHOMO_CONTROLLER_PORT = 19090;
const DEFAULT_CHANNEL_LIMIT = 5;
const MAX_CHANNEL_LIMIT = 50;
const DEFAULT_CHANNEL_START_PORT = 17892;
const RESERVED_CHANNEL_PORTS = new Set([UI_PORT, 8317, MIHOMO_CONTROLLER_PORT]);
const DATA_DIR = path.resolve(
  process.env.BRIDGE_DATA_DIR
    || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "AntigravityCodexBridge"),
);
const SETTINGS_PATH = path.join(DATA_DIR, "settings.json");
const CONFIG_PATH = path.join(DATA_DIR, "config.yaml");
const AUTH_DIR = path.join(DATA_DIR, "auths");
const BIN_DIR = path.join(DATA_DIR, "bin");
const CATALOG_PATH = path.join(DATA_DIR, "codex-model-catalog.json");
const QUOTA_CACHE_PATH = path.join(DATA_DIR, "quota-cache.json");
const CODEX_HOME_DIR = path.join(DATA_DIR, "codex-home");
const ACTIVE_BACKUP_ROOT = path.join(DATA_DIR, "backups", "codex-live");
const CODEX_LAUNCHER_PATH = path.join(DATA_DIR, "launch-codex-api-service.cmd");
const CODEX_LAUNCHER_PS1_PATH = path.join(DATA_DIR, "launch-codex-api-service.ps1");
const MIHOMO_DIR = path.join(DATA_DIR, "mihomo");
const MIHOMO_SOURCE_PATH = path.join(MIHOMO_DIR, "source.yaml");
const embeddedMihomo = new EmbeddedMihomo({ rootDir: ROOT, dataDir: MIHOMO_DIR, controllerPort: MIHOMO_CONTROLLER_PORT });

const runtime = {
  settings: null,
  proxyProcess: null,
  proxyStartedAt: null,
  proxyStarting: false,
  shuttingDown: false,
  install: { running: false, message: "" },
  proxyCompatibility: { at: 0, value: null },
  logs: [],
  errors: [],
  quotas: {},
  lastQuotaSweep: 0,
  quotaRefreshing: false,
  codexLaunch: { running: false, message: "" },
  accountCache: { at: 0, value: [] },
  modelCache: { at: 0, value: [] },
  historyCache: { at: 0, value: null },
  egressPlan: [],
  candidateNodes: [],
  telemetry: {
    totalRequests: 0,
    totalTokens: 0,
    totalGenSeconds: 0,
    totalTtftMs: 0,
    avgTokensPerSec: 0,
    avgTtftMs: 0,
    lastTokensPerSec: 0,
    lastTtftMs: 0,
    lastActivityAt: null,
  },
};

function randomKey(prefix) {
  return `${prefix}_${crypto.randomBytes(24).toString("base64url")}`;
}

function detectCodexHome() {
  const explicit = process.env.BRIDGE_CODEX_HOME || process.env.CODEX_HOME;
  if (explicit) return path.resolve(explicit);
  const driveCandidate = path.join(path.parse(ROOT).root, "codex-home");
  if (fsSync.existsSync(path.join(driveCandidate, "config.toml"))) return driveCandidate;
  return path.join(os.homedir(), ".codex");
}

export function planChannelPorts({ channelLimit = DEFAULT_CHANNEL_LIMIT, manualPorts = [] } = {}) {
  const limit = Number(channelLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CHANNEL_LIMIT) {
    throw new Error(`独立通道数量必须在 1～${MAX_CHANNEL_LIMIT} 之间`);
  }

  const rawPorts = Array.isArray(manualPorts)
    ? manualPorts
    : String(manualPorts || "").split(/[,\s;，；]+/).filter(Boolean);
  const parsedPorts = rawPorts.map(Number);
  if (parsedPorts.some((port) => !Number.isInteger(port) || port < 1024 || port > 65535)) {
    throw new Error("手动端口必须是 1024～65535 之间的整数");
  }
  if (new Set(parsedPorts).size !== parsedPorts.length) {
    throw new Error("手动端口不能重复");
  }
  const reservedPort = parsedPorts.find((port) => RESERVED_CHANNEL_PORTS.has(port));
  if (reservedPort) {
    throw new Error(`端口 ${reservedPort} 已被 Bridge 或 Mihomo 保留`);
  }
  if (parsedPorts.length > limit) {
    throw new Error(`手动端口数量不能超过通道上限 ${limit}`);
  }

  const channelPorts = [...parsedPorts];
  const usedPorts = new Set(channelPorts);
  for (let port = DEFAULT_CHANNEL_START_PORT; channelPorts.length < limit && port <= 65535; port += 1) {
    if (RESERVED_CHANNEL_PORTS.has(port) || usedPorts.has(port)) continue;
    channelPorts.push(port);
    usedPorts.add(port);
  }
  if (channelPorts.length !== limit) throw new Error("可用本地端口不足，无法生成独立通道计划");

  return { channelLimit: limit, manualPorts: parsedPorts, channelPorts };
}

function defaultSettings() {
  return {
    proxyPort: 8317,
    proxyBinary: "",
    codexAppPath: "",
    codexHome: detectCodexHome(),
    quotaIntervalMinutes: 10,
    defaultModel: "",
    autoRoundRobin: true,
    activeAccountId: "",
    accountProxies: {},
    networkSettings: {
      mode: "isolated",
      backend: "embedded-mihomo",
      backendChoiceVersion: 1,
      channelLimit: DEFAULT_CHANNEL_LIMIT,
      manualPorts: [],
      channelPorts: planChannelPorts().channelPorts,
      subscriptionUrl: "",
      customIspText: "",
      customNodes: [],
      candidateNodes: [],
      nodeMeasurements: {},
      selectedNodes: [],
      egressPlan: [],
      pendingEgressPlan: [],
      activation: {
        state: "inactive",
        generationId: "",
        scriptHash: "",
        expectedPorts: [],
        preparedAt: null,
        writtenAt: null,
        verifiedAt: null,
        backupPath: "",
        failure: "",
      },
      lastSyncedAt: null,
      lastLatencyTestAt: null,
    },
    codexActiveBackup: "",
    codexApiPrepared: false,
    clientKey: randomKey("agc"),
    managementKey: randomKey("agm"),
    uiKey: randomKey("agui"),
  };
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, value) {
  await atomicWriteJson(filePath, value);
}

let settingsWriteOperation = Promise.resolve();

function saveSettings() {
  const snapshot = JSON.parse(JSON.stringify(runtime.settings));
  const pending = settingsWriteOperation.then(() => writeJson(SETTINGS_PATH, snapshot));
  settingsWriteOperation = pending.catch(() => {});
  return pending;
}

export function shouldMigrateLegacyBackend({ mihomoInstalled = false, backend = "", backendChoiceVersion = 0, activationState = "" } = {}) {
  return Boolean(mihomoInstalled)
    && Number(backendChoiceVersion || 0) < 1
    && backend !== "embedded-mihomo"
    && activationState !== "active";
}

async function rememberMihomoSource(sourceText, parsedNodes = []) {
  if (!isUsableMihomoSource(sourceText)) {
    await fs.rm(MIHOMO_SOURCE_PATH, { force: true }).catch(() => {});
    runtime.sourceSnapshot = null;
    return false;
  }
  await fs.mkdir(MIHOMO_DIR, { recursive: true });
  await atomicWrite(MIHOMO_SOURCE_PATH, String(sourceText));
  await fs.chmod(MIHOMO_SOURCE_PATH, 0o600).catch(() => {});
  runtime.sourceSnapshot = {
    sourceHash: crypto.createHash("sha256").update(String(sourceText), "utf8").digest("hex"),
    createdAt: new Date().toISOString(),
    parsedNodes,
  };
  return true;
}

async function readMihomoSource() {
  try {
    const text = await fs.readFile(MIHOMO_SOURCE_PATH, "utf8");
    if (isUsableMihomoSource(text)) return text;
  } catch {}
  throw new Error("缺少可供内置 Mihomo 使用的完整 Clash YAML。请先重新解析一次订阅链接");
}

async function initialize() {
  await Promise.all([
    fs.mkdir(DATA_DIR, { recursive: true }),
    fs.mkdir(AUTH_DIR, { recursive: true }),
    fs.mkdir(BIN_DIR, { recursive: true }),
    fs.mkdir(CODEX_HOME_DIR, { recursive: true }),
    fs.mkdir(MIHOMO_DIR, { recursive: true }),
  ]);
  const stored = await readJson(SETTINGS_PATH, {});
  const defaults = defaultSettings();
  runtime.settings = {
    ...defaults,
    ...stored,
    networkSettings: {
      ...defaults.networkSettings,
      ...(stored.networkSettings || {}),
    },
    clientKey: stored.clientKey || defaults.clientKey,
    managementKey: stored.managementKey || defaults.managementKey,
    uiKey: stored.uiKey || defaults.uiKey,
  };
  if (!["xiyouyun", "embedded-mihomo"].includes(runtime.settings.networkSettings.backend)) {
    runtime.settings.networkSettings.backend = "embedded-mihomo";
  }
  try {
    Object.assign(runtime.settings.networkSettings, planChannelPorts(runtime.settings.networkSettings));
  } catch {
    Object.assign(runtime.settings.networkSettings, planChannelPorts());
  }
  const storedNetworkSettings = stored.networkSettings || {};
  if (shouldMigrateLegacyBackend({
    mihomoInstalled: Boolean(embeddedMihomo.binaryPath),
    backend: runtime.settings.networkSettings.backend,
    backendChoiceVersion: storedNetworkSettings.backendChoiceVersion,
    activationState: runtime.settings.networkSettings.activation?.state,
  })) {
    runtime.settings.networkSettings.backend = "embedded-mihomo";
    runtime.settings.networkSettings.egressPlan = [];
    runtime.settings.networkSettings.pendingEgressPlan = [];
    runtime.settings.networkSettings.activation = { ...defaults.networkSettings.activation };
  }
  if (embeddedMihomo.binaryPath) runtime.settings.networkSettings.backendChoiceVersion = 1;
  const activationState = runtime.settings.networkSettings.activation?.state;
  const interruptedEmbedded = runtime.settings.networkSettings.backend === "embedded-mihomo"
    && ["prepared", "awaiting_save", "waiting_restart"].includes(activationState);
  if (activationState === "prepared" || interruptedEmbedded) {
    runtime.settings.networkSettings.pendingEgressPlan = [];
    runtime.settings.networkSettings.activation = { ...defaults.networkSettings.activation };
  }
  runtime.egressPlan = Array.isArray(runtime.settings.networkSettings.egressPlan)
    ? runtime.settings.networkSettings.egressPlan
    : [];
  runtime.candidateNodes = Array.isArray(runtime.settings.networkSettings.candidateNodes)
    ? runtime.settings.networkSettings.candidateNodes
    : [];
  runtime.quotas = await readJson(QUOTA_CACHE_PATH, {});
  await saveSettings();
  await recoverInterruptedTakeover();
}

function publicEgressPlan(plan = []) {
  return plan.map(({ sourceProxy, ...item }) => item);
}

function publicNetworkSettings(settings = {}) {
  const accountSettings = settings.accountSettings
    ? {
        apiBaseUrl: settings.accountSettings.apiBaseUrl || "",
        email: settings.accountSettings.email || "",
        hasSession: Boolean(settings.accountSettings.subscriptionUrl),
        lastSyncedAt: settings.accountSettings.lastSyncedAt || null,
      }
    : null;
  return {
    ...settings,
    accountSettings,
    egressPlan: undefined,
    mihomoInstalled: Boolean(embeddedMihomo.binaryPath),
    mihomoSourceAvailable: fsSync.existsSync(MIHOMO_SOURCE_PATH),
  };
}

function parseLogTelemetry(message) {
  // CLIProxy diagnostic log monitoring (不修改 canonical telemetry，保持诊断用途)
  const match = message.match(/\|\s*(2\d\d)\s*\|\s*([\d\.]+(?:ms|s|µs))\s*\|\s*[^|]+\|\s*POST\s+"([^"]+)"/i);
  if (match) {
    // 诊断日志保留，不污染真实 TelemetryCollector 数据
  }
}

function addLog(scope, message, level = "info") {
  parseLogTelemetry(message);
  runtime.logs.push({ time: new Date().toISOString(), scope, level, message: redact(message) });
  runtime.logs = runtime.logs.slice(-80);
}

function addError(scope, error) {
  const message = redact(error instanceof Error ? error.message : error);
  runtime.errors.push({ time: new Date().toISOString(), scope, message });
  runtime.errors = runtime.errors.slice(-20);
  addLog(scope, message, "error");
}

function publicSettings() {
  const { clientKey, managementKey, uiKey, ...safe } = runtime.settings;
  return { ...safe, networkSettings: publicNetworkSettings(safe.networkSettings) };
}

function validateSettings(input) {
  const next = { ...runtime.settings };
  if (input.proxyPort !== undefined) {
    const value = Number(input.proxyPort);
    if (!Number.isInteger(value) || value < 1024 || value > 65535) throw new Error("代理端口必须在 1024 到 65535 之间");
    next.proxyPort = value;
  }
  if (input.proxyBinary !== undefined) next.proxyBinary = String(input.proxyBinary).trim();
  if (input.codexAppPath !== undefined) next.codexAppPath = String(input.codexAppPath).trim();
  if (input.codexHome !== undefined) {
    const value = String(input.codexHome).trim();
    if (!path.isAbsolute(value)) throw new Error("Codex Home 必须是绝对路径");
    if (runtime.settings.codexActiveBackup && path.resolve(value) !== liveCodexHomePath()) {
      throw new Error("请先恢复当前 Codex 配置，再修改 Codex Home");
    }
    next.codexHome = path.resolve(value);
  }
  if (input.quotaIntervalMinutes !== undefined) {
    const value = Number(input.quotaIntervalMinutes);
    if (!Number.isInteger(value) || value < 5 || value > 60) throw new Error("额度检查间隔必须在 5 到 60 分钟之间");
    next.quotaIntervalMinutes = value;
  }
  if (input.defaultModel !== undefined) next.defaultModel = String(input.defaultModel).trim();
  return next;
}

function findOnPath(names) {
  const directories = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const directory of directories) {
    for (const name of names) {
      const candidate = path.join(directory.replace(/^"|"$/g, ""), name);
      if (fsSync.existsSync(candidate)) return candidate;
    }
  }
  return "";
}

function detectProxyBinary() {
  const candidates = [
    path.join(ROOT, "bin", "cli-proxy-api.exe"),
    path.join(BIN_DIR, "cli-proxy-api.exe"),
    runtime.settings.proxyBinary,
    findOnPath(["cli-proxy-api.exe", "CLIProxyAPI.exe", "cliproxyapi.exe"]),
  ].filter(Boolean);
  return candidates.find((candidate) => fsSync.existsSync(candidate)) || "";
}

async function findFile(directory, targetName) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await findFile(fullPath, targetName);
      if (nested) return nested;
    } else if (entry.name.toLowerCase() === targetName.toLowerCase()) {
      return fullPath;
    }
  }
  return "";
}

async function getPinnedRelease(architecture) {
  const lock = await readJson(CLIPROXY_LOCK_PATH, null);
  const assetLock = lock?.assets?.[architecture];
  if (!lock?.repository || !lock?.version || !lock?.tag || !assetLock?.binarySha256) {
    throw new Error(`CLIProxyAPI ${architecture} is not pinned in cliproxy.lock.json`);
  }
  const name = `CLIProxyAPI_${lock.version}_windows_${architecture}.zip`;
  return {
    lock,
    tagName: lock.tag,
    asset: {
      name,
      browser_download_url: `https://github.com/${lock.repository}/releases/download/${lock.tag}/${name}`,
      digest: assetLock.archiveSha256 ? `sha256:${assetLock.archiveSha256.toLowerCase()}` : "",
      binarySha256: assetLock.binarySha256.toLowerCase(),
    },
  };
}

async function installProxy() {
  if (runtime.install.running) throw new Error("核心正在安装，请稍候");
  if (await proxyHealth()) throw new Error("请先停止 CLIProxyAPI，再安装锁定版本");
  runtime.install = { running: true, message: "正在读取锁定版本" };
  try {
    const architecture = process.arch === "arm64" ? "arm64" : "amd64";
    const { lock, tagName, asset } = await getPinnedRelease(architecture);
    if (new URL(asset.browser_download_url).hostname !== "github.com") throw new Error("下载地址不是受信任的 GitHub 地址");

    runtime.install.message = `正在下载 ${asset.name}`;
    const downloadResponse = await fetch(asset.browser_download_url, {
      headers: { "User-Agent": "AntigravityCodexBridge" },
      signal: AbortSignal.timeout(180_000),
    });
    if (!downloadResponse.ok) throw new Error(`下载失败，HTTP ${downloadResponse.status}`);
    const archive = Buffer.from(await downloadResponse.arrayBuffer());
    const expectedDigest = String(asset.digest || "").replace(/^sha256:/i, "").toLowerCase();
    if (expectedDigest) {
      const actualDigest = crypto.createHash("sha256").update(archive).digest("hex");
      if (actualDigest !== expectedDigest) throw new Error("安装包 SHA-256 校验失败");
    }

    const tempRoot = path.join(DATA_DIR, `install-${Date.now()}`);
    const archivePath = path.join(tempRoot, asset.name);
    const extractPath = path.join(tempRoot, "extracted");
    await fs.mkdir(extractPath, { recursive: true });
    await fs.writeFile(archivePath, archive);
    runtime.install.message = "正在解压核心";
    await execFileAsync("tar.exe", ["-xf", archivePath, "-C", extractPath], { windowsHide: true, timeout: 60_000 });
    const sourceBinary = await findFile(extractPath, "cli-proxy-api.exe");
    if (!sourceBinary) throw new Error("安装包中未找到 cli-proxy-api.exe");
    const binary = await fs.readFile(sourceBinary);
    const binaryDigest = crypto.createHash("sha256").update(binary).digest("hex");
    if (binaryDigest !== asset.binarySha256) {
      throw new Error("CLIProxyAPI binary SHA-256 does not match cliproxy.lock.json");
    }
    const destination = path.join(BIN_DIR, "cli-proxy-api.exe");
    await atomicWrite(destination, binary);
    await fs.rm(tempRoot, { recursive: true, force: true });
    runtime.settings.proxyBinary = destination;
    await saveSettings();
    runtime.proxyCompatibility = { at: 0, value: null };
    await writeJson(path.join(BIN_DIR, "version.json"), {
      version: lock.version,
      tag: lock.tag,
      commit: lock.commit,
      binarySha256: binaryDigest,
      installedAt: new Date().toISOString(),
    });
    addLog("install", `CLIProxyAPI ${tagName} 安装完成`);
    return { version: tagName, binaryPath: destination };
  } catch (error) {
    addError("install", error);
    throw error;
  } finally {
    runtime.install = { running: false, message: "" };
  }
}

async function canConnect(port, timeoutMs = 700) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const finish = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function proxyRequest(endpoint, { method = "GET", body, management = false, timeout = 15_000 } = {}) {
  const prefix = management ? "/v0/management" : "";
  const key = management ? runtime.settings.managementKey : runtime.settings.clientKey;
  const response = await fetch(`http://127.0.0.1:${runtime.settings.proxyPort}${prefix}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { raw: text };
  }
  if (!response.ok) {
    const detail = payload?.error?.message || payload?.error || payload?.message || text || `HTTP ${response.status}`;
    const retryAfter = response.headers.get("retry-after") ? Number(response.headers.get("retry-after")) * 1000 : undefined;
    const error = new Error(friendlyProxyError(response.status, detail, retryAfter));
    error.status = response.status;
    error.upstreamDetail = redact(detail);
    throw error;
  }
  return payload;
}

async function proxyHealth() {
  try {
    await proxyRequest("/v1/models", { timeout: 1_500 });
    return true;
  } catch {
    return false;
  }
}

async function waitForProxy(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await proxyHealth()) return;
    if (runtime.proxyProcess?.exitCode !== null) throw new Error(`CLIProxyAPI 已退出，代码 ${runtime.proxyProcess.exitCode}`);
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error("CLIProxyAPI 启动超时，请查看运行日志");
}

async function writeProxyConfig() {
  await fs.writeFile(CONFIG_PATH, createProxyConfig({
    port: runtime.settings.proxyPort,
    authDir: AUTH_DIR,
    clientKey: runtime.settings.clientKey,
    managementKey: runtime.settings.managementKey,
    defaultModel: runtime.settings.defaultModel || "gemini-3.7-flash-high",
  }), "utf8");
}

async function startProxy() {
  if (await proxyHealth()) return { running: true, managed: Boolean(runtime.proxyProcess), reused: true };
  if (runtime.proxyStarting) throw new Error("核心正在启动，请稍候");
  if (await canConnect(runtime.settings.proxyPort)) throw new Error(`端口 ${runtime.settings.proxyPort} 已被其他程序占用`);
  const compatibility = await inspectProxyCompatibility(true);
  if (!compatibility.installed) throw new Error("发布包缺少固定版本的 CLIProxyAPI 核心，请重新安装完整发布包");
  if (!compatibility.compatible) {
    throw new Error(`CLIProxyAPI 完整性校验失败，拒绝启动（需要 ${compatibility.expectedSha256 || "锁定版本"}，实际 ${compatibility.binarySha256 || "未知"}）`);
  }
  const binary = compatibility.binaryPath;

  runtime.proxyStarting = true;
  try {
    await writeProxyConfig();
    const child = spawn(binary, ["--config", CONFIG_PATH], {
      cwd: DATA_DIR,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.bridgeReady = false;
    runtime.proxyProcess = child;
    runtime.proxyStartedAt = new Date().toISOString();
    child.stdout.on("data", (chunk) => addLog("core", chunk.toString("utf8").trim()));
    child.stderr.on("data", (chunk) => addLog("core", chunk.toString("utf8").trim(), "warn"));
    child.once("exit", (code, signal) => {
      addLog("core", `核心已退出（code=${code ?? "-"}, signal=${signal ?? "-"}）`, code ? "error" : "info");
      runtime.proxyProcess = null;
      runtime.proxyStartedAt = null;
      void (async () => {
        if (child.bridgeReady && !runtime.shuttingDown && runtime.settings.codexActiveBackup) {
          await restoreCodexConfig();
        }
      })().catch((error) => addError("recovery", error));
    });
    child.once("error", (error) => addError("core", error));
    await waitForProxy();
    child.bridgeReady = true;
    await fs.rm(CONFIG_PATH, { force: true });
    addLog("core", `服务已监听 127.0.0.1:${runtime.settings.proxyPort}`);
    runtime.accountCache.at = 0;
    runtime.modelCache.at = 0;
    return { running: true, managed: true, reused: false };
  } catch (error) {
    if (runtime.proxyProcess && runtime.proxyProcess.exitCode === null) runtime.proxyProcess.kill();
    runtime.proxyProcess = null;
    runtime.proxyStartedAt = null;
    await fs.rm(CONFIG_PATH, { force: true });
    addError("core", error);
    throw error;
  } finally {
    runtime.proxyStarting = false;
  }
}

async function stopProxy() {
  if (!runtime.proxyProcess) {
    if (await proxyHealth()) throw new Error("当前端口上的服务不是由本次工具进程启动，无法安全停止");
    return { running: false };
  }
  const child = runtime.proxyProcess;
  child.kill();
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 3_000)),
  ]);
  runtime.proxyProcess = null;
  runtime.proxyStartedAt = null;
  addLog("core", "服务已停止");
  return { running: false };
}

async function inspectProxyCompatibility(force = false) {
  if (!force && runtime.proxyCompatibility.value && Date.now() - runtime.proxyCompatibility.at < 30_000) {
    return runtime.proxyCompatibility.value;
  }
  const architecture = process.arch === "arm64" ? "arm64" : "amd64";
  const lock = await readJson(CLIPROXY_LOCK_PATH, null);
  const binaryPath = detectProxyBinary();
  if (!binaryPath) {
    const value = { installed: false, compatible: false, pinnedVersion: lock?.version || null };
    runtime.proxyCompatibility = { at: Date.now(), value };
    return value;
  }
  const binarySha256 = await hashFile(binaryPath);
  const expectedSha256 = lock?.assets?.[architecture]?.binarySha256?.toLowerCase() || null;
  let output = "";
  if (expectedSha256 && binarySha256 === expectedSha256) {
    try {
      const result = await execFileAsync(binaryPath, ["-h"], { windowsHide: true, timeout: 5_000 });
      output = `${result.stdout || ""}\n${result.stderr || ""}`;
    } catch (error) {
      output = `${error.stdout || ""}\n${error.stderr || ""}`;
    }
  }
  const installedVersion = output.match(/CLIProxyAPI Version:\s*([^,\s]+)/i)?.[1] || null;
  const installedCommit = output.match(/Commit:\s*([^,\s]+)/i)?.[1] || null;
  const value = {
    installed: true,
    compatible: Boolean(expectedSha256 && binarySha256 === expectedSha256),
    binaryPath,
    pinnedVersion: lock?.version || null,
    pinnedCommit: lock?.commit || null,
    installedVersion,
    installedCommit,
    binarySha256,
    expectedSha256,
  };
  runtime.proxyCompatibility = { at: Date.now(), value };
  return value;
}

async function getHistory(force = false) {
  if (!force && runtime.historyCache.value && Date.now() - runtime.historyCache.at < 10_000) {
    return runtime.historyCache.value;
  }
  const value = await readHistoryInventory(liveCodexHomePath());
  runtime.historyCache = { at: Date.now(), value };
  return value;
}

function extractCleanEmail(raw) {
  if (!raw) return "";
  let str = String(raw).replace(/\.json$/i, "").replace(/^antigravity-/i, "");
  const match = str.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  if (match) {
    let email = match[1];
    if (email.endsWith(".json")) email = email.slice(0, -5);
    return email.replace(/^antigravity-/i, "");
  }
  return str;
}

function getAntigravityCockpitQuotaSummary(rawEmail) {
  try {
    const clean = extractCleanEmail(rawEmail);
    const dir = path.join(os.homedir(), ".antigravity_cockpit", "cache", "quota_api_v1_desktop", "authorized");
    if (!fsSync.existsSync(dir)) return null;

    if (clean) {
      const hash = crypto.createHash("sha256").update(clean).digest("hex");
      const directPath = path.join(dir, `${hash}.json`);
      if (fsSync.existsSync(directPath)) {
        const data = JSON.parse(fsSync.readFileSync(directPath, "utf8"));
        if (data?.payload?.quota_summary) return data.payload.quota_summary;
      }
    }

    const files = fsSync.readdirSync(dir);
    for (const f of files) {
      if (f.endsWith(".json")) {
        try {
          const data = JSON.parse(fsSync.readFileSync(path.join(dir, f), "utf8"));
          if (data?.email && clean && (data.email.toLowerCase() === clean.toLowerCase() || data.email.includes(clean))) {
            if (data?.payload?.quota_summary) return data.payload.quota_summary;
          }
          if (files.length === 1 && data?.payload?.quota_summary) {
            return data.payload.quota_summary;
          }
        } catch {}
      }
    }
  } catch {}
  return null;
}

async function getAccounts(force = false) {
  if (!await proxyHealth()) return [];
  if (!force && Date.now() - runtime.accountCache.at < 3_000) return runtime.accountCache.value;
  const payload = await proxyRequest("/auth-files", { management: true });
  const accounts = (payload.files || [])
    .filter(isAntigravityAccount)
    .map((account) => {
      const rawEmail = account.email || account.name || account.id;
      let q = runtime.quotas[account.auth_index] || null;
      if (q) {
        if (!q.summary) {
          q.summary = getAntigravityCockpitQuotaSummary(rawEmail);
        }
      } else {
        const summary = getAntigravityCockpitQuotaSummary(rawEmail);
        if (summary) {
          q = {
            status: "reported",
            fetchedAt: new Date().toISOString(),
            projectId: "",
            models: [],
            summary,
            message: "额度来自本地 Antigravity 官方快照",
          };
          runtime.quotas[account.auth_index] = q;
        }
      }
      let health = "ready";
      let healthMessage = "Google OAuth 就绪";

      if (
        q?.status === "reauth" ||
        account.status === "reauth" ||
        /expired|revoked|invalid_grant|auth_unavailable|no auth available/i.test(account.status_message || "") ||
        /expired|revoked|invalid_grant|auth_unavailable/i.test(q?.message || "")
      ) {
        health = "reauth";
        healthMessage = "OAuth 凭据已失效，请重新登录";
      } else if (account.disabled) {
        health = "disabled";
        healthMessage = "账号已停用";
      } else if (q?.status === "cooldown" || account.status === "cooldown" || /rate_limit|429|exhausted/i.test(account.status_message || "")) {
        health = "cooldown";
        healthMessage = "429 频控冷却中";
      } else if (account.unavailable || q?.status === "error") {
        health = "unavailable";
        healthMessage = account.status_message || q?.message || "账号暂不可用";
      }

      const accountKey = account.email || account.name || account.id || "";
      const assignedProxy = runtime.settings.accountProxies?.[accountKey]
        || runtime.settings.accountProxies?.[account.id]
        || runtime.settings.accountProxies?.[account.name]
        || null;

      let proxyDisplay = "🌐 默认网络";
      if (assignedProxy) {
        if (assignedProxy.port && assignedProxy.name) {
          proxyDisplay = `🌐 端口 ${assignedProxy.port} · ${assignedProxy.name}`;
        } else if (assignedProxy.name) {
          proxyDisplay = `🌐 ${assignedProxy.name}`;
        }
      }

      return {
        id: account.id || account.name,
        authIndex: account.auth_index || "",
        name: account.name || account.id,
        email: account.email || account.id || account.name,
        label: account.label || "",
        status: health,
        statusMessage: healthMessage,
        health,
        disabled: Boolean(account.disabled),
        unavailable: health !== "ready",
        success: Number(account.success || 0),
        failed: Number(account.failed || 0),
        lastRefresh: account.last_refresh || account.updated_at || account.modtime || null,
        source: account.source || "file",
        quota: q,
        assignedProxy,
        proxyDisplay,
      };
    });
  runtime.accountCache = { at: Date.now(), value: accounts };
  return accounts;
}

async function getModels(force = false) {
  if (!await proxyHealth()) return [];
  if (!force && Date.now() - runtime.modelCache.at < 10_000) return runtime.modelCache.value;
  const payload = await proxyRequest("/v1/models");
  const models = normalizeModels(payload);
  runtime.modelCache = { at: Date.now(), value: models };
  if (models.length) {
    const catalog = `${JSON.stringify(createModelCatalog(models), null, 2)}\n`;
    await atomicWrite(CATALOG_PATH, catalog).catch(() => {});
  }
  return models;
}

async function waitForModels(timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const models = await getModels(true);
    if (models.length) return models;
    await new Promise((resolve) => setTimeout(resolve, 500));
  } while (Date.now() < deadline);
  return [];
}

async function antigravityApiCall(account, url, data) {
  const response = await proxyRequest("/api-call", {
    management: true,
    method: "POST",
    timeout: 30_000,
    body: {
      auth_index: account.authIndex,
      method: "POST",
      url,
      header: {
        Authorization: "Bearer $TOKEN$",
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "antigravity",
      },
      data: JSON.stringify(data),
    },
  });
  let body = {};
  try {
    body = JSON.parse(response.body || "{}");
  } catch {
    body = {};
  }
  return { status: Number(response.status_code || 0), body };
}

async function resolveProjectId(account) {
  const cached = runtime.quotas[account.authIndex]?.projectId;
  if (cached && runtime.quotas[account.authIndex]?.status !== "reauth") return cached;
  try {
    const result = await antigravityApiCall(
      account,
      "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist",
      { metadata: { ideType: "ANTIGRAVITY", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" } },
    );
    if (result.status === 401 || result.status === 403) {
      runtime.quotas[account.authIndex] = {
        status: "reauth",
        fetchedAt: new Date().toISOString(),
        projectId: "",
        models: [],
        message: "OAuth Token 已失效或被撤销，请重新登录授权",
      };
      return "";
    }
    return result.status === 200 ? extractProjectId(result.body) : "";
  } catch {
    return "";
  }
}

async function refreshQuota(authIndex = "") {
  if (runtime.quotaRefreshing) throw new Error("额度正在刷新，请稍候");
  runtime.quotaRefreshing = true;
  try {
    const accounts = (await getAccounts(true)).filter((account) => !authIndex || account.authIndex === authIndex);
    const summaryEndpoints = [
      "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary",
      "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary",
      "https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:retrieveUserQuotaSummary",
    ];
    const modelEndpoints = [
      "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
      "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
      "https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:fetchAvailableModels",
    ];

    for (const account of accounts) {
      const projectId = await resolveProjectId(account);
      if (runtime.quotas[account.authIndex]?.status === "reauth") {
        continue;
      }

      let summaryResult = null;
      let summaryError = null;
      for (const endpoint of summaryEndpoints) {
        try {
          const result = await antigravityApiCall(account, endpoint, projectId ? { project: projectId } : {});
          summaryResult = result;
          if (result.status === 200) break;
          if (![404, 429, 500, 502, 503, 504].includes(result.status)) break;
        } catch (error) {
          summaryError = error;
        }
      }

      let modelsResult = null;
      let modelsError = null;
      for (const endpoint of modelEndpoints) {
        try {
          const result = await antigravityApiCall(account, endpoint, projectId ? { project: projectId } : {});
          modelsResult = result;
          if (result.status === 200) break;
          if (![404, 429, 500, 502, 503, 504].includes(result.status)) break;
        } catch (error) {
          modelsError = error;
        }
      }

      const fetchedAt = new Date().toISOString();
      const isSuccess = (summaryResult?.status === 200) || (modelsResult?.status === 200);

      if (isSuccess) {
        const models = modelsResult?.status === 200 ? parseQuotaPayload(modelsResult.body) : [];
        let summary = (summaryResult?.status === 200 && summaryResult.body?.groups)
          ? summaryResult.body
          : (modelsResult?.body?.quota_summary || modelsResult?.body?.quotaSummary || getAntigravityCockpitQuotaSummary(account.email) || null);

        runtime.quotas[account.authIndex] = {
          status: "reported",
          fetchedAt,
          projectId,
          models,
          summary,
          message: projectId
            ? "额度来自 Antigravity 官方实时 retrieveUserQuotaSummary 报告值"
            : "未解析到项目标识，当前额度可能不准确",
        };
      } else {
        const status = summaryResult?.status || modelsResult?.status || 0;
        runtime.quotas[account.authIndex] = {
          status: status === 401 || status === 403 ? "reauth" : status === 429 ? "cooldown" : "error",
          fetchedAt,
          projectId,
          models: [],
          summary: null,
          message: summaryError?.message || modelsError?.message || summaryResult?.body?.error?.message || modelsResult?.body?.error?.message || `上游返回 HTTP ${status || "未知"}`,
        };
      }
    }
    runtime.lastQuotaSweep = Date.now();
    runtime.accountCache.at = 0;
    await writeJson(QUOTA_CACHE_PATH, runtime.quotas);
    addLog("quota", `已刷新 ${accounts.length} 个账号的上游报告额度`);
    return { refreshed: accounts.length };
  } finally {
    runtime.quotaRefreshing = false;
  }
}

async function toggleAccount(name, disabled) {
  await proxyRequest("/auth-files/status", {
    management: true,
    method: "PATCH",
    body: { name, disabled: Boolean(disabled) },
  });
  runtime.accountCache.at = 0;
  runtime.modelCache.at = 0;
  addLog("account", `${disabled ? "已停用" : "已启用"} ${name}`);
}

async function deleteAccount(name) {
  try {
    await proxyRequest(`/auth-files?name=${encodeURIComponent(name)}`, { management: true, method: "DELETE" });
  } catch {}

  const cleanEmail = extractCleanEmail(name);
  const candidates = [
    path.join(AUTH_DIR, name),
    path.join(AUTH_DIR, `${name}.json`),
    path.join(AUTH_DIR, `antigravity-${name}.json`),
    path.join(AUTH_DIR, `antigravity-${name}`),
    path.join(AUTH_DIR, `antigravity-${cleanEmail}.json`),
  ];
  for (const c of candidates) {
    if (fsSync.existsSync(c)) {
      try { await fs.rm(c, { force: true }); } catch {}
    }
  }

  if (runtime.settings.accountProxies) {
    delete runtime.settings.accountProxies[name];
    if (cleanEmail) delete runtime.settings.accountProxies[cleanEmail];
    await saveSettings();
  }

  if (runtime.settings.activeAccountId && (runtime.settings.activeAccountId.includes(name) || (cleanEmail && runtime.settings.activeAccountId.includes(cleanEmail)))) {
    const remaining = await getAccounts(true);
    runtime.settings.activeAccountId = remaining[0]?.id || "";
    await saveSettings();
  }

  runtime.accountCache.at = 0;
  runtime.modelCache.at = 0;
  addLog("account", `已删除本地凭据 ${name}`, "warn");
}

function accountIdentityKeys(account) {
  return [account?.name, account?.id, account?.email, account?.authIndex]
    .map((value) => String(value || "").trim().toLowerCase())
    .filter(Boolean);
}

async function findAccountAuthFile(account) {
  const keys = new Set(accountIdentityKeys(account));
  if (keys.size === 0) return "";
  let files = [];
  try { files = await fs.readdir(AUTH_DIR); } catch { return ""; }

  for (const file of files.filter((name) => name.endsWith(".json"))) {
    const filePath = path.join(AUTH_DIR, file);
    const fileKey = file.toLowerCase();
    if ([...keys].some((key) => fileKey === key || fileKey === `${key}.json` || fileKey === `antigravity-${key}.json`)) {
      return filePath;
    }
  }

  for (const file of files.filter((name) => name.endsWith(".json"))) {
    const filePath = path.join(AUTH_DIR, file);
    try {
      const payload = await readJson(filePath, {});
      const payloadKeys = accountIdentityKeys({
        name: payload.name,
        id: payload.id,
        email: payload.email,
        authIndex: payload.auth_index,
      });
      if (payloadKeys.some((key) => keys.has(key))) return filePath;
    } catch {}
  }
  return "";
}

async function setAccountProxyUrl(account, port = 0) {
  const authFilePath = await findAccountAuthFile(account);
  if (!authFilePath) throw new Error(`未找到账号 ${account?.email || account?.name || account?.id || ""} 的本地 OAuth 凭据文件`);
  const authObj = JSON.parse(await fs.readFile(authFilePath, "utf8"));
  if (port > 0) authObj.proxy_url = `http://127.0.0.1:${port}`;
  else delete authObj.proxy_url;
  await atomicWrite(authFilePath, JSON.stringify(authObj, null, 2));
  return authFilePath;
}

export function findBindingTarget(activePlan = [], binding = {}) {
  const stableId = String(binding?.egressId || "");
  if (stableId) {
    return activePlan.find((item) => String(item.egressId || item.fingerprint || "") === stableId) || null;
  }
  const legacyName = String(binding?.name || "").trim();
  if (!legacyName) return null;
  return activePlan.find((item) => item.name === legacyName || item.proxyName === legacyName) || null;
}

async function reconcileAccountProxyBindings(activePlan = []) {
  const bindings = runtime.settings.accountProxies || {};
  const accounts = await getAccounts(true).catch(() => []);
  for (const [accountKey, binding] of Object.entries(bindings)) {
    const target = findBindingTarget(activePlan, binding);
    const account = accounts.find((item) => accountIdentityKeys(item).includes(accountKey.toLowerCase()))
      || { name: accountKey, email: accountKey, id: accountKey };
    if (!target) {
      delete bindings[accountKey];
      await setAccountProxyUrl(account, 0).catch(() => {});
      addLog("account", `节点计划已变化，已安全清除账号 ${accountKey} 的旧出口绑定`, "warn");
      continue;
    }
    binding.egressId = target.egressId || target.fingerprint || "";
    binding.port = Number(target.port);
    binding.name = target.name;
    await setAccountProxyUrl(account, binding.port).catch(() => {});
  }
}

async function applyAccountRouting() {
  if (!await proxyHealth()) return;
  const accounts = await getAccounts(true);
  if (!accounts.length) return;

  if (runtime.settings.autoRoundRobin !== false) {
    for (const acc of accounts) {
      if (acc.disabled) {
        await toggleAccount(acc.name, false);
      }
    }
  } else {
    let activeId = runtime.settings.activeAccountId;
    if (!activeId || !accounts.some((a) => a.id === activeId || a.name === activeId || a.email === activeId)) {
      activeId = accounts[0].id || accounts[0].name;
      runtime.settings.activeAccountId = activeId;
      await saveSettings();
    }
    for (const acc of accounts) {
      const isTarget = (acc.id === activeId || acc.name === activeId || acc.email === activeId);
      if (isTarget && acc.disabled) {
        await toggleAccount(acc.name, false);
      } else if (!isTarget && !acc.disabled) {
        await toggleAccount(acc.name, true);
      }
    }
  }
}

const pendingOAuthStates = new Map();
const OAUTH_SESSION_TTL_MS = 10 * 60_000;

function pruneOAuthSessions(sessions, now) {
  for (const [key, session] of sessions) {
    if (now - session.createdAt >= OAUTH_SESSION_TTL_MS) sessions.delete(key);
  }
}

function getClashConfigDir() {
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const candidates = [
    process.env.XIYOUYUN_CONFIG_DIR,
    path.join(appData, "com.appshub", "XiyouYun"),
    path.join(appData, "com.follow", "clash"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (fsSync.existsSync(path.join(resolved, "shared_preferences.json"))) return resolved;
  }
  return path.resolve(candidates[0]);
}

function getXiyouPreferencesPath() {
  return path.join(getClashConfigDir(), "shared_preferences.json");
}

async function getXiyouRuntimeStatus() {
  const preferencesPath = getXiyouPreferencesPath();
  let script = { ok: false, isActive: false, hasAbcScript: false, scriptHash: "" };
  if (fsSync.existsSync(preferencesPath)) {
    script = inspectXiyouPreferences(await fs.readFile(preferencesPath, "utf8"));
  }
  return {
    installed: fsSync.existsSync(preferencesPath),
    running: await isXiyouProcessesRunning(),
    coreRunning: await isXiyouCoreRunning(),
    preferencesPath,
    script,
  };
}

async function detectActiveProxyPort() {
  const tryPorts = [7888, 7890, 7891, 7892];
  for (const p of tryPorts) {
    if (await canConnect(p)) return p;
  }
  return 7888;
}

export async function fetchSubscriptionText(url, userAgent = "ClashMeta/v1.18.0 (XiyouYun)", { followRedirects = true } = {}) {
  let directError = null;
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": userAgent },
      redirect: followRedirects ? "follow" : "manual",
      signal: AbortSignal.timeout(12_000),
    });
    if (!followRedirects && response.status >= 300 && response.status < 400) {
      const error = new Error("账号订阅拒绝自动跳转，请确认服务商 API 地址");
      error.code = "ERR_SUBSCRIPTION_REDIRECT";
      throw error;
    }
    if (response.ok) {
      const text = await response.text();
      if (!text.trim()) throw new Error("订阅响应为空");
      return text;
    }
    directError = new Error(`HTTP ${response.status} ${response.statusText}`);
  } catch (error) {
    if (error.code === "ERR_SUBSCRIPTION_REDIRECT") throw error;
    directError = error;
  }

  try {
    const proxyPort = await detectActiveProxyPort();
    const { stdout } = await execFileAsync("curl.exe", [
      "--silent",
      "--show-error",
      "--fail",
      ...(followRedirects ? ["--location"] : []),
      "--max-time",
      "12",
      "--proxy",
      `http://127.0.0.1:${proxyPort}`,
      "--user-agent",
      userAgent,
      url,
    ], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      timeout: 15_000,
      windowsHide: true,
    });
    if (stdout?.trim()) return stdout;
    throw new Error("订阅响应为空");
  } catch (proxyError) {
    const directMessage = directError?.message || "未知错误";
    throw new Error(`订阅直连失败: ${directMessage}；本地代理重试失败: ${proxyError.message}`);
  }
}

async function fetchFirstValidSubscription(urls = [], options = {}) {
  let lastError = null;
  for (const url of [...new Set(urls.filter(Boolean))]) {
    try {
      const text = await fetchSubscriptionText(url, undefined, options);
      const document = parseSubscriptionDocument(text);
      if (document.nodes.length > 0) {
        return {
          url,
          text: document.sourceText,
          parsedNodes: document.nodes,
          format: document.format,
        };
      }
      lastError = new Error("订阅响应中没有可解析节点");
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  return { url: "", text: "", parsedNodes: [] };
}

export async function loadLocalSessionNodes({ readProfile = findLocalRawProfileContent, readSubscriptionUrls = scanLocalSubscriptionUrls, fetchSubscriptions = fetchFirstValidSubscription } = {}) {
  const sourceText = readProfile();
  if (sourceText) {
    const document = parseSubscriptionDocument(sourceText);
    return { parsedNodes: document.nodes, subscriptionUrl: "", source: "local-profile", sourceText: document.sourceText };
  }

  const sessionUrls = readSubscriptionUrls();
  if (sessionUrls.length === 0) return { parsedNodes: [], subscriptionUrl: "", source: "none" };
  try {
    const fetched = await fetchSubscriptions(sessionUrls, { followRedirects: false });
    return { parsedNodes: fetched.parsedNodes, subscriptionUrl: fetched.url, source: "local-session", sourceText: fetched.text };
  } catch {
    return { parsedNodes: [], subscriptionUrl: "", source: "none" };
  }
}

/**
 * 真实 HTTP/HTTPS 代理通道端到端握手与往返实测
 */
export function measureHttpProxyRealLatency(proxyPort, targetHost = "cp.cloudflare.com", timeoutMs = 5000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    let isResolved = false;

    const done = (val) => {
      if (!isResolved) {
        isResolved = true;
        socket.removeAllListeners();
        socket.destroy();
        resolve(val);
      }
    };

    socket.setTimeout(timeoutMs);
    socket.on("timeout", () => done(-1));
    socket.on("error", () => done(-1));

    let responseBuffer = "";
    socket.connect(proxyPort, "127.0.0.1", () => {
      const reqStr = `GET http://${targetHost}/generate_204 HTTP/1.1\r\nHost: ${targetHost}\r\nProxy-Connection: close\r\n\r\n`;
      socket.write(reqStr);
      socket.on("data", (chunk) => {
        responseBuffer += chunk.toString("latin1");
        if (!responseBuffer.includes("\r\n")) return;
        const status = Number(responseBuffer.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/i)?.[1] || 0);
        done(status >= 200 && status < 400 ? Date.now() - start : -1);
      });
    });
  });
}

export function parseXiyouControllerConfig(text = "") {
  const controller = String(text.match(/^\s*external-controller\s*:\s*["']?([^\r\n"']+)/mi)?.[1] || "").trim();
  if (!controller) return null;
  const secret = String(text.match(/^\s*secret\s*:\s*["']?([^\r\n"']*)/mi)?.[1] || "").trim();
  const normalized = /^https?:\/\//i.test(controller) ? controller : `http://${controller}`;
  try {
    const url = new URL(normalized);
    if (url.hostname === "0.0.0.0" || url.hostname === "::") url.hostname = "127.0.0.1";
    return { baseUrl: url.toString().replace(/\/$/, ""), secret };
  } catch {
    return null;
  }
}

function readXiyouControllerConfig() {
  if (process.env.BRIDGE_DISABLE_XIYOU_CONTROLLER === "1") return null;
  try {
    const preferencesPath = getXiyouPreferencesPath();
    if (fsSync.existsSync(preferencesPath)) {
      const preferences = parseXiyouPreferences(fsSync.readFileSync(preferencesPath, "utf8"));
      if (preferences.controller) return preferences.controller;
    }
  } catch {}
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const roots = [getClashConfigDir(), path.join(appData, "com.follow", "clash")];
  const candidates = roots.map((root) => path.join(root, "config.yaml"));
  for (const root of roots) {
    const profilesDir = path.join(root, "profiles");
    if (!fsSync.existsSync(profilesDir)) continue;
    const profiles = fsSync.readdirSync(profilesDir)
      .filter((name) => /\.ya?ml$/i.test(name))
      .map((name) => path.join(profilesDir, name))
      .sort((a, b) => fsSync.statSync(b).mtimeMs - fsSync.statSync(a).mtimeMs);
    candidates.push(...profiles);
  }

  for (const configPath of [...new Set(candidates)]) {
    if (!fsSync.existsSync(configPath)) continue;
    const parsed = parseXiyouControllerConfig(fsSync.readFileSync(configPath, "utf8"));
    if (parsed) return parsed;
  }
  return null;
}

export const CANDIDATE_DELAY_URL = "https://g.cn/generate_204";

async function probeControllerNodeDelay(proxyName, timeoutMs = 5000, controller = null) {
  if (!controller || !proxyName) return { ok: false, unavailable: true, error: "内置 Mihomo 测速接口不可用" };

  try {
    const endpoint = `${controller.baseUrl}/proxies/${encodeURIComponent(proxyName)}/delay?timeout=${timeoutMs}&url=${encodeURIComponent(CANDIDATE_DELAY_URL)}`;
    const response = await fetch(endpoint, {
      headers: controller.secret ? { Authorization: `Bearer ${controller.secret}` } : {},
      signal: AbortSignal.timeout(timeoutMs + 1000),
    });
    const payload = await response.json().catch(() => ({}));
    const delay = Number(payload.delay) || 0;
    if (response.ok && delay > 0) return { ok: true, delay, target: CANDIDATE_DELAY_URL };
  } catch {}
  return { ok: false, error: "节点测速超时" };
}

function buildCustomMihomoProxies(nodes = [], relayNodeName = "") {
  if (!relayNodeName) return [];
  const proxies = [];
  const usedNames = new Set();
  for (const node of nodes.filter((item) => item?.isCustomIsp)) {
    const name = String(node.name || "").trim();
    if (!name || usedNames.has(name)) continue;
    const [planItem] = buildPlanFromSelectedNodes([node], 17892, { relayNodeName });
    if (!planItem?.sourceProxy) continue;
    proxies.push({ ...planItem.sourceProxy, name });
    usedNames.add(name);
  }
  return proxies;
}

export async function pingNodesList(nodes = [], { scope = "auto", persist = false } = {}) {
  const results = {};
  const measurements = {};
  let successCount = 0;
  let failedCount = 0;
  let inactiveCount = 0;
  let controller = null;
  const controllerKind = "mihomo-urltest";
  const customProbeUnavailable = new Set();
  if (scope === "candidates") {
    const probeCandidates = [...runtime.candidateNodes, ...nodes];
    const relay = selectSingaporeRelay(probeCandidates);
    const customProxies = buildCustomMihomoProxies(probeCandidates, relay?.name || "");
    if (!relay) {
      for (const node of probeCandidates.filter((item) => item?.isCustomIsp)) {
        customProbeUnavailable.add(String(node.id || node.name || node.port || ""));
      }
    }
    const activePlan = runtime.settings?.networkSettings?.backend === "embedded-mihomo"
      ? (runtime.egressPlan || [])
      : [];
    await embeddedMihomo.ensureProbe(await readMihomoSource(), customProxies, activePlan);
    controller = { baseUrl: `http://127.0.0.1:${MIHOMO_CONTROLLER_PORT}`, secret: await embeddedMihomo.ensureSecret() };
  }

  let nextIndex = 0;
  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= nodes.length) return;
      const n = nodes[index];
      const key = String(n.id || n.name || n.port || "");
      if (!key) continue;

      if (customProbeUnavailable.has(key)) {
        inactiveCount++;
        results[key] = null;
        measurements[key] = {
          valueMs: null,
          kind: controllerKind,
          label: "缺少新加坡中转节点",
          ok: false,
          active: false,
        };
        continue;
      }

      // 候选节点若已绑定独立 Listener，直接测这个 Listener 的真实代理全链路。
      const activeEgress = scope !== "candidates" && findActivatedEgress(n, runtime.egressPlan);
      if (activeEgress) {
        const realChannelRtt = await measureHttpProxyRealLatency(activeEgress.port);
        const ok = realChannelRtt > 0;
        if (ok) successCount++;
        else failedCount++;

        results[key] = ok ? realChannelRtt : null;
        measurements[key] = {
          valueMs: ok ? realChannelRtt : null,
          kind: "listener",
          label: ok ? `通道全链路 ${realChannelRtt}ms` : "通道全链路超时",
          ok,
          active: true,
        };
        continue;
      }

      // 本地 Listener 端口测量的是包含中转与落地在内的真实 HTTP 全链路。
      if (scope !== "candidates" && n.port && !n.server) {
        const realChannelRtt = await measureHttpProxyRealLatency(n.port);
        const ok = realChannelRtt > 0;
        if (ok) successCount++;
        else failedCount++;

        results[key] = ok ? realChannelRtt : null;
        measurements[key] = {
          valueMs: ok ? realChannelRtt : null,
          kind: "listener",
          label: ok ? `通道全链路 ${realChannelRtt}ms` : "通道全链路超时",
          ok,
          active: true,
        };
        continue;
      }

      // 未激活节点通过内置 Mihomo 的 URLTest 测量；每批最多 5 个，绝不测 BGP 入口 TCP。
      const nodeDelay = await probeControllerNodeDelay(n.name, 5000, controller);
      if (nodeDelay.ok) {
        successCount++;
        results[key] = nodeDelay.delay;
        measurements[key] = {
          valueMs: nodeDelay.delay,
          kind: controllerKind,
          label: n.isCustomIsp ? `住宅完整链路 ${nodeDelay.delay}ms` : `节点延迟 ${nodeDelay.delay}ms`,
          ok: true,
          active: false,
        };
      } else {
        if (nodeDelay.unavailable) inactiveCount++;
        else failedCount++;
        results[key] = null;
        measurements[key] = {
          valueMs: null,
          kind: controllerKind,
          label: nodeDelay.unavailable ? nodeDelay.error : (n.isCustomIsp ? "住宅完整链路超时" : "节点延迟超时"),
          ok: false,
          active: false,
        };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, nodes.length) }, () => worker()));

  if (persist && scope === "candidates" && runtime.settings?.networkSettings) {
    const testedAt = new Date().toISOString();
    const cached = { ...(runtime.settings.networkSettings.nodeMeasurements || {}) };
    for (const [key, measurement] of Object.entries(measurements)) cached[key] = { ...measurement, testedAt };
    runtime.settings.networkSettings.nodeMeasurements = cached;
    runtime.settings.networkSettings.lastLatencyTestAt = testedAt;
    await saveSettings();
  }

  return {
    ok: true,
    latencies: results,
    measurements,
    summary: {
      success: successCount,
      failed: failedCount,
      inactive: inactiveCount,
    },
  };
}

function normalizeApiBaseUrl(raw) {
  let value = String(raw || "").trim() || "https://xyapi.kilxs.cn/api/v1";
  if (!/^https?:\/\//i.test(value)) value = "https://" + value;
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("服务商 API 地址必须是无凭据、查询参数和片段的 HTTP(S) 地址");
  }
  const basePath = url.pathname.replace(/\/+$/, "");
  url.pathname = basePath.endsWith("/api/v1") ? basePath : `${basePath}/api/v1`;
  return url.toString().replace(/\/+$/, "");
}

export function buildAccountSubscriptionUrls(apiBaseUrl, token) {
  const normUrl = normalizeApiBaseUrl(apiBaseUrl);
  const bases = new URL(normUrl).origin === "https://xyapi.kilxs.cn"
    ? ["https://xysuburl.kilxs.cn/api/v1", normUrl]
    : [normUrl];
  return bases.flatMap((base) => ["secureSubscribe", "subscribe"].map((endpoint) => {
    const url = new URL(`${base}/client/${endpoint}`);
    url.searchParams.set("token", token);
    if (endpoint === "subscribe") url.searchParams.set("flag", "clash");
    return url.toString();
  }));
}

export async function loginAndFetchAccountSubscription({ apiBaseUrl, email, password }, {
  fetchImpl = fetch,
  fetchSubscriptions = fetchFirstValidSubscription,
  readLocalSession = loadLocalSessionNodes,
  log = addLog,
} = {}) {
  const normUrl = normalizeApiBaseUrl(apiBaseUrl);
  if (!email || !password) {
    throw new Error("请输入账号(邮箱)和密码");
  }

  log("network", `正在通过官方 API (${normUrl}) 进行账号鉴权...`);

  const loginResp = await fetchImpl(`${normUrl}/passport/auth/login`, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Dart/3.0 (dart:io)",
    },
    body: JSON.stringify({ email: String(email).trim(), password: String(password).trim() }),
    signal: AbortSignal.timeout(10_000),
  });

  const loginJson = await loginResp.json().catch(() => ({}));
  const token = String(
    loginJson?.data?.token
      || loginJson?.data?.auth_data
      || loginJson?.token
      || loginJson?.auth_data
      || "",
  ).trim();
  if (!loginResp.ok || !token) {
    let errMsg = loginJson.message || "";
    if (loginJson.errors) {
      try {
        const errValues = Object.keys(loginJson.errors).map((k) => loginJson.errors[k]).flat();
        if (errValues.length > 0) errMsg = errValues.join("；");
      } catch {}
    }
    if (!errMsg) errMsg = `登录失败 (HTTP ${loginResp.status})`;

    // 如果官方 API 限制重试或报错，自动使用本地西游云已登录的会话节点进行无缝兜底
    const localSession = await readLocalSession();
    if (localSession.parsedNodes.length > 0) {
      log("network", `官方 API 提示 [${errMsg}]，已自动为您启用本地西游云已登录会话中的 ${localSession.parsedNodes.length} 个节点`, "warn");
      return {
        ok: true,
        token: "",
        subscriptionUrl: localSession.subscriptionUrl,
        apiBaseUrl: normUrl,
        email,
        parsedNodes: localSession.parsedNodes,
        sourceText: localSession.sourceText || "",
        warning: `官方提示：${errMsg}。已自动关联本地西游云已登录会话，载入 ${localSession.parsedNodes.length} 个节点。`,
      };
    }

    throw new Error(errMsg);
  }

  log("network", `账号登录成功，正在换取最新全量订阅配置...`);

  // 只有明确选择官方西游云 API 时才启用其已知的跨域订阅地址。
  const subUrls = buildAccountSubscriptionUrls(normUrl, token);

  let fetchedSubscription = null;
  try {
    fetchedSubscription = await fetchSubscriptions(subUrls, { followRedirects: false });
  } catch {}

  // 如果云端拉取遇到防火墙，自动用本地已缓存的登录会话作为双保险补充
  let parsedNodes = fetchedSubscription?.parsedNodes || [];
  let subscriptionUrl = fetchedSubscription?.url || "";
  let sourceText = fetchedSubscription?.text || "";
  if (parsedNodes.length === 0) {
    const localSession = await readLocalSession();
    if (localSession.parsedNodes.length > 0) {
      parsedNodes = localSession.parsedNodes;
      subscriptionUrl = localSession.subscriptionUrl;
      sourceText = localSession.sourceText || "";
      log("network", `在线拉取受阻，已自动从本地客户端载入 ${parsedNodes.length} 个最新节点`);
    }
  }

  if (parsedNodes.length === 0) {
    throw new Error("成功登录，但未能获取到有效出海节点，请检查网络或稍后重试");
  }

  return {
    ok: true,
    token,
    subscriptionUrl,
    apiBaseUrl: normUrl,
    email,
    parsedNodes,
    sourceText,
  };
}

async function fetchSubscriptionCandidateNodes(forceUrl = null, forceCustomIsp = null, accountCreds = null, forceCustomNodes = null) {
  const netSettings = runtime.settings.networkSettings || {
    mode: "isolated",
    subscriptionUrl: "",
    customIspText: "",
    customNodes: [],
    lastSyncedAt: null,
  };

  const url = (forceUrl !== null ? forceUrl : netSettings.subscriptionUrl || "").trim();
  const customIspInput = (forceCustomIsp !== null ? forceCustomIsp : netSettings.customIspText || "").trim();
  let parsedNodes = [];

  let fetchError = "";

  // 1. 如果是账号直连托管模式，优先向官方 API 拉取
  const acc = accountCreds || netSettings.accountSettings;
  if (acc?.subscriptionUrl) {
    try {
      const sessionResult = await fetchFirstValidSubscription([acc.subscriptionUrl], { followRedirects: false });
      parsedNodes = sessionResult.parsedNodes;
      await rememberMihomoSource(sessionResult.text, parsedNodes);
      addLog("network", `已通过保存的西游云会话更新 ${parsedNodes.length} 个节点`);
    } catch (error) {
      fetchError = error.message;
    }
  }
  if (parsedNodes.length === 0 && acc && acc.email && acc.password) {
    try {
      const accRes = await loginAndFetchAccountSubscription({
        apiBaseUrl: acc.apiBaseUrl,
        email: acc.email,
        password: acc.password,
      });
      if (accRes.parsedNodes && accRes.parsedNodes.length > 0) {
        parsedNodes = accRes.parsedNodes;
        await rememberMihomoSource(accRes.sourceText, parsedNodes);
        addLog("network", `已通过官方账号 (${acc.email}) 成功获取 ${parsedNodes.length} 个最新节点`);
      }
    } catch (eAcc) {
      fetchError = eAcc.message;
      addLog("network", `官方账号登录同步失败: ${eAcc.message}`, "warn");
    }
  }

  // 2. 如果有订阅 URL 且尚未拉到节点，尝试在线拉取 (支持直连与本地代理重试)
  if (parsedNodes.length === 0 && url) {
    try {
      const fetched = await fetchFirstValidSubscription([url]);
      parsedNodes = fetched.parsedNodes;
      await rememberMihomoSource(fetched.text, parsedNodes);
      addLog("network", `成功拉取订阅，解析到 ${parsedNodes.length} 个原始节点`);
    } catch (e) {
      fetchError = e.message;
      addLog("network", `订阅拉取失败: ${e.message}`, "warn");
    }
  }

  // 2. 如果远程未拉到，全量扫描本地所有 Clash / Follow / 西游云 客户端的配置文件兜底
  if (parsedNodes.length === 0) {
    try {
      const localSession = await loadLocalSessionNodes();
      if (localSession.parsedNodes.length > 0) {
        parsedNodes = localSession.parsedNodes;
        const localRaw = localSession.sourceText;
        if (localRaw) await rememberMihomoSource(localRaw, parsedNodes);
        addLog("network", `已从本地 Clash/Follow 客户端配置文件中成功载入 ${parsedNodes.length} 个节点`);
      }
    } catch (e) {
      addLog("network", `扫描本地 Clash 配置文件失败: ${e.message}`, "warn");
    }
  }

  const allCandidates = [];
  const customList = parseCustomNodesList(forceCustomNodes || netSettings.customNodes || customIspInput);
  for (const cNode of customList) {
    allCandidates.push(cNode);
  }
  allCandidates.push(...parsedNodes);

  // 自动排除不受支持地区（香港等），推荐数量跟随当前通道上限
  const scoredNodes = pickRecommendedNodes(allCandidates, Number(netSettings.channelLimit) || DEFAULT_CHANNEL_LIMIT);
  runtime.candidateNodes = scoredNodes;
  const syncedAt = new Date().toISOString();
  runtime.settings.networkSettings = {
    ...netSettings,
    ...(forceUrl !== null ? { subscriptionUrl: url } : {}),
    ...(forceCustomIsp !== null ? { customIspText: customIspInput } : {}),
    ...(forceCustomNodes !== null ? { customNodes: forceCustomNodes } : {}),
    candidateNodes: scoredNodes,
    lastSyncedAt: syncedAt,
  };
  await saveSettings();

  const isFallback = parsedNodes.length === 0;
  return {
    ok: true,
    nodes: scoredNodes,
    totalCount: allCandidates.length,
    supportedCount: scoredNodes.length,
    recommendedCount: scoredNodes.filter((n) => n.recommended).length,
    isFallback,
    fetchError: isFallback ? redact(fetchError || "没有从官网、订阅链接或本地登录会话读取到真实节点") : "",
  };
}

export async function isXiyouProcessesRunning({ strict = false } = {}) {
  if (process.platform !== "win32") return false;
  try {
    const { stdout } = await execFileAsync("tasklist.exe", ["/NH", "/FO", "CSV"], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    const lower = stdout.toLowerCase();
    return lower.includes("xiyouyun.exe") || lower.includes("xiyoucore.exe");
  } catch (error) {
    if (strict) throw new Error(`无法确认西游云进程状态，已拒绝修改配置：${error.message}`);
    return false;
  }
}

export async function isXiyouCoreRunning() {
  if (process.platform !== "win32") return true;
  try {
    const { stdout } = await execFileAsync("tasklist.exe", ["/NH", "/FO", "CSV"], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    return stdout.toLowerCase().includes("xiyoucore.exe");
  } catch {
    return false;
  }
}

export function makeBodyPreview(body, max = 300) {
  if (body == null) return null;
  const text = String(body).replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.slice(0, max);
}

/**
 * Layer B: 探测本地 Listener 端口 TCP 连通性
 */
export async function probeListenerPort(port, timeoutMs = 2000) {
  const start = Date.now();
  try {
    const isListening = await canConnect(port, timeoutMs);
    const elapsedMs = Date.now() - start;
    if (isListening) {
      return { ok: true, stage: "listener", port, elapsedMs, errorType: null, errorMessage: null };
    }
    return { ok: false, stage: "listener", port, elapsedMs, errorType: "listener_missing", errorMessage: `本地端口 ${port} 未正常监听` };
  } catch (e) {
    return { ok: false, stage: "listener", port, elapsedMs: Date.now() - start, errorType: "connection_refused", errorMessage: e.message };
  }
}

/** 通过西游云 Listener 进行真实公网探测。 */
export const INTERNET_PROBE_TARGETS = [
  {
    name: "primary",
    host: "cp.cloudflare.com",
    path: "/generate_204",
    expect: [204, 200],
  },
  {
    name: "fallback",
    host: "www.gstatic.com",
    path: "/generate_204",
    expect: [204, 200],
  },
];

export function probeHttpThroughListener(proxyPort, target, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const start = Date.now();
    let isResolved = false;
    const done = (val) => {
      if (!isResolved) {
        isResolved = true;
        resolve(val);
      }
    };
    const timer = setTimeout(() => {
      done({
        ok: false,
        target: target.name,
        port: proxyPort,
        elapsedMs: Date.now() - start,
        httpStatus: null,
        errorType: "timeout",
        errorMessage: `请求 ${target.host} 超时 (${timeoutMs}ms)`,
      });
    }, timeoutMs);

    const req = http.get({
      host: "127.0.0.1",
      port: proxyPort,
      path: `http://${target.host}${target.path}`,
      headers: { Host: target.host, "User-Agent": `Antigravity/${APP_VERSION}` },
    }, (res) => {
      clearTimeout(timer);
      const elapsedMs = Date.now() - start;
      const statusCode = res.statusCode || 0;
      const isExpected = (target.expect || [204, 200]).includes(statusCode);
      if (isExpected) {
        done({
          ok: true,
          target: target.name,
          port: proxyPort,
          elapsedMs,
          httpStatus: statusCode,
          errorType: null,
          errorMessage: null,
        });
      } else {
        done({
          ok: false,
          target: target.name,
          port: proxyPort,
          elapsedMs,
          httpStatus: statusCode,
          errorType: "http_error",
          errorMessage: `目标 ${target.host} 响应 HTTP ${statusCode}`,
        });
      }
    });

    req.on("error", (e) => {
      clearTimeout(timer);
      done({
        ok: false,
        target: target.name,
        port: proxyPort,
        elapsedMs: Date.now() - start,
        httpStatus: null,
        errorType: e.code === "ECONNREFUSED" ? "connection_refused" : "proxy_error",
        errorMessage: `连接 ${target.host} 异常: ${e.message}`,
      });
    });
  });
}

/**
 * Layer C: 探测 Listener 真实公网访问 (多目标主备策略)
 */
export async function probeInternetThroughListener(proxyPort, timeoutMs = 4000) {
  const attempts = [];
  for (const target of INTERNET_PROBE_TARGETS) {
    const r = await probeHttpThroughListener(proxyPort, target, timeoutMs);
    attempts.push(r);
    if (r.ok) {
      return {
        ok: true,
        stage: "internet",
        port: proxyPort,
        latencyMs: r.elapsedMs,
        target: target.name,
        httpStatus: r.httpStatus,
        attempts,
        errorType: null,
        errorMessage: null,
      };
    }
  }

  const lastErr = attempts[attempts.length - 1];
  return {
    ok: false,
    stage: "internet",
    port: proxyPort,
    errorType: attempts.every((a) => a.errorType === "timeout") ? "timeout" : (lastErr?.errorType || "all_probe_targets_failed"),
    errorMessage: `公网探测目标均不可达 (${attempts.map((a) => `${a.target}:${a.httpStatus || a.errorType}`).join(", ")})`,
    attempts,
  };
}

/**
 * Layer D: 探测出口 IP / Geo 国家地区 (带双源与 429 容灾)
 */
export function probeGeoThroughListener(proxyPort, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const start = Date.now();
    let isResolved = false;
    const done = (val) => {
      if (!isResolved) {
        isResolved = true;
        resolve(val);
      }
    };

    const timer = setTimeout(() => {
      done({
        ok: false,
        stage: "geo",
        port: proxyPort,
        elapsedMs: Date.now() - start,
        httpStatus: null,
        errorType: "timeout",
        errorMessage: `Geo 出口探测超时 (${timeoutMs}ms)`,
      });
    }, timeoutMs);

    const req = http.get({
      host: "127.0.0.1",
      port: proxyPort,
      path: "http://ip-api.com/json",
      headers: { Host: "ip-api.com", "User-Agent": "curl/7.88.1" },
    }, (res) => {
      let data = "";
      res.on("data", (chunk) => data += chunk);
      res.on("end", () => {
        clearTimeout(timer);
        const elapsedMs = Date.now() - start;
        const statusCode = res.statusCode || 200;

        if (statusCode === 429) {
          // HTTP 429 限流：明确归类为 geo_service_error，绝不当作代理故障
          done({
            ok: false,
            stage: "geo",
            port: proxyPort,
            elapsedMs,
            httpStatus: 429,
            bodyPreview: makeBodyPreview(data),
            errorType: "geo_service_error",
            errorMessage: "Geo 查询服务触发频次限制 (HTTP 429)，出口公网已连通",
            isRateLimited: true,
          });
          return;
        }

        if (statusCode >= 400) {
          done({
            ok: false,
            stage: "geo",
            port: proxyPort,
            elapsedMs,
            httpStatus: statusCode,
            bodyPreview: makeBodyPreview(data),
            errorType: "http_error",
            errorMessage: `Geo 服务响应 HTTP ${statusCode}`,
          });
          return;
        }

        try {
          const json = JSON.parse(data);
          if (json.status === "success" || json.countryCode) {
            done({
              ok: true,
              stage: "geo",
              port: proxyPort,
              elapsedMs,
              httpStatus: 200,
              ip: json.query || json.ip || "",
              countryCode: String(json.countryCode || "").toUpperCase(),
              country: json.country || "",
              region: json.regionName || json.region || "",
              isp: json.isp || "",
              errorType: null,
              errorMessage: null,
            });
            return;
          }
        } catch {}

        done({
          ok: false,
          stage: "geo",
          port: proxyPort,
          elapsedMs,
          httpStatus: statusCode,
          bodyPreview: makeBodyPreview(data),
          errorType: "non_json_response",
          errorMessage: `Geo 服务返回非预期响应: ${makeBodyPreview(data, 100)}`,
        });
      });
    });

    req.on("error", (e) => {
      clearTimeout(timer);
      done({
        ok: false,
        stage: "geo",
        port: proxyPort,
        elapsedMs: Date.now() - start,
        httpStatus: null,
        errorType: "connection_error",
        errorMessage: `Geo 探测连接错误: ${e.message}`,
      });
    });
  });
}

export async function probeProxyEgressGeo(proxyPort, timeoutMs = 6000) {
  // 先执行 Layer C 验证 Internet
  const netRes = await probeInternetThroughListener(proxyPort, Math.min(timeoutMs, 4000));
  if (!netRes.ok) {
    return {
      ok: false,
      stage: "internet",
      errorType: netRes.errorType,
      error: netRes.errorMessage,
    };
  }

  // 再执行 Layer D 获取 Geo
  const geoRes = await probeGeoThroughListener(proxyPort, timeoutMs);
  if (geoRes.ok) {
    return {
      ok: true,
      stage: "geo",
      ip: geoRes.ip,
      countryCode: geoRes.countryCode,
      country: geoRes.country,
      region: geoRes.region,
      isp: geoRes.isp,
      latencyMs: netRes.latencyMs || null,
    };
  }

  // 如果公网可用但 Geo 触发 429 或限流，返回 geo_unknown 而不报错
  if (geoRes.isRateLimited || geoRes.errorType === "geo_service_error") {
    return {
      ok: true,
      stage: "geo_unknown",
      ip: "",
      countryCode: "GLOBAL",
      country: "全球节点 (Geo限流待确认)",
      region: "",
      isp: "",
      latencyMs: netRes.latencyMs || null,
      warning: geoRes.errorMessage,
    };
  }

  return {
    ok: false,
    stage: "geo",
    errorType: geoRes.errorType,
    error: geoRes.errorMessage,
  };
}

export async function prepareSelectedNodes(selectedNodes = [], forceUrl = null, forceCustomIsp = null, forceCustomNodes = null, forceBackend = null, forceChannelLimit = null, forceManualPorts = null) {
  const netSettings = { ...(runtime.settings.networkSettings || {}) };
  if (forceUrl !== null) netSettings.subscriptionUrl = String(forceUrl).trim();
  if (forceCustomIsp !== null) netSettings.customIspText = String(forceCustomIsp).trim();
  if (forceCustomNodes !== null) netSettings.customNodes = forceCustomNodes;
  netSettings.mode = "isolated";
  netSettings.backend = "embedded-mihomo";
  netSettings.backendChoiceVersion = 1;
  Object.assign(netSettings, planChannelPorts({
    channelLimit: forceChannelLimit !== null ? forceChannelLimit : netSettings.channelLimit,
    manualPorts: forceManualPorts !== null ? forceManualPorts : netSettings.manualPorts,
  }));

  let nodesToApply = selectedNodes;
  if (!nodesToApply || nodesToApply.length === 0) {
    const fetched = await fetchSubscriptionCandidateNodes(netSettings.subscriptionUrl, netSettings.customIspText, null, netSettings.customNodes);
    nodesToApply = fetched.nodes.filter((n) => n.recommended);
    netSettings.candidateNodes = runtime.candidateNodes;
    netSettings.lastSyncedAt = runtime.settings.networkSettings.lastSyncedAt;
  }
  if (nodesToApply.length === 0) throw new Error("没有可激活的真实节点");
  if (nodesToApply.length > netSettings.channelLimit) {
    throw new Error(`当前独立通道上限为 ${netSettings.channelLimit}，请减少勾选节点或先调整通道数量`);
  }

  const standardNames = nodesToApply
    .filter((node) => !node.isCustomIsp)
    .map((node) => String(node.name || "").trim());
  if (standardNames.some((name) => !name)) {
    throw new Error("存在缺少名称的订阅节点，无法与代理配置精确绑定");
  }
  const duplicateNames = [...new Set(standardNames.filter((name, index) => standardNames.indexOf(name) !== index))];
  if (duplicateNames.length > 0) {
    throw new Error(`订阅节点名称重复，无法保证账号出口不串线：${duplicateNames.join("、")}`);
  }

  let relay = selectSingaporeRelay([...nodesToApply, ...runtime.candidateNodes]);
  if (nodesToApply.some((node) => node.isCustomIsp) && !relay) {
    try {
      const fetched = await fetchSubscriptionCandidateNodes(
        netSettings.subscriptionUrl,
        netSettings.customIspText,
        null,
        netSettings.customNodes,
      );
      relay = selectSingaporeRelay(fetched.nodes);
    } catch {}
  }
  if (nodesToApply.some((node) => node.isCustomIsp) && !relay) {
    throw new Error("住宅 ISP 必须经过新加坡专线，但当前节点列表中没有找到新加坡 IEPL/IPLC/专线节点");
  }

  // 使用稳定端口分配：优先复用已存在的端口，保证勾选顺序改变时端口不飘移
  const allowedPorts = new Set(netSettings.channelPorts);
  const previousPlan = (netSettings.egressPlan || runtime.egressPlan || [])
    .filter((item) => allowedPorts.has(Number(item.port)));
  const pendingEgressPlan = buildPlanFromSelectedNodes(nodesToApply, netSettings.channelPorts[0], {
    relayNodeName: relay?.name || "",
    previousPlan,
    portPool: netSettings.channelPorts,
  });

  if (netSettings.backend === "embedded-mihomo") {
    const previousSettings = JSON.parse(JSON.stringify(runtime.settings.networkSettings || {}));
    const previousActivePlan = JSON.parse(JSON.stringify(runtime.egressPlan || []));
    const sourceText = await readMihomoSource();
    try {
      const customProxies = buildCustomMihomoProxies(runtime.candidateNodes, relay?.name || "");
      const applied = await embeddedMihomo.apply({ sourceText, egressPlan: pendingEgressPlan, customProxies });
      netSettings.pendingEgressPlan = pendingEgressPlan;
      netSettings.selectedNodes = nodesToApply;
      netSettings.relayNodeName = relay?.name || "";
      netSettings.activation = {
        state: "awaiting_save",
        generationId: randomKey("gen"),
        scriptHash: applied.configHash,
        expectedPorts: applied.expectedPorts,
        preparedAt: new Date().toISOString(),
        writtenAt: new Date().toISOString(),
        verifiedAt: null,
        backupPath: "",
        failure: "",
      };
      runtime.settings.networkSettings = netSettings;
      await saveSettings();
      const verified = await verifyPendingActivation();
      return { ...verified, backend: "embedded-mihomo", mihomo: await embeddedMihomo.status() };
    } catch (error) {
      const hadEmbeddedActive = previousSettings.backend === "embedded-mihomo" && previousActivePlan.length > 0;
      if (hadEmbeddedActive) {
        await embeddedMihomo.rollback(previousActivePlan.map((item) => Number(item.port))).catch(() => {});
      } else {
        await embeddedMihomo.stop().catch(() => {});
      }
      runtime.settings.networkSettings = previousSettings;
      runtime.egressPlan = previousActivePlan;
      await saveSettings();
      throw error;
    }
  }

  const scriptCode = createXiyouOverrideScript(pendingEgressPlan);
  const scriptHash = crypto.createHash("sha256").update(scriptCode).digest("hex");
  const expectedPorts = pendingEgressPlan.map((p) => Number(p.port));

  const xiyouRunning = await isXiyouProcessesRunning();

  netSettings.pendingEgressPlan = pendingEgressPlan;
  netSettings.selectedNodes = nodesToApply;
  netSettings.relayNodeName = relay?.name || "";
  netSettings.activation = {
    state: "prepared",
    generationId: randomKey("gen"),
    scriptHash,
    expectedPorts,
    preparedAt: new Date().toISOString(),
    writtenAt: null,
    verifiedAt: null,
    backupPath: "",
    failure: "",
  };

  runtime.settings.networkSettings = netSettings;
  await saveSettings();

  addLog("network", `已生成 ${pendingEgressPlan.length} 个端口计划 (Hash: ${scriptHash.slice(0, 8)})，等待安全写入`);

  return {
    ok: true,
    state: "prepared",
    xiyouRunning,
    expectedPorts,
    pendingEgressPlan: publicEgressPlan(pendingEgressPlan),
    scriptHash,
    message: xiyouRunning ? "计划已生成。检测到西游云正在运行，请手动退出西游云后执行安全写入。" : "计划已生成，西游云已关闭，可以执行安全写入。",
  };
}

export async function stagePendingXiyouHotApply() {
  const netSettings = runtime.settings.networkSettings || {};
  const activation = netSettings.activation || {};
  const pendingPlan = netSettings.pendingEgressPlan || [];
  if (!pendingPlan.length || !activation.scriptHash || activation.state !== "prepared") {
    throw new Error("没有刚生成的待应用计划，请先选择节点");
  }
  if (!await isXiyouCoreRunning()) {
    throw new Error("西游云当前未运行，请先启动西游云");
  }

  const prefsPath = getXiyouPreferencesPath();
  if (!fsSync.existsSync(prefsPath)) throw new Error(`未找到西游云配置文件: ${prefsPath}`);
  const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const backupPath = path.join(path.dirname(prefsPath), `shared_preferences_backup_abc_${stamp}.json`);
  await fs.copyFile(prefsPath, backupPath);

  activation.state = "awaiting_save";
  activation.backupPath = backupPath;
  activation.stagedAt = new Date().toISOString();
  activation.failure = "";
  netSettings.activation = activation;
  runtime.settings.networkSettings = netSettings;
  await saveSettings();

  const scriptCode = createXiyouOverrideScript(pendingPlan);
  addLog("network", `新脚本已生成并备份原配置，等待西游云编辑器保存 (Hash: ${activation.scriptHash.slice(0, 8)})`);
  return {
    ok: true,
    backend: "xiyouyun",
    state: "awaiting_save",
    scriptCode,
    expectedPorts: activation.expectedPorts || pendingPlan.map((item) => Number(item.port)),
    message: "脚本已复制。请在西游云的 Antigravity 脚本编辑器中全选、粘贴并保存；保存后会自动验证，无需重启西游云。",
  };
}

export async function getPendingActivationReadiness() {
  const netSettings = runtime.settings.networkSettings || {};
  const activation = netSettings.activation || {};
  const pendingPlan = netSettings.pendingEgressPlan || [];
  const coreRunning = await isXiyouCoreRunning();
  let scriptSaved = false;
  try {
    const prefsPath = getXiyouPreferencesPath();
    const inspect = inspectXiyouPreferences(await fs.readFile(prefsPath, "utf8"));
    scriptSaved = Boolean(inspect.isActive && inspect.scriptHash === activation.scriptHash);
  } catch {}

  const ports = await Promise.all(pendingPlan.map(async (item) => ({
    port: Number(item.port),
    alive: await canConnect(Number(item.port)),
  })));
  const portsReady = ports.length > 0 && ports.every((item) => item.alive);
  const ready = Boolean(coreRunning && scriptSaved && portsReady);
  let message = "等待在西游云编辑器中保存新脚本";
  if (scriptSaved && !portsReady) message = "已检测到脚本保存，等待独立端口生效";
  if (ready) message = "脚本和全部独立端口已生效，可以验证出口";
  return {
    ok: true,
    state: activation.state || "inactive",
    ready,
    coreRunning,
    scriptSaved,
    portsReady,
    ports,
    message,
  };
}

/**
 * 阶段 2：确认西游云已退出后，将标准脚本安全写入 shared_preferences.json
 */
export async function commitPendingXiyouScript() {
  const netSettings = runtime.settings.networkSettings || {};
  const activation = netSettings.activation || {};
  const pendingPlan = netSettings.pendingEgressPlan || [];

  if (!pendingPlan.length || !activation.scriptHash) {
    throw new Error("没有待提交的计划，请先生成配置计划");
  }
  if (activation.state !== "prepared") {
    throw new Error(`当前计划状态为 ${activation.state || "inactive"}，请重新生成配置计划后再写入`);
  }

  // 严防内存覆盖：西游云仍在运行时拒绝写入
  const isRunning = await isXiyouProcessesRunning({ strict: true });
  if (isRunning) {
    throw new Error("西游云仍在运行中！为防止配置文件被西游云内存状态覆写，请先彻底退出西游云客户端后再执行安全写入。");
  }

  const prefsPath = getXiyouPreferencesPath();
  if (!fsSync.existsSync(prefsPath)) throw new Error(`未找到西游云配置文件: ${prefsPath}`);

  const rawText = await fs.readFile(prefsPath, "utf8");
  const scriptCode = createXiyouOverrideScript(pendingPlan);
  const patchedText = patchXiyouPreferences(rawText, scriptCode);

  const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const backupPath = path.join(path.dirname(prefsPath), `shared_preferences_backup_abc_${stamp}.json`);
  await fs.copyFile(prefsPath, backupPath);
  try {
    await atomicWrite(prefsPath, patchedText);
    const verifyRaw = await fs.readFile(prefsPath, "utf8");
    const inspect = inspectXiyouPreferences(verifyRaw);
    if (!inspect.ok || inspect.currentId !== "abc-multi-proxy-script") {
      throw new Error("当前激活脚本 ID 不符");
    }
    if (inspect.scriptHash !== activation.scriptHash) {
      throw new Error("脚本内容 Hash 不一致");
    }
  } catch (error) {
    await atomicWrite(prefsPath, rawText).catch(() => {});
    throw new Error(`西游云配置写入校验失败，已恢复写入前备份：${error.message}`);
  }

  activation.state = "waiting_restart";
  activation.writtenAt = new Date().toISOString();
  activation.backupPath = backupPath;
  activation.failure = "";
  netSettings.activation = activation;
  runtime.settings.networkSettings = netSettings;
  await saveSettings();

  addLog("network", `配置已安全写入西游云 (备份: ${path.basename(backupPath)})，请手动启动西游云`);

  return {
    ok: true,
    state: "waiting_restart",
    preferencesPath: prefsPath,
    backupPath,
    message: "配置已安全写入西游云！现在请手动启动西游云，启动后点击“验证并激活出口”。",
  };
}

export function channelHealthFromMeasurement(measurement) {
  if (!measurement || typeof measurement !== "object") {
    return { health: "untested", healthMessage: "尚未测速", internetOk: null, latencyMs: null, testedAt: null };
  }
  if (measurement.ok === true) {
    return {
      health: "healthy",
      healthMessage: String(measurement.label || "最近测速可用"),
      internetOk: true,
      latencyMs: Number(measurement.valueMs) || null,
      testedAt: measurement.testedAt || null,
    };
  }
  return {
    health: "unstable",
    healthMessage: String(measurement.label || "最近测速未连通，可稍后重试"),
    internetOk: false,
    latencyMs: null,
    testedAt: measurement.testedAt || null,
  };
}

function cachedMeasurementForPlanItem(item, netSettings) {
  const measurements = netSettings.nodeMeasurements || {};
  const sourceNode = (netSettings.selectedNodes || []).find((node) => findActivatedEgress(node, [item]));
  const keys = [
    sourceNode?.id,
    sourceNode?.name,
    String(item?.id || "").replace(/^egress-/, ""),
    item?.name,
  ].map((value) => String(value || "")).filter(Boolean);
  for (const key of keys) {
    if (measurements[key]) return measurements[key];
  }
  return null;
}

/**
 * 阶段 3：硬校验配置、端口绑定和 Listener 状态。
 */
export async function verifyPendingActivation() {
  const netSettings = runtime.settings.networkSettings || {};
  const activation = netSettings.activation || {};
  const pendingPlan = netSettings.pendingEgressPlan || [];
  const isEmbedded = netSettings.backend === "embedded-mihomo";

  if (!pendingPlan.length || !activation.scriptHash) {
    throw new Error("没有待验证的计划，请先生成计划");
  }
  if (activation.state !== "waiting_restart" && activation.state !== "awaiting_save") {
    throw new Error(`当前计划状态为 ${activation.state || "inactive"}，请先应用新脚本再验证`);
  }

  if (isEmbedded) {
    const status = await embeddedMihomo.status();
    if (!status.running) throw new Error("内置 Mihomo 尚未运行");
    await embeddedMihomo.verifyBindings(pendingPlan);
  } else {
    // 1. 检查西游云核心进程
    const coreRunning = await isXiyouCoreRunning();
    if (!coreRunning) {
      throw new Error("西游云核心进程 (XiyouCore) 尚未运行，请确认您已打开西游云");
    }

    // 2. 校验文件当前生效的脚本 Hash
    const prefsPath = getXiyouPreferencesPath();
    if (!fsSync.existsSync(prefsPath)) {
      throw new Error(`配置验证失败：未找到西游云配置文件 ${prefsPath}`);
    }
    const rawText = await fs.readFile(prefsPath, "utf8");
    const inspect = inspectXiyouPreferences(rawText);
    if (!inspect.isActive || inspect.scriptHash !== activation.scriptHash) {
      activation.state = "failed";
      activation.failure = "西游云当前配置被其他脚本覆盖或 ID 不符";
      await saveSettings();
      throw new Error(`配置验证失败：${activation.failure}`);
    }
  }

  // 3. 校验所有预计端口是否已开始监听
  const portsStatus = await Promise.all(
    pendingPlan.map(async (item) => ({
      port: item.port,
      name: item.name,
      country: item.country,
      region: item.region,
      isCustomIsp: item.isCustomIsp,
      alive: await canConnect(item.port),
    }))
  );

  const deadPorts = portsStatus.filter((p) => !p.alive);
  if (deadPorts.length > 0) {
    activation.state = "failed";
    activation.failure = `端口 ${deadPorts.map((p) => p.port).join(", ")} 未正常监听`;
    await saveSettings();
    throw new Error(`端口验证失败：${activation.failure}。请检查${isEmbedded ? "内置 Mihomo" : "西游云脚本"}是否已正确加载。`);
  }

  // 4. 端到端出口国家/地区真实核对 (台湾->TW, 新加坡->SG, 美国->US, 日本->JP)
  const regionExpectedCode = {
    "台湾": "TW",
    "新加坡": "SG",
    "美国": "US",
    "日本": "JP",
    "韩国": "KR",
    "英国": "GB",
  };

  const geoResults = {};
  const verifiedPlan = [];
  for (const item of pendingPlan) {
    if (isEmbedded) {
      const health = channelHealthFromMeasurement(cachedMeasurementForPlanItem(item, netSettings));
      geoResults[item.port] = {
        ok: false,
        skipped: true,
        health: health.health,
        message: health.healthMessage,
      };
      verifiedPlan.push({
        ...item,
        state: "active",
        verified: true,
        proxyCoreOk: true,
        listenerOk: true,
        internetOk: health.internetOk,
        geoOk: null,
        health: health.health,
        healthMessage: health.healthMessage,
        healthTestedAt: health.testedAt,
        latencyMs: health.latencyMs,
        realGeo: null,
      });
      continue;
    }

    const geo = await probeProxyEgressGeo(item.port);
    geoResults[item.port] = geo;

    if (!geo.ok) {
      activation.state = "failed";
      activation.failure = `端口 ${item.port} (${item.name}) 无法确认真实出口：${geo.error || geo.errorType || "未知错误"}`;
      await saveSettings();
      throw new Error(activation.failure);
    }

    if (item.region && regionExpectedCode[item.region]) {
      const expCode = regionExpectedCode[item.region];
      if (!geo.countryCode || geo.countryCode === "GLOBAL" || geo.countryCode !== expCode) {
        activation.state = "failed";
        activation.failure = `端口 ${item.port} (${item.name}) 预期出口地区为 [${expCode}]，实测出口却为 [${geo.countryCode} · ${geo.country}]！已被硬核拦截防止串线。`;
        await saveSettings();
        throw new Error(activation.failure);
      }
    }

    verifiedPlan.push({
      ...item,
      state: geo.countryCode === "GLOBAL" ? "active_geo_unknown" : "active",
      verified: true,
      listenerOk: true,
      internetOk: true,
      geoOk: geo.countryCode !== "GLOBAL",
      latencyMs: geo.latencyMs || null,
      realGeo: {
        ip: geo.ip || "",
        countryCode: geo.countryCode || "GLOBAL",
        country: geo.country || "",
        region: geo.region || "",
        isp: geo.isp || "",
      },
    });
  }

  // 5. 配置硬校验通过后转正；网络健康状态可单独复测，不触发整组回滚。
  runtime.egressPlan = verifiedPlan;
  netSettings.egressPlan = verifiedPlan;
  netSettings.pendingEgressPlan = [];
  netSettings.lastSyncedAt = new Date().toISOString();
  activation.state = "active";
  activation.verifiedAt = new Date().toISOString();
  activation.failure = "";
  netSettings.activation = activation;
  runtime.settings.networkSettings = netSettings;
  await reconcileAccountProxyBindings(verifiedPlan);
  await saveSettings();
  if (!isEmbedded) await embeddedMihomo.stop().catch(() => {});

  addLog("network", isEmbedded
    ? `✓ 内置 Mihomo 已验证 ${pendingPlan.length} 个端口的配置、回环监听与节点绑定；公网状态可单独复测`
    : `✓ 西游云已验证 ${pendingPlan.length} 个端口全链路真实出口`);

  return {
    ok: true,
    backend: netSettings.backend || "xiyouyun",
    state: "active",
    egressPlan: publicEgressPlan(runtime.egressPlan),
    activation,
    geoResults,
    message: isEmbedded
      ? "✓ 独立通道已生效：配置、端口与节点绑定均已验证；公网状态可随时点击测速复查。"
      : "✓ 所有独立端口与真实出口国家已 100% 校验通过，OAuth 与多账号通道已解锁！",
  };
}

/**
 * 恢复本次写入前的西游云偏好设置。调用前必须彻底退出西游云。
 */
export async function rollbackPendingXiyouScript() {
  const netSettings = runtime.settings.networkSettings || {};
  const activation = netSettings.activation || {};
  const prefsPath = getXiyouPreferencesPath();
  const backupPath = path.resolve(String(activation.backupPath || ""));
  const prefsDir = path.dirname(path.resolve(prefsPath));
  const backupDir = path.dirname(backupPath);

  if (await isXiyouProcessesRunning({ strict: true })) {
    throw new Error("西游云仍在运行中，请彻底退出西游云后再恢复备份");
  }
  if (!activation.backupPath || backupDir.toLowerCase() !== prefsDir.toLowerCase() || !path.basename(backupPath).startsWith("shared_preferences_backup_abc_")) {
    throw new Error("没有可恢复的本次写入备份");
  }
  if (!fsSync.existsSync(backupPath)) {
    throw new Error(`西游云备份文件不存在：${backupPath}`);
  }

  const backupText = await fs.readFile(backupPath, "utf8");
  const backupInspect = inspectXiyouPreferences(backupText);
  if (!backupInspect.ok) {
    throw new Error(`西游云备份文件损坏：${backupInspect.error || "无法解析"}`);
  }
  await atomicWrite(prefsPath, backupText);

  runtime.egressPlan = [];
  netSettings.egressPlan = [];
  netSettings.pendingEgressPlan = [];
  netSettings.activation = {
    ...defaultSettings().networkSettings.activation,
    state: "inactive",
    failure: "已恢复写入前备份，等待重新生成计划",
  };
  runtime.settings.networkSettings = netSettings;
  await saveSettings();
  addLog("network", `已恢复西游云写入前备份：${path.basename(backupPath)}`, "warn");

  return {
    ok: true,
    backend: netSettings.backend || "xiyouyun",
    state: "inactive",
    preferencesPath: prefsPath,
    message: "已恢复写入前的西游云配置。现在可以重新启动西游云，或重新生成独立端口计划。",
  };
}

/**
 * 统一出口门禁验证 (P0-9 严格出口保护)
 * 在 isolated 模式下严禁未指定出口或出口未激活/未验证/端口未监听，绝不允许 silent fallback 到默认代理或系统代理
 */
export async function requireVerifiedEgress(proxyPort = 0, { requireListening = true } = {}) {
  const netSettings = runtime.settings?.networkSettings || {};
  const mode = netSettings.mode || "isolated";

  if (mode !== "isolated") {
    // default 模式允许默认代理
    return { ok: true, mode: "default", proxyPort: proxyPort || 0 };
  }

  const port = Number(proxyPort);
  if (!port || port <= 0) {
    throw new Error("[多通道安全隔离门禁] 当前处于多通道隔离模式，必须指定合法的专属独立出口端口，严禁直连或使用默认代理！");
  }

  const activation = netSettings.activation || {};
  const activationUsable = activation.state === "active" || activation.state === "partial";
  if (!activationUsable) {
    throw new Error(`[多通道安全隔离门禁] 多通道网络尚未完全就绪 (当前状态: ${activation.state || "inactive"})，已拦截操作。请先在网络设置中激活通道。`);
  }

  const activePlan = runtime.egressPlan || netSettings.egressPlan || [];
  const matched = activePlan.find((p) => Number(p.port) === port);
  if (!matched) {
    throw new Error(`[多通道安全隔离门禁] 端口 ${port} 未在已激活的独立通道计划中登记，严禁使用非授权出口！`);
  }

  const isEmbedded = netSettings.backend === "embedded-mihomo";
  if (matched.verified === false || (!isEmbedded && matched.internetOk === false)) {
    throw new Error(`[多通道安全隔离门禁] 端口 ${port} (${matched.proxyName || matched.proxy}) 未通过全链路真实出口验证，禁止发起认证或流量！`);
  }

  if (requireListening) {
    const isListening = await canConnect(port, 400);
    if (!isListening) {
      const backendLabel = netSettings.backend === "embedded-mihomo" ? "内置 Mihomo" : "西游云脚本";
      throw new Error(`[多通道安全隔离门禁] 端口 ${port} 当前没有监听，请重新应用${backendLabel}配置！`);
    }
  }

  return { ok: true, egress: matched, proxyPort: port };
}

export async function applySelectedNodes(selectedNodes = [], forceUrl = null, forceCustomIsp = null, forceCustomNodes = null, forceBackend = null, forceChannelLimit = null, forceManualPorts = null) {
  return prepareSelectedNodes(selectedNodes, forceUrl, forceCustomIsp, forceCustomNodes, forceBackend, forceChannelLimit, forceManualPorts);
}

export async function injectXiyouyunRelayScript(egressPlan = []) {
  const prefsPath = path.join(getClashConfigDir(), "shared_preferences.json");
  if (!fsSync.existsSync(prefsPath)) throw new Error(`未找到西游云配置文件: ${prefsPath}`);

  const rawText = await fs.readFile(prefsPath, "utf8");
  const scriptCode = createXiyouOverrideScript(egressPlan);
  const patched = patchXiyouPreferences(rawText, scriptCode);

  const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const backupPath = path.join(path.dirname(prefsPath), `shared_preferences_backup_abc_${stamp}.json`);
  await fs.copyFile(prefsPath, backupPath);
  await atomicWrite(prefsPath, patched);
  return { ok: true, preferencesPath: prefsPath, backupPath };
}

async function syncSubscriptionNodes(forceUrl = null, forceCustomIsp = null) {
  return fetchSubscriptionCandidateNodes(forceUrl, forceCustomIsp);
}

/**
 * 纯读接口：绝不隐式修改或写入西游云配置
 */
async function getAvailableProxyNodes() {
  const activePort = await detectActiveProxyPort();
  const netSettings = runtime.settings.networkSettings || { mode: "isolated" };

  // 模式 1：默认网络模式
  if (netSettings.mode === "default") {
    return [
      {
        id: "default",
        name: "默认网络 / 规则分流",
        protocol: "RULE",
        country: "🌐",
        port: activePort,
        desc: "跟随系统或代理软件当前选中的生效节点",
        display: `[RULE] 🌐 默认网络（跟随系统/代理软件当前生效节点） [端口 ${activePort}]`,
      },
    ];
  }

  // 模式 2：高级多出口隔离模式（仅返回已完成 verify 的 active 计划）
  const isActive = netSettings.activation?.state === "active";
  const result = (isActive && runtime.egressPlan && runtime.egressPlan.length > 0)
    ? publicEgressPlan(runtime.egressPlan)
    : [];

  return result;
}

function findBrowserPath() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    path.join(os.homedir(), "AppData", "Local", "Google", "Chrome", "Application", "chrome.exe"),
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    path.join(os.homedir(), "AppData", "Local", "Microsoft", "Edge", "Application", "msedge.exe"),
  ];
  for (const p of candidates) {
    if (fsSync.existsSync(p)) return p;
  }
  return null;
}

async function launchSafeBrowser({ authUrl, proxyPort, nodeName }) {
  const browserPath = findBrowserPath();
  if (!browserPath) {
    throw new Error("未在系统中找到 Chrome 或 Edge 浏览器，请手动复制授权链接在浏览器中打开");
  }

  const verified = await requireVerifiedEgress(proxyPort);
  const effectivePort = verified.mode === "default" ? (Number(proxyPort) || await detectActiveProxyPort()) : verified.proxyPort;

  const tempProfile = path.join(os.tmpdir(), `abc-oauth-profile-${effectivePort || "default"}-${Date.now()}`);
  const args = [
    `--user-data-dir=${tempProfile}`,
    "--no-first-run",
    "--no-default-browser-check",
  ];

  if (effectivePort > 0) {
    args.push(`--proxy-server=http://127.0.0.1:${effectivePort}`);
  }

  args.push("https://ip.sb");
  args.push(authUrl);

  const child = spawn(browserPath, args, {
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  addLog("oauth", `已调起隔离安全浏览器（节点: ${nodeName || "独立出口"}, 生效端口: ${effectivePort}）`);
  return { launched: true, browser: path.basename(browserPath), port: effectivePort };
}

export async function startOAuth(options = {}, {
  sessions = pendingOAuthStates, now = Date.now, ensureProxy = startProxy,
  verifyEgress = requireVerifiedEgress, discoverProxyPort = detectActiveProxyPort,
  readAccounts = getAccounts, requestProxy = proxyRequest,
  openBrowser = launchSafeBrowser, log = addLog,
} = {}) {
  pruneOAuthSessions(sessions, now());
  if ([...sessions.values()].some((session) => !session.result)) {
    const error = new Error("已有 Google 登录正在进行，请先完成该登录；未完成的会话将在 10 分钟后过期");
    error.status = 409;
    throw error;
  }

  // ponytail: 全局串行登录；只有上游提供 state 对应的账号身份后才允许并发。
  const reservation = Symbol("starting-oauth");
  const pending = { createdAt: now() };
  sessions.set(reservation, pending); // 必须在第一个 await 之前占位。
  let state = "";
  try {
    await ensureProxy();
    const proxyPort = Number(options.proxyPort) || 0;
    const verified = await verifyEgress(proxyPort);
    const effectivePort = verified.mode === "default" ? (proxyPort || await discoverProxyPort()) : verified.proxyPort;
    const proxyName = String(verified.egress?.name || options.proxyName || "").trim();
    const existingAccounts = await readAccounts(true);
    const payload = await requestProxy("/antigravity-auth-url?is_webui=true", { management: true });
    if (!payload.url || typeof payload.state !== "string" || !payload.state) throw new Error("CLIProxyAPI 未返回 OAuth 地址");
    if (sessions.get(reservation) !== pending || now() - pending.createdAt >= OAUTH_SESSION_TTL_MS) {
      throw new Error("Google 登录准备已超时，请重新发起登录");
    }
    state = payload.state;
    Object.assign(pending, {
      proxyPort: effectivePort, proxyName,
      mode: verified.mode || "isolated",
      egressId: verified.egress?.egressId || verified.egress?.fingerprint || "",
      existingAccountKeys: existingAccounts.flatMap(accountIdentityKeys),
    });
    sessions.set(state, pending);
    sessions.delete(reservation);

    let browserResult = null;
    if (options.launchBrowser) {
      browserResult = await openBrowser({ authUrl: payload.url, proxyPort, nodeName: proxyName });
    }
    log("oauth", `已创建 Antigravity OAuth 登录会话${proxyName ? ` (指定节点: ${proxyName})` : ""}`);
    return { url: payload.url, state, browser: browserResult };
  } catch (error) {
    if (sessions.get(reservation) === pending) sessions.delete(reservation);
    if (state && sessions.get(state) === pending) sessions.delete(state);
    throw error;
  }
}

export async function oauthStatus(state, {
  sessions = pendingOAuthStates, now = Date.now, runtimeState = runtime,
  readAccounts = getAccounts, requestProxy = proxyRequest, verifyEgress = requireVerifiedEgress,
  bindAccount = setAccountProxyUrl, persistSettings = saveSettings, log = addLog,
} = {}) {
  pruneOAuthSessions(sessions, now());
  const pending = sessions.get(state);
  if (!pending) return { status: "error", error: "Google 登录会话不存在或已过期，请重新发起登录" };
  if (pending.result) return pending.result;
  if (pending.pollPromise) return pending.pollPromise;

  pending.pollPromise = (async () => {
    const payload = await requestProxy(`/get-auth-status?state=${encodeURIComponent(state)}`, { management: true });
    if (["wait", "pending"].includes(payload.status)) return payload;
    if (payload.status !== "ok") return pending.result = {
      ...payload, status: "error",
      error: payload.error || payload.message || "上游登录会话已终止，请重新发起登录",
    };
    runtimeState.accountCache.at = 0;
    runtimeState.modelCache.at = 0;

    if (pending.mode === "isolated" || pending.proxyName) {
      const accounts = await readAccounts(true);
      const existingKeys = new Set(pending.existingAccountKeys);
      const candidates = accounts.filter((account) => {
        const keys = accountIdentityKeys(account);
        return keys.length > 0 && keys.every((key) => !existingKeys.has(key));
      });
      if (candidates.length !== 1) {
        return pending.result = {
          status: "error",
          error: "OAuth 已完成，但无法唯一识别本次登录账号；未更改任何出口绑定。重新授权的原绑定会保留，请在账号列表中手动确认或绑定出口。",
        };
      }
      const target = candidates[0];
      const verified = await verifyEgress(pending.proxyPort);
      const matchedEgress = verified.egress;
      const currentEgressId = matchedEgress?.egressId || matchedEgress?.fingerprint || "";
      if ((verified.mode || "isolated") !== pending.mode || currentEgressId !== pending.egressId) {
        throw new Error("登录期间出口计划已改变，未自动绑定账号，请在账号列表中确认出口");
      }
      if (sessions.get(state) !== pending || now() - pending.createdAt >= OAUTH_SESSION_TTL_MS) {
        throw new Error("Google 登录会话已过期，未自动绑定账号，请重新确认出口");
      }
      if (pending.proxyPort > 0) await bindAccount(target, pending.proxyPort);
      if (!runtimeState.settings.accountProxies) runtimeState.settings.accountProxies = {};
      runtimeState.settings.accountProxies[target.email || target.id || target.name] = {
        egressId: currentEgressId,
        name: matchedEgress?.name || pending.proxyName,
        port: Number(pending.proxyPort),
        boundAt: new Date(now()).toISOString(),
      };
      await persistSettings();
      log("oauth", `账号 ${target.email || target.id} 已成功绑定节点: ${pending.proxyName} (出口端口 ${pending.proxyPort})`);
    }
    log("oauth", "Google OAuth 登录完成");
    return pending.result = payload;
  })().catch((error) => {
    return pending.result = { status: "error", error: redact(error.message || "登录状态读取失败，请重新发起登录") };
  }).finally(() => { pending.pollPromise = null; });
  return pending.pollPromise;
}

async function backupIfChanged(filePath, nextContent) {
  let current = "";
  try {
    current = await fs.readFile(filePath, "utf8");
  } catch {}
  if (!current || current === nextContent) return null;
  const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const backupDir = path.join(DATA_DIR, "backups", "codex", stamp);
  await fs.mkdir(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, path.basename(filePath));
  await atomicWrite(backupPath, current);
  if (await hashFile(backupPath) !== await hashFile(filePath)) {
    throw new Error("Codex profile backup verification failed");
  }
  return backupPath;
}

function powershellLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function codexAppUserModelId(appPath) {
  const normalized = String(appPath || "").replaceAll("/", "\\");
  const packageDirectory = normalized.match(/\\WindowsApps\\([^\\]+)\\/i)?.[1] || "";
  const match = packageDirectory.match(/^(.+?)_[^_]+_(?:x64|x86|arm64|neutral)__([^_]+)$/i);
  return match ? `${match[1]}_${match[2]}!App` : "";
}

async function writeCodexLauncher(model = runtime.settings.defaultModel) {
  const preferredPath = runtime.settings.codexAppPath || process.env.CODEX_APP_PATH || "";
  const preferredAppId = codexAppUserModelId(preferredPath);
  const script = `$ErrorActionPreference = 'Stop'
$appId = ${powershellLiteral(preferredAppId)}
$settingsPath = ${powershellLiteral(SETTINGS_PATH)}
$bridgeUrl = ${powershellLiteral(`http://${UI_HOST}:${UI_PORT}`)}
$model = ${powershellLiteral(model)}
if (-not (Test-Path -LiteralPath $settingsPath)) { throw 'Bridge settings were not found.' }
$settings = Get-Content -Raw -Encoding UTF8 -LiteralPath $settingsPath | ConvertFrom-Json
$headers = @{ 'X-Bridge-Key' = $settings.uiKey }
$body = @{ model = $model } | ConvertTo-Json

$codexProcesses = Get-Process -Name ChatGPT -ErrorAction SilentlyContinue
foreach ($process in $codexProcesses) { [void]$process.CloseMainWindow() }
$deadline = (Get-Date).AddSeconds(10)
while ((Get-Process -Name ChatGPT -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 250
}
Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Stop-Process -ErrorAction Stop
Write-Output 'Codex has exited.'

if ([string]::IsNullOrWhiteSpace($appId)) {
  $package = Get-AppxPackage | Where-Object {
    $_.Name -match '^OpenAI\\.(Codex|ChatGPT)$' -or $_.PackageFamilyName -match '^OpenAI\\.(Codex|ChatGPT)_'
  } | Select-Object -First 1
  if ($package) { $appId = $package.PackageFamilyName + '!App' }
}

if ([string]::IsNullOrWhiteSpace($appId)) {
  throw 'The Codex Store AppID was not found. Set the current ChatGPT.exe path in Advanced Settings.'
}

$activated = $false
try {
  Invoke-RestMethod -Method Post -Uri ($bridgeUrl + '/api/codex/activate') -Headers $headers -ContentType 'application/json' -Body $body | Out-Null
  $activated = $true
  $target = 'shell:AppsFolder\\' + $appId
  Start-Process -FilePath 'explorer.exe' -ArgumentList @($target) -ErrorAction Stop | Out-Null
  Write-Output ('Codex API Service activation sent: ' + $appId)

  $deadline = (Get-Date).AddSeconds(20)
  while (-not (Get-Process -Name ChatGPT -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
  }
  if (-not (Get-Process -Name ChatGPT -ErrorAction SilentlyContinue)) {
    throw 'Codex did not start within 20 seconds.'
  }

  Start-Sleep -Seconds 3
  Invoke-RestMethod -Method Post -Uri ($bridgeUrl + '/api/codex/reapply') -Headers $headers -ContentType 'application/json' -Body '{}' | Out-Null
  Write-Output ('Codex API Service is active with model: ' + $model)
} catch {
  if ($activated) {
    try {
      Invoke-RestMethod -Method Post -Uri ($bridgeUrl + '/api/codex/restore') -Headers $headers -ContentType 'application/json' -Body '{}' | Out-Null
    } catch {}
  }
  throw
}
`;
  const command = `@echo off\r
chcp 65001 >nul 2>&1\r
title Codex API Service - Antigravity\r
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch-codex-api-service.ps1"\r
if errorlevel 1 (\r
  echo.\r
  pause\r
)\r
`;
  await Promise.all([
    fs.writeFile(CODEX_LAUNCHER_PS1_PATH, script, "utf8"),
    fs.writeFile(CODEX_LAUNCHER_PATH, command, "utf8"),
  ]);
  return { cmdPath: CODEX_LAUNCHER_PATH, ps1Path: CODEX_LAUNCHER_PS1_PATH };
}

let codexConfigOperation = Promise.resolve();

// ponytail: one queue for the single configured Codex Home; never overlap apply/restore.
function serializeCodexConfig(operation) {
  const pending = codexConfigOperation.then(operation);
  codexConfigOperation = pending.catch(() => {});
  return pending;
}

function prepareCodex(modelRequested = "") {
  return serializeCodexConfig(() => prepareCodexUnlocked(modelRequested));
}

async function prepareCodexUnlocked(modelRequested = "") {
  await startProxy();
  const accounts = await getAccounts(true);
  if (!accounts.some((account) => !account.disabled && !account.unavailable)) throw new Error("没有可用的 Antigravity 账号，请先完成 Google OAuth 登录");
  const models = await waitForModels();
  if (!models.length) throw new Error("代理没有返回可用模型，请刷新账号状态后重试");
  const savedModel = models.some((item) => item.id === runtime.settings.defaultModel)
    ? runtime.settings.defaultModel : "";
  const model = chooseDefaultModel(models, modelRequested || savedModel);
  const codexHome = codexHomePath();
  const profilePath = path.join(codexHome, "antigravity.config.toml");
  const configPath = path.join(codexHome, "config.toml");
  const authPath = path.join(codexHome, "auth.json");
  const catalog = `${JSON.stringify(createModelCatalog(models), null, 2)}\n`;
  const profile = createCodexProfile({
    port: UI_PORT,
    model,
    catalogPath: CATALOG_PATH,
    bearerToken: runtime.settings.clientKey,
  });
  const currentConfig = await fs.readFile(path.join(liveCodexHomePath(), "config.toml"), "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const config = createActiveCodexConfig(currentConfig, {
    port: UI_PORT,
    model,
    catalogPath: CATALOG_PATH,
    bearerToken: runtime.settings.clientKey,
  });
  const auth = createCodexApiAuth();
  const backupPath = await backupIfChanged(profilePath, profile);
  await fs.mkdir(codexHome, { recursive: true });
  await applyFiles([
    { path: CATALOG_PATH, data: catalog },
    { path: profilePath, data: profile },
    { path: configPath, data: config },
    { path: authPath, data: auth },
  ]);
  const launcher = await writeCodexLauncher(model);
  runtime.settings.defaultModel = model;
  runtime.settings.codexApiPrepared = true;
  await saveSettings();
  addLog("codex", `已准备 Codex API Service 暂存配置，默认模型 ${model}`);
  return {
    model,
    profilePath,
    configPath,
    authPath,
    catalogPath: CATALOG_PATH,
    launcherPath: launcher.cmdPath,
    backupPath,
    modelCount: models.length,
  };
}

function codexHomePath() {
  return path.resolve(CODEX_HOME_DIR);
}

function liveCodexHomePath() {
  return path.resolve(runtime.settings.codexHome || detectCodexHome());
}

async function backupLiveCodex() {
  const existing = path.resolve(runtime.settings.codexActiveBackup || "");
  const backupRoot = path.resolve(ACTIVE_BACKUP_ROOT);
  const liveHome = liveCodexHomePath();
  if (runtime.settings.codexActiveBackup) {
    if (!existing.startsWith(`${backupRoot}${path.sep}`)) throw new Error("Codex 备份目录不合法，拒绝接管");
    const manifest = await readJson(path.join(existing, "manifest.json"), null);
    if (!manifest?.liveHome || path.resolve(manifest.liveHome) !== liveHome) {
      throw new Error("当前 Codex 备份缺失或属于其他目录，请先完成恢复");
    }
    await verifySnapshot(existing, manifest);
    return existing;
  }

  const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const backupDir = path.join(ACTIVE_BACKUP_ROOT, `${stamp}-${crypto.randomBytes(4).toString("hex")}`);
  const manifest = await createSnapshot(liveHome, backupDir, ["config.toml", "auth.json"]);
  await writeJson(path.join(backupDir, "manifest.json"), manifest);
  await verifySnapshot(backupDir, manifest);
  runtime.settings.codexActiveBackup = backupDir;
  await saveSettings();
  return backupDir;
}

async function restoreCodexSnapshot(backupDir, manifest) {
  const authEntry = manifest.files?.find((file) => file.name === "auth.json");
  const authExisted = authEntry ? authEntry.existed : manifest.authExists;
  const appliedAuth = manifest.applied?.["auth.json"];
  const currentAuth = await hashFile(path.join(manifest.liveHome, "auth.json"));
  // Never roll back credentials that Bridge did not write, or a later user login/refresh.
  const expectedAuth = appliedAuth || sha256(createCodexApiAuth());
  const preserveAuth = (authExisted && !appliedAuth) || (currentAuth !== null && currentAuth !== expectedAuth);
  await restoreSnapshot(backupDir, manifest, { preserveFiles: preserveAuth ? ["auth.json"] : [] });
}

function activateCodexConfig(modelRequested = "") {
  return serializeCodexConfig(() => activateCodexConfigUnlocked(modelRequested));
}

async function activateCodexConfigUnlocked(modelRequested = "") {
  const prepared = await prepareCodexUnlocked(modelRequested);
  const liveHome = liveCodexHomePath();
  const backupPath = await backupLiveCodex();
  let manifest = await readJson(path.join(backupPath, "manifest.json"), null);
  if (!manifest) throw new Error("Codex backup manifest is incomplete");
  manifest = await updateSnapshotState(backupPath, manifest, "applying", { selectedModel: prepared.model });
  const configPath = path.join(liveHome, "config.toml");
  const authPath = path.join(liveHome, "auth.json");
  const config = await fs.readFile(prepared.configPath);

  // Preserve official user login and history in auth.json if already present
  const hasExistingAuth = fsSync.existsSync(authPath);
  const filesToApply = [{ path: configPath, data: config }];
  if (!hasExistingAuth) {
    const auth = await fs.readFile(prepared.authPath);
    filesToApply.push({ path: authPath, data: auth });
  }

  try {
    await applyFiles(filesToApply);
    manifest = await updateSnapshotState(backupPath, manifest, "active", {
      applied: {
        ...manifest.applied,
        "config.toml": await hashFile(configPath),
        ...(hasExistingAuth ? {} : { "auth.json": await hashFile(authPath) }),
      },
    });
  } catch (error) {
    try {
      await restoreCodexSnapshot(backupPath, manifest);
      await updateSnapshotState(backupPath, manifest, "failed-restored", { failure: error.message });
      runtime.settings.codexActiveBackup = "";
      await saveSettings();
    } catch (restoreError) {
      throw new AggregateError([error, restoreError], "Codex takeover failed and automatic restore also failed");
    }
    throw error;
  }
  addLog("codex", `API Service 配置已应用；默认模型 ${prepared.model}，原登录与历史会话已保留`);
  return {
    ...prepared,
    liveHome,
    configPath,
    authPath: hasExistingAuth ? authPath : (filesToApply.find((f) => f.path === authPath)?.path || ""),
    backupPath,
  };
}

function switchCodexModel(modelRequested) {
  return serializeCodexConfig(() => switchCodexModelUnlocked(modelRequested));
}

async function switchCodexModelUnlocked(modelRequested) {
  const targetModel = String(modelRequested || "").trim();
  if (!targetModel) throw new Error("请指定要切换的模型名称");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]*$/.test(targetModel)) throw new Error("模型名称包含无效字符");
  const activeBackup = runtime.settings.codexActiveBackup ? await backupLiveCodex() : "";
  const liveHome = liveCodexHomePath();
  const configPath = path.join(liveHome, "config.toml");
  if (fsSync.existsSync(configPath)) {
    let content = await fs.readFile(configPath, "utf8");
    const rootSettings = content.split(/^[ \t]*\[/m, 1)[0];
    if (/^[ \t]*model_provider[ \t]*=[ \t]*["']antigravity_local["']/m.test(rootSettings)) {
      content = createActiveCodexConfig(content, {
        port: UI_PORT, model: targetModel, catalogPath: CATALOG_PATH, bearerToken: runtime.settings.clientKey,
      });
      await atomicWrite(configPath, content);
    }
  }

  const preparedConfig = path.join(CODEX_HOME_DIR, "config.toml");
  if (fsSync.existsSync(preparedConfig)) {
    let content = await fs.readFile(preparedConfig, "utf8");
    content = createActiveCodexConfig(content, {
      port: UI_PORT, model: targetModel, catalogPath: CATALOG_PATH, bearerToken: runtime.settings.clientKey,
    });
    await atomicWrite(preparedConfig, content);
  }

  if (activeBackup) {
    const backupDir = activeBackup;
    const manifest = await readJson(path.join(backupDir, "manifest.json"), null);
    if (!manifest) throw new Error("Codex backup manifest is incomplete");
    await updateSnapshotState(backupDir, manifest, "active", {
      selectedModel: targetModel,
      applied: { ...manifest.applied, "config.toml": await hashFile(configPath) },
    });
  }
  runtime.settings.defaultModel = targetModel;
  await saveSettings();
  await writeProxyConfig();
  addLog("codex", `已将 Codex 当前模型快速切换为 ${targetModel}`);
  return { status: "ok", model: targetModel };
}

function restoreCodexConfig(options = {}) {
  return serializeCodexConfig(() => restoreCodexConfigUnlocked(options));
}

async function restoreCodexConfigUnlocked() {
  const liveHome = path.resolve(liveCodexHomePath());
  const backupDir = path.resolve(runtime.settings.codexActiveBackup || "");
  const backupRoot = path.resolve(ACTIVE_BACKUP_ROOT);
  if (!runtime.settings.codexActiveBackup) {
    return { restored: false, skipped: true, liveHome, backupDir };
  }
  if (!backupDir.startsWith(`${backupRoot}${path.sep}`)) {
    throw new Error("Codex 备份目录不合法，拒绝恢复；原备份记录已保留");
  }
  let manifest = await readJson(path.join(backupDir, "manifest.json"), null);
  if (!manifest?.liveHome || path.resolve(manifest.liveHome) !== liveHome) {
    throw new Error("Codex 备份清单缺失或目录不匹配，无法恢复；原备份记录已保留");
  }
  await verifySnapshot(backupDir, manifest);
  manifest = await updateSnapshotState(backupDir, manifest, "restoring");
  await restoreCodexSnapshot(backupDir, manifest);
  await updateSnapshotState(backupDir, manifest, "restored");
  runtime.settings.codexActiveBackup = "";
  await saveSettings();
  addLog("codex", "已校验并恢复接管前配置；历史会话未修改");
  return { restored: true, liveHome, backupDir };
}

async function recoverInterruptedTakeover() {
  if (!runtime.settings?.codexActiveBackup) return false;
  const backupDir = path.resolve(runtime.settings.codexActiveBackup);
  const backupRoot = path.resolve(ACTIVE_BACKUP_ROOT);
  if (!backupDir.startsWith(`${backupRoot}${path.sep}`)) {
    throw new Error("Refusing to recover a Codex backup outside the bridge backup directory");
  }
  let manifest = await readJson(path.join(backupDir, "manifest.json"), null);
  if (!manifest) throw new Error("The active Codex backup manifest is missing");
  if (!manifest.liveHome || path.resolve(manifest.liveHome) !== liveCodexHomePath()) {
    throw new Error("The active Codex backup does not match the configured Codex Home");
  }
  if (["restored", "failed-restored", "recovered"].includes(manifest.state)) {
    runtime.settings.codexActiveBackup = "";
    await saveSettings();
    return true;
  }
  if (!["prepared", "applying", "restoring"].includes(manifest.state)) return false;
  const interruptedState = manifest.state;
  await restoreCodexSnapshot(backupDir, manifest);
  manifest = await updateSnapshotState(backupDir, manifest, "recovered", {
    recoveryReason: `bridge-started-after-${interruptedState}`,
  });
  runtime.settings.codexActiveBackup = "";
  await saveSettings();
  addLog("recovery", `Recovered interrupted Codex takeover from ${backupDir}`);
  return true;
}

async function resumeActiveTakeover() {
  if (!runtime.settings.codexActiveBackup) return false;
  const backupDir = path.resolve(runtime.settings.codexActiveBackup);
  const manifest = await readJson(path.join(backupDir, "manifest.json"), null);
  if (!manifest || (manifest.state && manifest.state !== "active")) return false;
  try {
    await startProxy();
    addLog("recovery", "Resumed the proxy for the active Codex takeover");
    return true;
  } catch (error) {
    addError("recovery", error);
    await restoreCodexConfig();
    addLog("recovery", "Restored the original Codex profile because the proxy could not restart", "warn");
    return false;
  }
}

function reapplyPreparedCodex() {
  return serializeCodexConfig(() => reapplyPreparedCodexUnlocked());
}

async function reapplyPreparedCodexUnlocked() {
  if (!await proxyHealth()) await startProxy();
  const backupDir = path.resolve(runtime.settings.codexActiveBackup || "");
  const backupRoot = path.resolve(ACTIVE_BACKUP_ROOT);
  if (!runtime.settings.codexActiveBackup || !backupDir.startsWith(`${backupRoot}${path.sep}`)) {
    throw new Error("Codex API Service takeover is not active");
  }
  let manifest = await readJson(path.join(backupDir, "manifest.json"), null);
  if (!manifest) throw new Error("Codex backup manifest is incomplete");
  if (!manifest.liveHome || path.resolve(manifest.liveHome) !== liveCodexHomePath()) {
    throw new Error("Codex backup does not match the configured Codex Home");
  }
  await verifySnapshot(backupDir, manifest);
  manifest = await updateSnapshotState(backupDir, manifest, "applying", { reapplying: true });
  const liveHome = liveCodexHomePath();
  const configPath = path.join(liveHome, "config.toml");
  try {
    const currentConfig = await fs.readFile(configPath, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    await applyFiles([
      { path: configPath, data: createActiveCodexConfig(currentConfig, {
        port: UI_PORT, model: manifest.selectedModel || runtime.settings.defaultModel,
        catalogPath: CATALOG_PATH, bearerToken: runtime.settings.clientKey,
      }) },
    ]);
    manifest = await updateSnapshotState(backupDir, manifest, "active", {
      reapplying: false,
      reappliedAt: new Date().toISOString(),
      applied: {
        ...manifest.applied,
        "config.toml": await hashFile(configPath),
      },
    });
  } catch (error) {
    await restoreCodexSnapshot(backupDir, manifest);
    await updateSnapshotState(backupDir, manifest, "failed-restored", { failure: error.message });
    runtime.settings.codexActiveBackup = "";
    await saveSettings();
    throw error;
  }
  return { active: true, model: manifest.selectedModel || runtime.settings.defaultModel };
}

async function activateCodex(modelRequested = "") {
  const prepared = await activateCodexConfig(modelRequested);
  return {
    ...prepared,
    activation: "manual-store-restart",
    launched: false,
    manualRestartRequired: true,
  };
}

let codexWatcherTimer = null;

function startCodexProcessWatcher() {
  if (codexWatcherTimer) return;
  let codexSeenRunning = false;
  let checksWithoutProcess = 0;

  codexWatcherTimer = setInterval(() => {
    execFile("tasklist.exe", ["/FI", "IMAGENAME eq ChatGPT.exe", "/FO", "CSV", "/NH"], async (err, stdout) => {
      if (err) return;
      const isRunning = String(stdout || "").includes("ChatGPT.exe");
      if (isRunning) {
        codexSeenRunning = true;
        checksWithoutProcess = 0;
      } else if (codexSeenRunning) {
        checksWithoutProcess++;
        if (checksWithoutProcess >= 1) {
          clearInterval(codexWatcherTimer);
          codexWatcherTimer = null;
          codexSeenRunning = false;
          checksWithoutProcess = 0;
          addLog("codex", "检测到 Codex 桌面端已退出，正在极速自动还原为官方配置...");
          try {
            if (runtime.settings.codexActiveBackup) {
              await restoreCodexConfig();
              addLog("codex", "已自动还原接管前配置；历史会话未修改");
            }
          } catch (restoreErr) {
            addLog("codex", `自动还原官方配置失败: ${restoreErr.message}`, "warn");
          }
        }
      }
    });
  }, 500);
}

async function launchCodex(modelRequested = "") {
  if (runtime.codexLaunch.running) throw new Error("Codex one-click launch is already running");
  const prepared = await prepareCodex(modelRequested);
  runtime.codexLaunch = { running: true, message: "Closing Codex and applying the API Service profile" };
  const child = spawn("powershell.exe", [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    CODEX_LAUNCHER_PS1_PATH,
  ], {
    cwd: DATA_DIR,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => addLog("codex-launch", chunk.toString("utf8").trim()));
  child.stderr.on("data", (chunk) => addLog("codex-launch", chunk.toString("utf8").trim(), "warn"));
  child.once("error", (error) => {
    runtime.codexLaunch = { running: false, message: error.message };
    addError("codex-launch", error);
  });
  child.once("exit", (code) => {
    runtime.codexLaunch = {
      running: false,
      message: code === 0 ? "Codex API Service started" : `Launcher exited with code ${code}`,
    };
    if (code) {
      addError("codex-launch", runtime.codexLaunch.message);
    } else {
      startCodexProcessWatcher();
    }
  });
  return {
    ...prepared,
    activation: "one-click",
    launched: true,
    launcherPid: child.pid,
  };
}

async function proxyState() {
  const running = await proxyHealth();
  const compatibility = await inspectProxyCompatibility();
  return {
    installed: Boolean(detectProxyBinary()),
    binaryPath: detectProxyBinary(),
    running,
    managed: running && Boolean(runtime.proxyProcess),
    starting: runtime.proxyStarting,
    startedAt: running ? runtime.proxyStartedAt : null,
    pid: runtime.proxyProcess?.pid || null,
    install: runtime.install,
    endpoint: `http://127.0.0.1:${runtime.settings.proxyPort}/v1`,
    compatibility,
  };
}

const CURRENT_VERSION = APP_VERSION;
let cachedVersionCheck = { at: 0, result: null };

async function checkAppVersion() {
  if (Date.now() - cachedVersionCheck.at < 60_000 && cachedVersionCheck.result) {
    return cachedVersionCheck.result;
  }
  try {
    const res = await fetch("https://api.github.com/repos/yu-hx-tom/antigravity-bridge-codex/releases/latest", {
      headers: { "User-Agent": "AntigravityCodexBridge" },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const data = await res.json();
      const latestTag = String(data.tag_name || "").replace(/^v/, "");
      const hasUpdate = Boolean(latestTag && latestTag !== CURRENT_VERSION && latestTag > CURRENT_VERSION);
      const resData = {
        currentVersion: CURRENT_VERSION,
        latestVersion: latestTag || CURRENT_VERSION,
        hasUpdate,
        releaseUrl: data.html_url || "https://github.com/yu-hx-tom/antigravity-bridge-codex/releases",
        releaseNotes: data.body || "",
      };
      cachedVersionCheck = { at: Date.now(), result: resData };
      return resData;
    }
  } catch {}
  return {
    currentVersion: CURRENT_VERSION,
    latestVersion: CURRENT_VERSION,
    hasUpdate: false,
    releaseUrl: "https://github.com/yu-hx-tom/antigravity-bridge-codex/releases",
    releaseNotes: "",
  };
}

export function summarizeChannelStatus(plan = [], alivePorts = [], capacity = DEFAULT_CHANNEL_LIMIT) {
  const ports = [...new Set((plan || []).map((item) => Number(item?.port)).filter(Boolean))];
  const alive = new Set((alivePorts || []).map(Number));
  const listening = ports.filter((port) => alive.has(port)).length;
  return {
    capacity: Number(capacity) || DEFAULT_CHANNEL_LIMIT,
    configured: ports.length,
    listening,
    failed: Math.max(0, ports.length - listening),
  };
}

async function dashboard() {
  const proxy = await proxyState();
  const history = await getHistory();
  const liveHome = liveCodexHomePath();
  const activeConfigPath = path.join(liveHome, "config.toml");
  const activeAuthPath = path.join(liveHome, "auth.json");
  const backupManifest = runtime.settings.codexActiveBackup
    ? await readJson(path.join(runtime.settings.codexActiveBackup, "manifest.json"), null)
    : null;
  const activeConfig = await fs.readFile(activeConfigPath, "utf8").catch(() => "");
  const selectedModel = activeConfig.match(/^\s*model\s*=\s*"([^"]+)"/m)?.[1]
    || runtime.settings.defaultModel
    || "";
  const backupMatches = backupManifest
    && path.resolve(backupManifest.liveHome || "") === liveHome;
  let accounts = [];
  let models = [];
  if (proxy.running) {
    [accounts, models] = await Promise.all([getAccounts(), getModels()]);
  }
  const networkSettings = runtime.settings.networkSettings || {};
  const activationState = String(networkSettings.activation?.state || "inactive");
  const channelPlan = ["active", "partial"].includes(activationState) ? (runtime.egressPlan || []) : [];
  const listenerStates = await Promise.all(channelPlan.map(async (item) => ({
    port: Number(item.port),
    alive: await canConnect(Number(item.port), 180),
  })));
  return {
    app: { name: "Antigravity Codex Bridge", version: APP_VERSION },
    proxy,
    history,
    settings: publicSettings(),
    accounts,
    models: models.map((model) => ({ ...model, capabilities: modelCapabilities(model.id) })),
    quotaRefreshing: runtime.quotaRefreshing,
    codex: {
      active: Boolean(backupMatches && activeConfig.includes('model_provider = "antigravity_local"')),
      restoreAvailable: Boolean(backupManifest),
      selectedModel,
      configPath: activeConfigPath,
      authPath: activeAuthPath,
      preparedHome: codexHomePath(),
      launcherPath: CODEX_LAUNCHER_PATH,
      launch: runtime.codexLaunch,
    },
    lastQuotaSweep: runtime.lastQuotaSweep || null,
    telemetry: globalTelemetryCollector.snapshot(),
    network: {
      ...summarizeChannelStatus(channelPlan, listenerStates.filter((item) => item.alive).map((item) => item.port), networkSettings.channelLimit),
      backend: networkSettings.backend || "xiyouyun",
      activationState,
    },
    xiyou: await getXiyouRuntimeStatus(),
    logs: runtime.logs.slice(-40),
    errors: runtime.errors,
    paths: {
      dataDir: DATA_DIR,
      authDir: AUTH_DIR,
      codexProfile: path.join(codexHomePath(), "antigravity.config.toml"),
      codexHome: codexHomePath(),
      liveCodexHome: liveCodexHomePath(),
      codexLauncher: CODEX_LAUNCHER_PATH,
    },
  };
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

async function readBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > 1_000_000) throw new Error("请求体过大");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function assertApiAccess(request) {
  if (request.headers["x-bridge-key"] !== runtime.settings.uiKey) {
    const error = new Error("无效的本地控制密钥");
    error.status = 401;
    throw error;
  }
  if (!["GET", "HEAD"].includes(request.method) && !String(request.headers["content-type"] || "").startsWith("application/json")) {
    const error = new Error("API 仅接受 application/json");
    error.status = 415;
    throw error;
  }
}

async function benchmarkModel(modelId = "") {
  const targetModel = modelId || runtime.settings.defaultModel || "gemini-3.7-flash-high";
  if (!await proxyHealth()) {
    throw new Error("核心服务离线，请先启动核心服务");
  }

  const reqId = `bench_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  globalTelemetryCollector.beginRequest({ requestId: reqId, model: targetModel, source: "benchmark" });

  const prompt = "Please respond with a brief 30-word sentence about space voyages.";
  let lastUsagePayload = null;
  let fullText = "";

  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), 25000);

  try {
    const url = `http://127.0.0.1:${runtime.settings.proxyPort}/v1/chat/completions`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${runtime.settings.clientKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: targetModel,
        messages: [{ role: "user", content: prompt }],
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: 80,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const err = new Error(`模型响应异常 (${res.status}): ${errText.slice(0, 100)}`);
      globalTelemetryCollector.failRequest(reqId, err);
      throw err;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith("data:")) continue;
        if (trimmed === "data: [DONE]") continue;
        try {
          const json = JSON.parse(trimmed.slice(5).trim());
          if (json.usage) {
            lastUsagePayload = json;
          }
          const delta = json.choices?.[0]?.delta?.content || "";
          if (delta) {
            globalTelemetryCollector.addOutputText(reqId, delta);
            fullText += delta;
          }
        } catch {}
      }
    }
  } catch (e) {
    globalTelemetryCollector.failRequest(reqId, e);
    throw e;
  } finally {
    clearTimeout(abortTimer);
  }

  const completed = globalTelemetryCollector.completeRequest(reqId, {
    usagePayload: lastUsagePayload,
    finalText: fullText,
  });

  const tokensPerSec = completed?.tokensPerSec ?? 0;
  const ttftMs = completed?.ttftMs ?? 0;
  const totalDurationMs = completed?.totalDurationMs ?? 0;
  const outputTokens = completed?.outputTokens ?? 0;
  const tokenSource = completed?.tokenSource ?? "unknown";
  const estimated = completed?.estimated ?? false;

  addLog("benchmark", `模型 [${targetModel}] 吞吐测速: ${tokensPerSec} tokens/s (首字: ${ttftMs}ms, 总耗时: ${totalDurationMs}ms, 输出: ${outputTokens} tokens, 来源: ${tokenSource})`);

  return {
    ok: true,
    model: targetModel,
    tokensPerSec,
    ttftMs,
    totalDurationMs,
    tokens: outputTokens,
    outputTokens,
    tokenSource,
  };
}

async function handleApi(request, response, url) {
  assertApiAccess(request);
  const key = `${request.method} ${url.pathname}`;
  let result;
  if (key === "GET /api/dashboard") result = await dashboard();
  else if (key === "GET /api/history") result = await getHistory(true);
  else if (key === "GET /api/proxy/compatibility") result = await inspectProxyCompatibility(true);
  else if (key === "GET /api/proxies/nodes") result = await getAvailableProxyNodes();
  else if (key === "GET /api/network/settings") {
    const netSettings = runtime.settings.networkSettings || defaultSettings().networkSettings;
    result = { ok: true, networkSettings: publicNetworkSettings(netSettings), egressPlan: publicEgressPlan(runtime.egressPlan || []) };
  } else if (key === "POST /api/network/settings") {
    const body = await readBody(request);
    const netSettings = runtime.settings.networkSettings || {};
    if (body.mode) netSettings.mode = body.mode === "default" ? "default" : "isolated";
    netSettings.backend = "embedded-mihomo";
    netSettings.backendChoiceVersion = 1;
    Object.assign(netSettings, planChannelPorts({
      channelLimit: body.channelLimit !== undefined ? body.channelLimit : netSettings.channelLimit,
      manualPorts: body.manualPorts !== undefined ? body.manualPorts : netSettings.manualPorts,
    }));
    if (body.subscriptionUrl !== undefined) netSettings.subscriptionUrl = String(body.subscriptionUrl).trim();
    if (body.customIspText !== undefined) netSettings.customIspText = String(body.customIspText).trim();
    if (Array.isArray(body.customNodes)) netSettings.customNodes = body.customNodes;
    runtime.settings.networkSettings = netSettings;

    if (netSettings.mode === "default") {
      if (netSettings.backend === "embedded-mihomo") await embeddedMihomo.stop().catch(() => {});
      try {
        const files = await fs.readdir(AUTH_DIR);
        for (const file of files) {
          if (file.endsWith(".json")) {
            const fp = path.join(AUTH_DIR, file);
            const obj = JSON.parse(await fs.readFile(fp, "utf8"));
            if (obj.proxy_url) {
              delete obj.proxy_url;
              await fs.writeFile(fp, JSON.stringify(obj, null, 2), "utf8");
            }
          }
        }
      } catch {}
      runtime.egressPlan = [];
      netSettings.egressPlan = [];
      netSettings.pendingEgressPlan = [];
      netSettings.activation = { ...defaultSettings().networkSettings.activation };
      runtime.settings.accountProxies = {};
      await saveSettings();
      result = { ok: true, networkSettings: publicNetworkSettings(netSettings), egressPlan: publicEgressPlan(runtime.egressPlan || []) };
    } else {
      await saveSettings();
      result = await syncSubscriptionNodes(netSettings.subscriptionUrl, netSettings.customIspText);
      setTimeout(() => { refreshQuota().catch(() => {}); }, 300);
    }
  } else if (key === "POST /api/network/account-login") {
    const body = await readBody(request).catch(() => ({}));
    const { apiBaseUrl, email, password } = body;
    try {
      const res = await loginAndFetchAccountSubscription({ apiBaseUrl, email, password });

      if (!runtime.settings.networkSettings) runtime.settings.networkSettings = {};
      Object.assign(runtime.settings.networkSettings, planChannelPorts({
        channelLimit: body.channelLimit !== undefined ? body.channelLimit : runtime.settings.networkSettings.channelLimit,
        manualPorts: body.manualPorts !== undefined ? body.manualPorts : runtime.settings.networkSettings.manualPorts,
      }));
      runtime.settings.networkSettings.importMode = "account";
      runtime.settings.networkSettings.accountSettings = {
        apiBaseUrl: res.apiBaseUrl,
        email: res.email,
        subscriptionUrl: res.subscriptionUrl,
        lastSyncedAt: new Date().toISOString(),
      };
      if (Array.isArray(body.customNodes)) runtime.settings.networkSettings.customNodes = body.customNodes;
      await saveSettings();

      const scoredNodes = pickRecommendedNodes([
        ...parseCustomNodesList(body.customNodes || []),
        ...res.parsedNodes,
      ], runtime.settings.networkSettings.channelLimit || DEFAULT_CHANNEL_LIMIT);
      await rememberMihomoSource(res.sourceText, res.parsedNodes);
      runtime.candidateNodes = scoredNodes;
      runtime.settings.networkSettings.candidateNodes = scoredNodes;
      runtime.settings.networkSettings.lastSyncedAt = new Date().toISOString();
      await saveSettings();
      result = {
        ok: true,
        message: `成功登录官方账号 (${res.email}) 并拉取 ${res.parsedNodes.length} 个出海节点`,
        warning: res.warning || "",
        nodes: scoredNodes,
        totalCount: scoredNodes.length,
        supportedCount: scoredNodes.length,
        recommendedCount: scoredNodes.filter((n) => n.recommended).length,
      };
    } catch (e) {
      result = {
        ok: false,
        error: e.message,
      };
    }
  } else if (key === "POST /api/network/fetch-nodes") {
    const body = await readBody(request).catch(() => ({}));
    const netSettings = runtime.settings.networkSettings || defaultSettings().networkSettings;
    Object.assign(netSettings, planChannelPorts({
      channelLimit: body.channelLimit !== undefined ? body.channelLimit : netSettings.channelLimit,
      manualPorts: body.manualPorts !== undefined ? body.manualPorts : netSettings.manualPorts,
    }));
    runtime.settings.networkSettings = netSettings;
    await saveSettings();
    result = await fetchSubscriptionCandidateNodes(
      body.subscriptionUrl !== undefined ? body.subscriptionUrl : null,
      body.customIspText !== undefined ? body.customIspText : null,
      body.accountCreds || null,
      body.customNodes !== undefined ? body.customNodes : null,
    );
  } else if (key === "POST /api/network/prepare-plan" || key === "POST /api/network/apply-nodes") {
    const body = await readBody(request).catch(() => ({}));
    result = await prepareSelectedNodes(
      body.selectedNodes || [],
      body.subscriptionUrl || null,
      body.customIspText || null,
      body.customNodes || null,
      body.backend || null,
      body.channelLimit !== undefined ? body.channelLimit : null,
      body.manualPorts !== undefined ? body.manualPorts : null,
    );
  } else if (key === "GET /api/network/status") {
    const netSettings = runtime.settings?.networkSettings || {};
    const plan = runtime.egressPlan || netSettings.egressPlan || [];
    const activeCount = plan.filter((p) => p.verified === true || p.state === "active").length;
    const failedCount = plan.filter((p) => p.verified === false || p.state === "failed").length;
    result = {
      ok: true,
      activation: netSettings.activation || { state: "inactive" },
      xiyou: await getXiyouRuntimeStatus(),
      mihomo: await embeddedMihomo.status(),
      egressPlan: publicEgressPlan(plan),
      summary: {
        requested: plan.length,
        active: activeCount,
        failed: failedCount,
      },
      lastActivationAttempt: runtime.lastActivationAttempt || null,
    };
  } else if (key === "GET /api/network/diagnostics") {
    const netSettings = runtime.settings?.networkSettings || {};
    const plan = runtime.egressPlan || netSettings.egressPlan || [];
    result = {
      ok: true,
      activation: netSettings.activation || { state: "inactive" },
      egressPlan: publicEgressPlan(plan),
      xiyou: await getXiyouRuntimeStatus(),
      mihomo: await embeddedMihomo.status(),
      logs: runtime.logs.filter((l) => l.scope === "network").slice(-100),
    };
  } else if (key === "POST /api/network/commit-pending") {
    result = await commitPendingXiyouScript();
  } else if (key === "POST /api/network/stage-hot-apply") {
    result = await stagePendingXiyouHotApply();
  } else if (key === "GET /api/network/activation-readiness") {
    result = await getPendingActivationReadiness();
  } else if (key === "POST /api/network/verify-activation") {
    result = await verifyPendingActivation();
  } else if (key === "POST /api/network/rollback-pending") {
    result = await rollbackPendingXiyouScript();
  } else if (key === "POST /api/network/ping") {
    const body = await readBody(request).catch(() => ({}));
    const scope = body.scope === "candidates" ? "candidates" : (body.scope === "egress" ? "egress" : "auto");
    result = await pingNodesList(body.nodes || [], { scope, persist: scope === "candidates", backend: body.backend || "" });
  } else if (key === "POST /api/network/sync") {
    const body = await readBody(request).catch(() => ({}));
    result = await syncSubscriptionNodes(body.subscriptionUrl || null, body.customIspText || null);
  }
  else if (key === "POST /api/proxy/install") result = await installProxy();
  else if (key === "POST /api/proxy/start") result = await startProxy();
  else if (key === "POST /api/proxy/stop") result = await stopProxy();
  else if (key === "POST /api/oauth/start") {
    const body = await readBody(request).catch(() => ({}));
    result = await startOAuth(body);
  } else if (key === "GET /api/oauth/status") result = await oauthStatus(url.searchParams.get("state") || "");
  else if (key === "POST /api/quota/refresh") {
    const body = await readBody(request);
    result = await refreshQuota(body.authIndex || "");
  } else if (key === "PATCH /api/accounts/status") {
    const body = await readBody(request);
    await toggleAccount(String(body.name || ""), body.disabled);
    result = { status: "ok" };
  } else if (key === "DELETE /api/accounts" || key === "POST /api/account/delete" || key === "POST /api/accounts/delete") {
    const body = await readBody(request);
    await deleteAccount(String(body.name || body.email || body.id || ""));
    result = { status: "ok" };
  } else if (key === "POST /api/accounts/proxy") {
    const body = await readBody(request);
    const accountKey = String(body.name || body.email || "").trim();
    if (!accountKey) throw new Error("缺少账号标识");
    const account = (await getAccounts(true)).find((item) => accountIdentityKeys(item).includes(accountKey.toLowerCase()))
      || { name: accountKey, email: accountKey, id: accountKey };
    if (!runtime.settings.accountProxies) runtime.settings.accountProxies = {};
    if (body.clear) {
      delete runtime.settings.accountProxies[accountKey];
      try { await setAccountProxyUrl(account, 0); } catch {}
      addLog("account", `已清除账号 ${accountKey} 的节点绑定`);
    } else {
      const port = Number(body.proxyPort) || 0;
      if (port > 0) {
        const netSettings = runtime.settings.networkSettings || {};
        const activation = netSettings.activation || {};
        if (activation.state !== "active") {
          throw new Error("通道尚未完成出口验证 (状态非 active)，拒绝绑定账号以避免串线");
        }
        const matchedEgress = (runtime.egressPlan || []).find((e) => Number(e.port) === port);
        if (!matchedEgress) {
          throw new Error(`代理端口 ${port} 不存在于已激活的独立通道列表中`);
        }
        if (!await canConnect(port)) {
          throw new Error(`代理端口 ${port} 尚未监听，拒绝绑定账号以避免出口串线`);
        }
        runtime.settings.accountProxies[accountKey] = {
          egressId: matchedEgress.egressId || matchedEgress.fingerprint || "",
          name: String(body.proxyName || matchedEgress.name || "默认"),
          port,
          boundAt: new Date().toISOString(),
        };
        await setAccountProxyUrl(account, port);
        addLog("account", `账号 ${accountKey} 绑定节点: ${body.proxyName} (出口端口 ${port})`);
      } else {
        delete runtime.settings.accountProxies[accountKey];
        await setAccountProxyUrl(account, 0);
        addLog("account", `已清除账号 ${accountKey} 的节点绑定`);
      }
    }
    await saveSettings();
    runtime.accountCache.at = 0;
    result = { ok: true, accountProxies: runtime.settings.accountProxies };
  } else if (key === "POST /api/accounts/mode") {
    const body = await readBody(request);
    runtime.settings.autoRoundRobin = Boolean(body.autoRoundRobin);
    if (body.activeAccountId !== undefined) {
      runtime.settings.activeAccountId = String(body.activeAccountId || "").trim();
    }
    await saveSettings();
    await applyAccountRouting();
    result = { ok: true, autoRoundRobin: runtime.settings.autoRoundRobin, activeAccountId: runtime.settings.activeAccountId };
  } else if (key === "POST /api/accounts/select") {
    const body = await readBody(request);
    runtime.settings.activeAccountId = String(body.accountId || "").trim();
    runtime.settings.autoRoundRobin = false;
    await saveSettings();
    await applyAccountRouting();
    result = { ok: true, autoRoundRobin: false, activeAccountId: runtime.settings.activeAccountId };
  } else if (key === "PUT /api/settings") {
    const body = await readBody(request);
    result = await serializeCodexConfig(async () => {
      const next = validateSettings(body);
      if (await proxyHealth() && next.proxyPort !== runtime.settings.proxyPort) throw new Error("请先停止核心，再修改代理端口");
      runtime.settings = next;
      await saveSettings();
      return { settings: publicSettings() };
    });
  } else if (key === "POST /api/codex/prepare") {
    const body = await readBody(request);
    result = await prepareCodex(body.model || "");
  } else if (key === "POST /api/codex/model" || key === "POST /api/codex/switch-model") {
    const body = await readBody(request);
    result = await switchCodexModel(body.model || "");
  } else if (key === "POST /api/codex/activate") {
    const body = await readBody(request);
    result = await activateCodex(body.model || "");
  } else if (key === "POST /api/codex/launch") {
    const body = await readBody(request);
    result = await launchCodex(body.model || "");
  } else if (key === "POST /api/codex/reapply") {
    result = await reapplyPreparedCodex();
  } else if (key === "POST /api/codex/restore") {
    const body = await readBody(request);
    result = await restoreCodexConfig({ skipIfInactive: body.skipIfInactive === true });
  } else if (key === "POST /api/benchmark") {
    const body = await readBody(request);
    result = await benchmarkModel(body.model || "");
  } else if (key === "GET /api/version/check") {
    result = await checkAppVersion();
  } else {
    const error = new Error("API 路径不存在");
    error.status = 404;
    throw error;
  }
  sendJson(response, 200, result);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function serveStatic(response, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.slice(1);
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (!filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    response.writeHead(403).end();
    return;
  }
  let content = await fs.readFile(filePath);
  if (relative === "index.html") {
    content = Buffer.from(content.toString("utf8").replace("__BRIDGE_UI_KEY__", runtime.settings.uiKey));
  }
  response.writeHead(200, {
    "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream",
    "Content-Length": content.length,
    "Cache-Control": relative === "index.html" ? "no-store" : "no-cache",
    "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(content);
}

async function handleV1Proxy(request, response, url) {
  if (!await proxyHealth()) {
    try {
      await startProxy();
    } catch (e) {
      sendJson(response, 503, { error: { message: `代理核心未就绪: ${e.message}`, type: "bridge_proxy_error" } });
      return;
    }
  }

  return forwardV1Request(request, response, url, {
    proxyPort: runtime.settings.proxyPort,
    defaultModel: runtime.settings.defaultModel,
  });
}

function proxyHeaders(original) {
  const headers = { ...original };
  const hopHeaders = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];
  for (const name of [...hopHeaders, ...String(original.connection || "").split(",")]) {
    delete headers[name.trim().toLowerCase()];
  }
  return headers;
}

export async function forwardV1Request(request, response, url, {
  proxyPort,
  defaultModel = "",
  collector = globalTelemetryCollector,
  idleTimeoutMs = 300_000,
  maxBodyBytes = 32 * 1024 * 1024,
} = {}) {
  let proxyReq;
  let proxyRes;
  let reqId;
  let cancelled = false;
  let upstreamError = null;
  const fail = (error) => {
    upstreamError ||= error;
    if (!cancelled && reqId) collector.failRequest(reqId, error);
  };
  const cancel = () => {
    if (response.writableFinished || upstreamError) return;
    cancelled = true;
    if (reqId) collector.cancelRequest(reqId);
    proxyReq?.destroy();
    proxyRes?.destroy();
  };
  response.once("close", cancel);
  request.once("aborted", cancel);

  try {
    let bodyBuffer = null;
    let requestedModel = "";
    if (!["GET", "HEAD"].includes(request.method) || request.headers["content-length"] || request.headers["transfer-encoding"]) {
      const chunks = [];
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBodyBytes) {
          response.setHeader("Connection", "close");
          sendJson(response, 413, { error: { message: "请求体超过 Bridge 大小限制", type: "bridge_proxy_error" } });
          request.resume();
          return;
        }
        chunks.push(chunk);
      }
      bodyBuffer = Buffer.concat(chunks);
      if (!request.headers["content-encoding"] || request.headers["content-encoding"] === "identity") {
        try {
          const parsed = JSON.parse(bodyBuffer.toString("utf8"));
          if (parsed && typeof parsed.model === "string") {
            if (defaultModel && COMMON_MODEL_ALIASES.some((alias) => alias.id === parsed.model)) {
              parsed.model = defaultModel;
              bodyBuffer = Buffer.from(JSON.stringify(parsed));
            }
            requestedModel = parsed.model;
          }
        } catch {} // Invalid JSON and encoded/binary bodies remain byte-for-byte intact.
      }
    }
    if (cancelled || response.destroyed) return;
    const headers = proxyHeaders(request.headers);
    headers.host = `127.0.0.1:${proxyPort}`;
    headers["accept-encoding"] = "identity";
    if (bodyBuffer !== null) headers["content-length"] = String(bodyBuffer.length);
    reqId = `req_${crypto.randomUUID()}`;
    collector.beginRequest({ requestId: reqId, model: requestedModel, source: "user" });

    proxyRes = await new Promise((resolve, reject) => {
      proxyReq = http.request(`http://127.0.0.1:${proxyPort}${url.pathname}${url.search}`, {
        method: request.method, headers,
      }, resolve);
      proxyReq.once("error", (error) => { fail(error); reject(error); });
      proxyReq.setTimeout(idleTimeoutMs, () => proxyReq.destroy(new Error("上游响应空闲超时")));
      proxyReq.end(bodyBuffer);
    });
    proxyRes.once("error", fail);
    proxyRes.once("aborted", () => fail(new Error("上游响应意外中断")));
    const responseHeaders = proxyHeaders(proxyRes.headers);
    const identityEncoding = !responseHeaders["content-encoding"] || responseHeaders["content-encoding"] === "identity";
    const isSSE = identityEncoding && /text\/event-stream/i.test(String(responseHeaders["content-type"] || ""));
    if (isSSE) delete responseHeaders["content-length"];
    response.writeHead(proxyRes.statusCode, responseHeaders);
    if (isSSE) response.flushHeaders();

    let protocolError = null;
    let responsesStream = url.pathname.startsWith("/v1/responses");
    let completed = false;
    let chatCompleted = false;
    let finalText = null;
    const observePayload = (payload, streaming = true, eventName = "") => {
      if (!payload || typeof payload !== "object") return;
      collector.setUsage(reqId, payload);
      const type = payload.type || eventName;
      const status = payload.response?.status || payload.status;
      if (String(type).startsWith("response.")) responsesStream = true;
      if (["error", "response.failed", "response.incomplete"].includes(type) || ["failed", "incomplete", "cancelled"].includes(status) || payload.error) {
        protocolError ||= new Error(payload.error?.message || payload.response?.error?.message || `上游响应未完成 (${type || status || "error"})`);
      }
      if (type === "response.completed") completed = true;
      if (streaming) {
        if (["response.output_text.delta", "response.function_call_arguments.delta", "response.custom_tool_call_input.delta", "response.reasoning_summary_text.delta", "response.reasoning_text.delta"].includes(type)) {
          collector.addOutputText(reqId, payload.delta);
        }
        for (const choice of payload.choices || []) {
          const delta = choice.delta || {};
          collector.addOutputText(reqId, delta.content);
          collector.addOutputText(reqId, delta.reasoning_content);
          collector.addOutputText(reqId, delta.function_call?.arguments);
          for (const tool of delta.tool_calls || []) collector.addOutputText(reqId, tool.function?.arguments);
          if (choice.finish_reason) chatCompleted = true;
        }
      } else {
        const texts = [];
        for (const choice of payload.choices || []) {
          if (typeof choice.message?.content === "string") texts.push(choice.message.content);
        }
        for (const item of payload.output || []) {
          for (const part of item.content || []) if (part.type === "output_text" && typeof part.text === "string") texts.push(part.text);
        }
        finalText = texts.join("");
      }
    };
    const transformEvent = (event) => {
      const lines = event.split("\n");
      const isData = (line) => line === "data" || line.startsWith("data:");
      const data = lines.filter(isData).map((line) => line === "data" ? "" : line.slice(5).replace(/^ /, "")).join("\n");
      if (data.trim() === "[DONE]") { chatCompleted = true; return event; }
      let payload;
      try { payload = JSON.parse(data); } catch { return event; }
      const eventName = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
      observePayload(payload, true, eventName);
      let changed = false;
      const cleaned = JSON.stringify(payload, function (key, value) {
        if (key === "encrypted_content" && this?.type === "reasoning" && typeof value === "string" && value.startsWith("cpa-")) {
          changed = true;
          return null;
        }
        return value;
      });
      if (!changed) return event;
      let inserted = false;
      return lines.flatMap((line) => {
        if (!isData(line)) return [line];
        if (inserted) return [];
        inserted = true;
        return [`data: ${cleaned}`];
      }).join("\n");
    };

    await pipeline(proxyRes, async function* (source) {
      try {
        if (isSSE) {
          const decoder = new StringDecoder("utf8");
          let buffer = "";
          let pendingCR = "";
          const append = (text, final = false) => {
            text = pendingCR + text;
            pendingCR = !final && text.endsWith("\r") ? "\r" : "";
            if (pendingCR) text = text.slice(0, -1);
            buffer += text.replace(/\r\n?/g, "\n");
          };
          for await (const chunk of source) {
            append(decoder.write(chunk));
            let boundary;
            while ((boundary = buffer.indexOf("\n\n")) !== -1) {
              if (boundary > maxBodyBytes) throw new Error("上游 SSE 事件超过 Bridge 大小限制");
              yield `${transformEvent(buffer.slice(0, boundary))}\n\n`;
              buffer = buffer.slice(boundary + 2);
            }
            if (buffer.length > maxBodyBytes) throw new Error("上游 SSE 事件超过 Bridge 大小限制");
          }
          append(decoder.end(), true);
          if (buffer) yield transformEvent(buffer);
          if (!protocolError && !(responsesStream ? completed : chatCompleted)) {
            protocolError = new Error("上游 SSE 未发送完成事件");
          }
        } else {
          // ponytail: large media bodies are forwarded without retaining them for optional telemetry.
          let chunks = [];
          let size = 0;
          for await (const chunk of source) {
            size += chunk.length;
            if (size <= 1024 * 1024) chunks.push(chunk);
            else chunks = [];
            yield chunk;
          }
          if (identityEncoding && size <= 1024 * 1024) {
            try { observePayload(JSON.parse(Buffer.concat(chunks).toString("utf8")), false); } catch {}
          }
        }
      } catch (error) {
        fail(error);
        throw error;
      }
    }, response);
    if (proxyRes.statusCode < 200 || proxyRes.statusCode >= 300) protocolError ||= new Error(`HTTP ${proxyRes.statusCode}`);
    if (protocolError) collector.failRequest(reqId, protocolError);
    else collector.completeRequest(reqId, { finalText });
  } catch (error) {
    fail(error);
    proxyReq?.destroy();
    proxyRes?.destroy();
    if (!cancelled && !response.destroyed) {
      if (!response.headersSent) sendJson(response, 502, { error: { message: error.message, type: "bridge_proxy_error" } });
      else response.destroy(error);
    }
  } finally {
    response.off("close", cancel);
    request.off("aborted", cancel);
  }
}

async function requestHandler(request, response) {
  try {
    const host = String(request.headers.host || "").split(":")[0];
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) {
      response.writeHead(403).end();
      return;
    }
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (url.pathname.startsWith("/api/")) await handleApi(request, response, url);
    else if (url.pathname.startsWith("/v1/")) await handleV1Proxy(request, response, url);
    else await serveStatic(response, url.pathname);
  } catch (error) {
    if (String(error.code) === "ENOENT") {
      response.writeHead(404).end("Not found");
      return;
    }
    if (!error.status || error.status >= 500) addError("api", error);
    sendJson(response, error.status || 500, { error: redact(error.message || "未知错误") });
  }
}

function openDashboard() {
  const url = `http://${UI_HOST}:${UI_PORT}/`;
  if (process.platform === "win32") {
    const child = spawn("cmd.exe", ["/d", "/s", "/c", "start", "", url], { windowsHide: true, detached: true, stdio: "ignore" });
    child.unref();
  }
}

async function scheduledQuotaRefresh() {
  if (runtime.quotaRefreshing || !await proxyHealth()) return;
  const interval = runtime.settings.quotaIntervalMinutes * 60_000;
  if (Date.now() - runtime.lastQuotaSweep < interval) return;
  try {
    await refreshQuota();
  } catch (error) {
    addError("quota", error);
  }
}

let antigravityWatcherRunning = false;
function startAntigravityWatcher() {
  if (antigravityWatcherRunning) return;
  antigravityWatcherRunning = true;

  const brainDir = path.join(os.homedir(), ".gemini", "antigravity", "brain");
  let lastFileSize = 0;
  let activeLogPath = "";
  let lastObservedTime = Date.now();

  const poll = async () => {
    try {
      if (!fsSync.existsSync(brainDir)) return;
      const subdirs = await fs.readdir(brainDir).catch(() => []);
      let latestFile = "";
      let latestMtime = 0;

      for (const sub of subdirs) {
        const lp = path.join(brainDir, sub, ".system_generated", "logs", "transcript.jsonl");
        try {
          const st = fsSync.statSync(lp);
          if (st.mtimeMs > latestMtime) {
            latestMtime = st.mtimeMs;
            latestFile = lp;
          }
        } catch {}
      }

      if (!latestFile) return;
      if (latestFile !== activeLogPath) {
        activeLogPath = latestFile;
        lastFileSize = fsSync.statSync(latestFile).size;
        lastObservedTime = Date.now();
        return;
      }

      const curStat = fsSync.statSync(latestFile);
      if (curStat.size > lastFileSize) {
        const readLen = curStat.size - lastFileSize;
        const buf = Buffer.alloc(readLen);
        const fd = fsSync.openSync(latestFile, "r");
        fsSync.readSync(fd, buf, 0, readLen, lastFileSize);
        fsSync.closeSync(fd);
        lastFileSize = curStat.size;

        const newChunk = buf.toString("utf8");
        const lines = newChunk.split("\n").filter(Boolean);
        let chars = 0;
        for (const line of lines) {
          try {
            const step = JSON.parse(line);
            if (step.content && typeof step.content === "string") chars += step.content.length;
            if (step.thinking && typeof step.thinking === "string") chars += step.thinking.length;
          } catch {}
        }

        if (chars > 10) {
          const now = Date.now();
          const elapsedSec = Math.max((now - lastObservedTime) / 1000, 0.5);
          const estimatedTokens = estimateOutputTokensFromText(newChunk);
          const rawTps = Math.round((estimatedTokens / elapsedSec) * 10) / 10;

          // 仅作为次级观测记录，绝不修改 canonical telemetry
          runtime.antigravityObservation = {
            lastObservedAt: new Date().toISOString(),
            estimatedChars: chars,
            estimatedTokens,
            rawTps,
          };
          lastObservedTime = now;
        }
      }
    } catch {}
  };

  const timer = setInterval(poll, 1200);
  timer.unref();
}

export async function startServer() {
  await initialize();
  startAntigravityWatcher();
  const server = http.createServer((request, response) => requestHandler(request, response));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(UI_PORT, UI_HOST, resolve);
  });
  setTimeout(async () => {
    try {
      const netSettings = runtime.settings.networkSettings || {};
      if (netSettings.mode === "isolated" && netSettings.backend === "embedded-mihomo" && netSettings.activation?.state === "active") {
        const ports = (netSettings.egressPlan || []).map((item) => Number(item.port)).filter(Boolean);
        const resumed = await embeddedMihomo.resume(ports);
        if (!resumed.ok) throw new Error("已保存的内置 Mihomo 缺少内核或有效配置，请重新应用独立通道");
        addLog("network", `内置 Mihomo 已恢复 ${ports.length} 个独立通道`);
      } else if (await embeddedMihomo.controllerReady()) {
        await embeddedMihomo.stop();
        addLog("network", "已回收未完成激活遗留的内置 Mihomo 进程", "warn");
      }
      await resumeActiveTakeover();
      const binary = detectProxyBinary();
      if (process.env.BRIDGE_NO_CORE_AUTOSTART !== "1" && binary && !await proxyHealth()) {
        await startProxy();
      }
    } catch (error) {
      addError("recovery", error);
    }
  }, 50);
  const quotaTimer = setInterval(scheduledQuotaRefresh, 60_000);
  quotaTimer.unref();

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    runtime.shuttingDown = true;
    clearInterval(quotaTimer);
    if (runtime.settings.codexActiveBackup) {
      try {
        await restoreCodexConfig();
      } catch (error) {
        addError("recovery", error);
      }
    }
    if (runtime.proxyProcess?.exitCode === null) {
      try {
        await stopProxy();
      } catch (error) {
        addError("core", error);
      }
    }
    try {
      await embeddedMihomo.stop();
    } catch (error) {
      addError("network", error);
    }
    server.close(() => {
      if (isMain) process.exit(0);
    });
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startServer().catch((error) => {
    console.error(redact(error?.stack || error));
    process.exitCode = 1;
  });
}
