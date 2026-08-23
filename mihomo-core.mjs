import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import YAML from "yaml";
import { redactSensitive } from "./security.mjs";

const execFileAsync = promisify(execFile);
const MIN_LISTENER_PORT = 1024;
const MAX_LISTENER_PORT = 65535;
const MAX_MANAGED_LISTENERS = 50;
const GLOBAL_INBOUND_KEYS = ["port", "socks-port", "redir-port", "tproxy-port", "mixed-port"];

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function validateReleaseEntry(entry, label) {
  if (!entry || typeof entry !== "object") throw new Error(`${label} Mihomo 版本锁缺失`);
  if (entry.repository !== "MetaCubeX/mihomo" || !/^\d+\.\d+\.\d+$/.test(entry.version || "")
      || entry.tag !== `v${entry.version}` || entry.asset !== `mihomo-windows-amd64-v${entry.version}.zip`
      || !/^[a-f0-9]{64}$/.test(entry.archiveSha256 || "") || !/^[a-f0-9]{64}$/.test(entry.binarySha256 || "")) {
    throw new Error(`${label} Mihomo 版本锁不完整或不是官方 Windows x64 资源`);
  }
  return entry;
}

export function validateMihomoReleaseLock(lock) {
  const current = validateReleaseEntry(lock, "current");
  const compatibility = lock?.compatibility;
  if (!compatibility || !("previous" in compatibility) || !("candidate" in compatibility)) {
    throw new Error("Mihomo 兼容清单必须明确包含 previous 和 candidate 两条验证线");
  }
  const previous = compatibility.previous === null ? null : validateReleaseEntry(compatibility.previous, "previous");
  const candidate = compatibility.candidate === null ? null : validateReleaseEntry(compatibility.candidate, "candidate");
  const versions = [current, previous, candidate].filter(Boolean).map((entry) => entry.version);
  if (new Set(versions).size !== versions.length) throw new Error("Mihomo current、previous、candidate 版本不能重复");
  if (candidate && !previous) throw new Error("准备升级 candidate 前必须保留 previous 稳定版本");
  return { current, previous, candidate };
}

function parseSource(sourceText) {
  let source;
  try {
    source = YAML.parse(String(sourceText || ""));
  } catch (error) {
    throw new Error(`订阅不是有效的 Clash YAML：${error.message}`);
  }
  if (!source || !Array.isArray(source.proxies) || source.proxies.length === 0) {
    throw new Error("当前订阅没有直接返回 Clash YAML 的 proxies 列表，暂时不能交给内置 Mihomo");
  }
  return source;
}

export function isUsableMihomoSource(sourceText) {
  try {
    parseSource(sourceText);
    return true;
  } catch {
    return false;
  }
}

function sourceProxies(sourceText) {
  const source = parseSource(sourceText);
  const proxies = [];
  const names = new Set();
  for (const sourceProxy of source.proxies) {
    const name = String(sourceProxy?.name || "").trim();
    if (!name || names.has(name)) continue;
    proxies.push({ ...sourceProxy, name });
    names.add(name);
  }
  if (proxies.length === 0) throw new Error("当前订阅没有具备有效名称的 Mihomo 节点");
  return { proxies, names };
}

function appendCustomProxy(proxies, names, sourceProxy) {
  const customProxy = Object.fromEntries(
    Object.entries(sourceProxy || {}).filter(([, value]) => value !== undefined && value !== ""),
  );
  const name = String(customProxy.name || "").trim();
  if (!name) throw new Error("自定义节点缺少名称");
  customProxy.name = name;
  if (customProxy["dialer-proxy"] && !names.has(customProxy["dialer-proxy"])) {
    throw new Error(`住宅节点的跳板 “${customProxy["dialer-proxy"]}” 不在订阅中`);
  }
  const existingIndex = proxies.findIndex((proxy) => proxy?.name === name);
  if (existingIndex >= 0) proxies.splice(existingIndex, 1);
  proxies.push(customProxy);
  names.add(name);
}

function serializeConfig({ proxies, listeners, controllerPort, secret }) {
  const config = {
    "allow-lan": false,
    "bind-address": "127.0.0.1",
    mode: "rule",
    "log-level": "warning",
    ipv6: false,
    "unified-delay": true,
    "tcp-concurrent": true,
    "external-controller": `127.0.0.1:${controllerPort}`,
    secret: String(secret),
    tun: { enable: false },
    dns: { enable: false },
    proxies,
    listeners,
    rules: ["MATCH,DIRECT"],
  };
  const text = YAML.stringify(config, { lineWidth: 0 });
  return { text, hash: sha256(text), expectedPorts: listeners.map((listener) => listener.port) };
}

export function compileMihomoProbeConfig({ sourceText, customProxies = [], controllerPort = 19090, secret = "" } = {}) {
  const { proxies, names } = sourceProxies(sourceText);
  for (const customProxy of customProxies) appendCustomProxy(proxies, names, customProxy);
  return serializeConfig({ proxies, listeners: [], controllerPort, secret });
}

export function compileMihomoConfig({ sourceText, egressPlan = [], customProxies = [], controllerPort = 19090, secret = "" } = {}) {
  const { proxies, names } = sourceProxies(sourceText);
  if (!Array.isArray(egressPlan) || egressPlan.length === 0) throw new Error("没有需要创建的独立通道");
  if (egressPlan.length > MAX_MANAGED_LISTENERS) throw new Error(`内置 Mihomo 最多管理 ${MAX_MANAGED_LISTENERS} 个独立通道`);
  const listeners = [];
  const usedPorts = new Set();

  for (const customProxy of customProxies) appendCustomProxy(proxies, names, customProxy);

  for (const item of egressPlan) {
    const port = Number(item?.port);
    const proxyName = String(item?.proxyName || item?.name || "").trim();
    if (!Number.isInteger(port) || port < MIN_LISTENER_PORT || port > MAX_LISTENER_PORT || port === controllerPort) {
      throw new Error(`内置 Mihomo 监听端口必须位于 ${MIN_LISTENER_PORT}～${MAX_LISTENER_PORT}，且不能使用控制端口 ${controllerPort}`);
    }
    if (usedPorts.has(port)) throw new Error(`内置 Mihomo 端口 ${port} 被重复分配`);
    usedPorts.add(port);
    if (!proxyName) throw new Error(`端口 ${port} 缺少节点名称`);

    if (item.sourceProxy) {
      appendCustomProxy(proxies, names, item.sourceProxy);
    } else if (!names.has(proxyName)) {
      throw new Error(`所选节点 “${proxyName}” 不在当前完整订阅中，请重新解析订阅`);
    }

    listeners.push({
      name: `abc-egress-${port}`,
      type: "mixed",
      listen: "127.0.0.1",
      port,
      udp: false,
      proxy: proxyName,
    });
  }

  return serializeConfig({ proxies, listeners, controllerPort, secret });
}

export function validateMihomoConfig(configText, { egressPlan = null, controllerPort = 19090, expectedPorts = null } = {}) {
  let config;
  try {
    config = YAML.parse(String(configText || "")) || {};
  } catch (error) {
    throw new Error(`Mihomo 配置语法无效：${error.message}`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Mihomo 配置根节点必须是对象");
  const listeners = Array.isArray(config.listeners) ? config.listeners : [];
  if (config["allow-lan"] !== false || config["bind-address"] !== "127.0.0.1"
      || config?.tun?.enable !== false || config?.dns?.enable !== false) {
    throw new Error("内置 Mihomo 隔离设置不正确");
  }
  const exposedInbound = GLOBAL_INBOUND_KEYS.find((key) => Number(config[key]) > 0);
  if (exposedInbound) throw new Error(`内置 Mihomo 禁止启用全局入站端口 ${exposedInbound}`);
  if (String(config["external-controller"] || "") !== `127.0.0.1:${controllerPort}`) {
    throw new Error("Mihomo Controller 必须只监听 127.0.0.1");
  }
  if (String(config.secret || "").trim().length < 24) throw new Error("Mihomo Controller 密钥缺失或强度不足");

  const proxies = Array.isArray(config.proxies) ? config.proxies : [];
  const proxyNames = new Set();
  for (const proxy of proxies) {
    const name = String(proxy?.name || "").trim();
    if (!name) throw new Error("Mihomo 节点缺少名称");
    if (proxyNames.has(name)) throw new Error(`Mihomo 节点名称重复：“${name}”`);
    proxyNames.add(name);
  }
  for (const proxy of proxies) {
    const relay = String(proxy?.["dialer-proxy"] || "").trim();
    if (relay && !proxyNames.has(relay)) throw new Error(`住宅节点的跳板 “${relay}” 不在当前配置中`);
    if (relay && relay === String(proxy?.name || "").trim()) throw new Error(`住宅节点 “${relay}” 不能把自己作为跳板`);
  }

  const listenerPorts = new Set();
  for (const listener of listeners) {
    const port = Number(listener?.port);
    const proxyName = String(listener?.proxy || "").trim();
    if (!String(listener?.name || "").startsWith("abc-egress-") || listener?.type !== "mixed" || listener?.listen !== "127.0.0.1") {
      throw new Error("内置 Mihomo 只允许 abc-egress Listener 监听 127.0.0.1");
    }
    if (!Number.isInteger(port) || port < MIN_LISTENER_PORT || port > MAX_LISTENER_PORT || port === controllerPort) {
      throw new Error(`内置 Mihomo Listener 端口 ${port || "未知"} 无效`);
    }
    if (listenerPorts.has(port)) throw new Error(`内置 Mihomo 端口 ${port} 被重复监听`);
    listenerPorts.add(port);
    if (!proxyNames.has(proxyName)) throw new Error(`端口 ${port} 绑定的节点 “${proxyName}” 不存在`);
  }

  if (Array.isArray(expectedPorts)) {
    const normalized = normalizeExpectedPorts(expectedPorts, controllerPort, true);
    if (normalized.length !== listenerPorts.size || normalized.some((port) => !listenerPorts.has(port))) {
      throw new Error("内置 Mihomo Listener 端口与预期计划不一致");
    }
  }
  if (Array.isArray(egressPlan)) {
    if (listeners.length !== egressPlan.length) throw new Error("内置 Mihomo Listener 数量与通道计划不一致");
    for (const item of egressPlan) {
      const port = Number(item?.port);
      const proxyName = String(item?.proxyName || item?.name || "").trim();
      const listener = listeners.find((entry) => Number(entry?.port) === port);
      if (!listener || listener.proxy !== proxyName) throw new Error(`端口 ${port} 未精确绑定到节点 “${proxyName}”`);
    }
  }
  return { config, ports: [...listenerPorts], proxyNames: [...proxyNames] };
}

export function verifyMihomoBindings(configText, egressPlan = []) {
  validateMihomoConfig(configText, { egressPlan });
  return true;
}

function canConnect(port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

function normalizeExpectedPorts(ports, controllerPort = 19090, allowEmpty = false) {
  const result = [...new Set((ports || []).map(Number))];
  if ((!allowEmpty && result.length === 0) || result.length > MAX_MANAGED_LISTENERS
      || result.some((port) => !Number.isInteger(port) || port < MIN_LISTENER_PORT || port > MAX_LISTENER_PORT || port === controllerPort)) {
    throw new Error(`内置 Mihomo 监听端口必须位于 ${MIN_LISTENER_PORT}～${MAX_LISTENER_PORT}，不能使用控制端口 ${controllerPort}，且最多 ${MAX_MANAGED_LISTENERS} 个`);
  }
  return result;
}

export class EmbeddedMihomo {
  constructor({ rootDir, dataDir, controllerPort = 19090 } = {}) {
    this.rootDir = path.resolve(rootDir || process.cwd());
    this.dataDir = path.resolve(dataDir || path.join(this.rootDir, ".data", "mihomo"));
    this.controllerPort = controllerPort;
    this.process = null;
    this.pid = 0;
    this.secret = "";
    this.logs = [];
    this.probePromise = null;
    this.bundleVerification = null;
  }

  get binaryPath() {
    const bundled = path.join(this.rootDir, "bin", "mihomo.exe");
    return fsSync.existsSync(bundled) ? bundled : "";
  }

  get activeConfigPath() {
    return path.join(this.dataDir, "active.yaml");
  }

  log(message) {
    this.logs.push({ time: new Date().toISOString(), message: redactSensitive(message) });
    this.logs = this.logs.slice(-80);
  }

  async verifyBundledBinary({ force = false } = {}) {
    const binaryPath = this.binaryPath;
    if (!binaryPath) throw new Error("发布包缺少固定的 bin/mihomo.exe，不允许使用外部 Mihomo");
    const stat = await fs.stat(binaryPath);
    const cacheKey = `${stat.size}:${stat.mtimeMs}`;
    if (!force && this.bundleVerification?.cacheKey === cacheKey) return this.bundleVerification;

    const lockPath = path.join(this.rootDir, "mihomo.lock.json");
    const provenancePath = path.join(this.rootDir, "bin", "mihomo.source.json");
    let lock;
    let provenance;
    try {
      lock = JSON.parse(await fs.readFile(lockPath, "utf8"));
      provenance = JSON.parse(await fs.readFile(provenancePath, "utf8"));
    } catch {
      throw new Error("Mihomo 版本锁或来源证明缺失，拒绝启动内核");
    }
    const { current } = validateMihomoReleaseLock(lock);
    const actualSha256 = sha256(await fs.readFile(binaryPath));
    if (actualSha256 !== current.binarySha256) throw new Error("内置 mihomo.exe SHA-256 不匹配，文件可能被替换或损坏");
    for (const key of ["repository", "version", "tag", "asset", "archiveSha256", "binarySha256"]) {
      if (provenance[key] !== current[key]) throw new Error(`Mihomo 来源证明与版本锁不一致：${key}`);
    }
    this.bundleVerification = { cacheKey, version: current.version, sha256: actualSha256, verified: true };
    return this.bundleVerification;
  }

  async ensureSecret() {
    if (this.secret) return this.secret;
    const secretPath = path.join(this.dataDir, "controller-secret.txt");
    try {
      this.secret = (await fs.readFile(secretPath, "utf8")).trim();
    } catch {}
    if (!this.secret) {
      this.secret = crypto.randomBytes(32).toString("base64url");
      await fs.mkdir(this.dataDir, { recursive: true });
      await fs.writeFile(secretPath, this.secret, { encoding: "utf8", mode: 0o600 });
    }
    return this.secret;
  }

  async requestController(apiPath, { method = "GET", body, timeoutMs = 2500 } = {}) {
    const secret = await this.ensureSecret();
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const request = http.request({
        host: "127.0.0.1",
        port: this.controllerPort,
        path: apiPath,
        method,
        timeout: timeoutMs,
        headers: {
          Authorization: `Bearer ${secret}`,
          ...(payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {}),
        },
      }, (response) => {
        let text = "";
        response.on("data", (chunk) => { text += chunk; });
        response.on("end", () => resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, text }));
      });
      request.once("timeout", () => request.destroy(new Error("Mihomo Controller 请求超时")));
      request.once("error", reject);
      if (payload) request.write(payload);
      request.end();
    });
  }

  async controllerReady() {
    if (!this.secret) {
      try {
        this.secret = (await fs.readFile(path.join(this.dataDir, "controller-secret.txt"), "utf8")).trim();
      } catch {
        return false;
      }
    }
    try {
      return (await this.requestController("/version", { timeoutMs: 800 })).ok;
    } catch {
      return false;
    }
  }

  async testConfig(configPath, { egressPlan = null, expectedPorts = null } = {}) {
    await this.verifyBundledBinary({ force: true });
    const configText = await fs.readFile(configPath, "utf8");
    validateMihomoConfig(configText, { egressPlan, expectedPorts, controllerPort: this.controllerPort });
    try {
      const { stdout, stderr } = await execFileAsync(this.binaryPath, ["-t", "-d", this.dataDir, "-f", configPath], {
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      return String(stdout || stderr || "").trim();
    } catch (error) {
      throw new Error(`Mihomo 配置预检失败：${String(error.stderr || error.stdout || error.message).trim()}`);
    }
  }

  async spawnActiveConfig() {
    await this.verifyBundledBinary({ force: true });
    const child = spawn(this.binaryPath, ["-d", this.dataDir, "-f", this.activeConfigPath], {
      cwd: this.dataDir,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.process = child;
    this.pid = child.pid || 0;
    child.stdout.on("data", (chunk) => this.log(chunk.toString("utf8").trim()));
    child.stderr.on("data", (chunk) => this.log(chunk.toString("utf8").trim()));
    child.once("exit", () => { if (this.process === child) this.process = null; });
    return child;
  }

  async configuredPorts() {
    try {
      const config = YAML.parse(await fs.readFile(this.activeConfigPath, "utf8"));
      return normalizeExpectedPorts((config?.listeners || [])
        .filter((listener) => String(listener?.name || "").startsWith("abc-egress-"))
        .map((listener) => Number(listener.port)), this.controllerPort, true);
    } catch {
      return [];
    }
  }

  async waitForPorts(expectedPorts, absentPorts = [], timeoutMs = 8000) {
    expectedPorts = normalizeExpectedPorts(expectedPorts, this.controllerPort);
    absentPorts = normalizeExpectedPorts(absentPorts, this.controllerPort, true).filter((port) => !expectedPorts.includes(port));
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const controllerOk = await this.controllerReady();
      const expectedStates = await Promise.all(expectedPorts.map((port) => canConnect(port)));
      const absentStates = await Promise.all(absentPorts.map((port) => canConnect(port)));
      if (controllerOk && expectedStates.every(Boolean) && absentStates.every((alive) => !alive)) return;
      if (this.process && this.process.exitCode !== null) throw new Error(`内置 Mihomo 已退出，代码 ${this.process.exitCode}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`内置 Mihomo 启动超时，端口 ${expectedPorts.join("、")} 未全部就绪`);
  }

  async waitForProbe(absentPorts = [], timeoutMs = 8000) {
    absentPorts = normalizeExpectedPorts(absentPorts, this.controllerPort, true);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const controllerOk = await this.controllerReady();
      const managedStates = await Promise.all(absentPorts.map((port) => canConnect(port)));
      if (controllerOk && managedStates.every((alive) => !alive)) return;
      if (this.process && this.process.exitCode !== null) throw new Error(`内置 Mihomo 已退出，代码 ${this.process.exitCode}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error("内置 Mihomo 节点测速模式启动超时");
  }

  async writeConfig(filePath, text) {
    await fs.mkdir(this.dataDir, { recursive: true });
    const tempPath = `${filePath}.${process.pid}.tmp`;
    await fs.writeFile(tempPath, text, { encoding: "utf8", mode: 0o600 });
    await fs.rename(tempPath, filePath);
  }

  async ensureProbe(sourceText, customProxies = [], activePlan = []) {
    if (this.probePromise) return this.probePromise;
    this.probePromise = this.startProbe(sourceText, customProxies, activePlan).finally(() => { this.probePromise = null; });
    return this.probePromise;
  }

  async startProbe(sourceText, customProxies = [], activePlan = []) {
    const secret = await this.ensureSecret();
    const compiled = compileMihomoProbeConfig({ sourceText, customProxies, controllerPort: this.controllerPort, secret });
    const candidatePath = path.join(this.dataDir, "probe-candidate.yaml");
    const running = await this.controllerReady();
    const configuredPorts = running ? await this.configuredPorts() : [];
    if (running) {
      const managedStates = await Promise.all(configuredPorts.map((port) => canConnect(port)));
      if (managedStates.some(Boolean)) {
        if (!Array.isArray(activePlan) || activePlan.length === 0) return { ok: true, reused: true, active: true };
        const activeCompiled = compileMihomoConfig({
          sourceText,
          egressPlan: activePlan,
          customProxies,
          controllerPort: this.controllerPort,
          secret,
        });
        try {
          const state = JSON.parse(await fs.readFile(path.join(this.dataDir, "state.json"), "utf8"));
          if (state.phase === "active" && state.configHash === activeCompiled.hash) {
            await this.waitForPorts(activeCompiled.expectedPorts);
            return { ok: true, reused: true, active: true };
          }
        } catch {}
        const applied = await this.apply({ sourceText, egressPlan: activePlan, customProxies });
        return { ...applied, active: true };
      }
      try {
        const state = JSON.parse(await fs.readFile(path.join(this.dataDir, "state.json"), "utf8"));
        if (state.phase === "probe" && state.configHash === compiled.hash) {
          await this.waitForProbe(configuredPorts);
          return { ok: true, reused: true, active: false };
        }
      } catch {}
    } else {
      if (await canConnect(this.controllerPort)) throw new Error(`安全检查失败：控制端口 ${this.controllerPort} 已被其他程序占用`);
    }

    await this.writeConfig(candidatePath, compiled.text);
    await this.testConfig(candidatePath, { egressPlan: [] });
    await this.writeConfig(this.activeConfigPath, compiled.text);
    if (running) {
      const reload = await this.requestController("/configs?force=true", {
        method: "PUT",
        body: { path: this.activeConfigPath },
        timeoutMs: 6000,
      });
      if (!reload.ok) throw new Error(`节点测速配置热重载失败 (HTTP ${reload.status})`);
    } else {
      await this.spawnActiveConfig();
    }
    await fs.writeFile(path.join(this.dataDir, "state.json"), JSON.stringify({
      pid: this.pid,
      configHash: compiled.hash,
      expectedPorts: [],
      phase: "probe",
      startedAt: new Date().toISOString(),
    }, null, 2), "utf8");
    await this.waitForProbe(configuredPorts);
    return { ok: true, reused: running, active: false };
  }

  async apply({ sourceText, egressPlan, customProxies = [] }) {
    const secret = await this.ensureSecret();
    const compiled = compileMihomoConfig({ sourceText, egressPlan, customProxies, controllerPort: this.controllerPort, secret });
    const candidatePath = path.join(this.dataDir, "candidate.yaml");
    const previousPath = path.join(this.dataDir, "previous.yaml");
    await this.writeConfig(candidatePath, compiled.text);
    await this.testConfig(candidatePath, { egressPlan });

    const running = await this.controllerReady();
    const ownedPorts = running ? await this.configuredPorts() : [];
    if (!running) {
      const occupied = [];
      for (const port of [this.controllerPort, ...compiled.expectedPorts]) {
        if (await canConnect(port)) occupied.push(port);
      }
      if (occupied.length) throw new Error(`安全检查失败：端口 ${occupied.join("、")} 已被其他程序占用`);
    } else {
      const ownedPortSet = new Set(ownedPorts);
      const occupied = [];
      for (const port of compiled.expectedPorts) {
        if (!ownedPortSet.has(port) && await canConnect(port)) occupied.push(port);
      }
      if (occupied.length) throw new Error(`安全检查失败：新端口 ${occupied.join("、")} 已被其他程序占用`);
    }

    const hadPreviousConfig = fsSync.existsSync(this.activeConfigPath);
    if (hadPreviousConfig) await fs.copyFile(this.activeConfigPath, previousPath);
    await this.writeConfig(this.activeConfigPath, compiled.text);

    try {
      if (running) {
        const reload = await this.requestController("/configs?force=true", {
          method: "PUT",
          body: { path: this.activeConfigPath },
          timeoutMs: 6000,
        });
        if (!reload.ok) throw new Error(`热重载失败 (HTTP ${reload.status})`);
      } else {
        await this.spawnActiveConfig();
        await fs.writeFile(path.join(this.dataDir, "state.json"), JSON.stringify({
          pid: this.pid,
          configHash: compiled.hash,
          expectedPorts: compiled.expectedPorts,
          phase: "starting",
          startedAt: new Date().toISOString(),
        }, null, 2), "utf8");
      }
      await this.waitForPorts(compiled.expectedPorts, ownedPorts);
      await fs.writeFile(path.join(this.dataDir, "state.json"), JSON.stringify({
        pid: this.pid,
        configHash: compiled.hash,
        expectedPorts: compiled.expectedPorts,
        phase: "active",
        appliedAt: new Date().toISOString(),
      }, null, 2), "utf8");
      return { ok: true, pid: this.pid, configHash: compiled.hash, expectedPorts: compiled.expectedPorts, reloaded: running };
    } catch (error) {
      if (hadPreviousConfig && fsSync.existsSync(previousPath)) {
        await fs.copyFile(previousPath, this.activeConfigPath);
        if (await this.controllerReady()) {
          await this.requestController("/configs?force=true", { method: "PUT", body: { path: this.activeConfigPath } }).catch(() => {});
        }
      } else {
        await this.stop();
      }
      throw error;
    }
  }

  async verifyBindings(egressPlan = []) {
    const configText = await fs.readFile(this.activeConfigPath, "utf8");
    return verifyMihomoBindings(configText, egressPlan);
  }

  async resume(expectedPorts = []) {
    if (!fsSync.existsSync(this.activeConfigPath) || !this.binaryPath) return { ok: false, reason: "missing" };
    await this.testConfig(this.activeConfigPath, { expectedPorts });
    if (await this.controllerReady()) {
      try {
        const state = JSON.parse(await fs.readFile(path.join(this.dataDir, "state.json"), "utf8"));
        this.pid = Number(state.pid) || 0;
      } catch {}
      await this.waitForPorts(expectedPorts);
      return { ok: true, reused: true, pid: this.pid || null };
    }
    for (const port of [this.controllerPort, ...normalizeExpectedPorts(expectedPorts, this.controllerPort)]) {
      if (await canConnect(port)) throw new Error(`无法恢复内置 Mihomo：端口 ${port} 已被其他程序占用`);
    }
    await this.spawnActiveConfig();
    await this.waitForPorts(expectedPorts);
    let state = {};
    try { state = JSON.parse(await fs.readFile(path.join(this.dataDir, "state.json"), "utf8")); } catch {}
    await fs.writeFile(path.join(this.dataDir, "state.json"), JSON.stringify({
      ...state,
      pid: this.pid,
      expectedPorts,
      resumedAt: new Date().toISOString(),
    }, null, 2), "utf8");
    return { ok: true, reused: false, pid: this.pid };
  }

  async rollback(expectedPorts = []) {
    const previousPath = path.join(this.dataDir, "previous.yaml");
    if (!fsSync.existsSync(previousPath) || !await this.controllerReady()) return false;
    await this.testConfig(previousPath, { expectedPorts });
    await fs.copyFile(previousPath, this.activeConfigPath);
    const reload = await this.requestController("/configs?force=true", {
      method: "PUT",
      body: { path: this.activeConfigPath },
      timeoutMs: 6000,
    });
    if (!reload.ok) throw new Error(`内置 Mihomo 回滚失败 (HTTP ${reload.status})`);
    await this.waitForPorts(expectedPorts);
    return true;
  }

  async isMihomoPid(pid) {
    if (!pid || process.platform !== "win32") return false;
    try {
      const { stdout } = await execFileAsync("tasklist.exe", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 3000,
      });
      return /^"mihomo(?:-[^"]*)?\.exe"/i.test(String(stdout).trim());
    } catch {
      return false;
    }
  }

  async stop() {
    const child = this.process;
    let pid = this.pid;
    if (!pid && await this.controllerReady()) {
      try {
        const state = JSON.parse(await fs.readFile(path.join(this.dataDir, "state.json"), "utf8"));
        pid = Number(state.pid) || 0;
      } catch {}
    }
    this.process = null;
    this.pid = 0;
    if (child && child.exitCode === null) {
      try { child.kill("SIGTERM"); } catch {}
    }
    if (pid && process.platform === "win32" && (child || await this.isMihomoPid(pid))) {
      await execFileAsync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 4000 }).catch(() => {});
    }
  }

  async status() {
    let bundle = null;
    let integrityError = "";
    try { bundle = await this.verifyBundledBinary(); } catch (error) { integrityError = error.message; }
    return {
      installed: Boolean(this.binaryPath),
      trusted: Boolean(bundle?.verified),
      version: bundle?.version || "",
      sha256: bundle?.sha256 || "",
      integrityError,
      running: await this.controllerReady(),
      pid: this.pid || null,
      controllerPort: this.controllerPort,
      logs: this.logs.slice(-20),
    };
  }
}
