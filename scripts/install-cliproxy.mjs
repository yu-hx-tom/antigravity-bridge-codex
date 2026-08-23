import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN_DIR = path.join(ROOT, "bin");
const lock = JSON.parse(await fs.readFile(path.join(ROOT, "cliproxy.lock.json"), "utf8"));
const architecture = process.arch === "arm64" ? "arm64" : "amd64";
const assetLock = lock.assets?.[architecture];
if (!lock.repository || !lock.version || !lock.tag || !assetLock?.archiveSha256 || !assetLock?.binarySha256) {
  throw new Error(`cliproxy.lock.json 没有锁定 Windows ${architecture} 版本`);
}

const asset = `CLIProxyAPI_${lock.version}_windows_${architecture}.zip`;
const url = `https://github.com/${lock.repository}/releases/download/${lock.tag}/${asset}`;
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "abc-cliproxy-"));

async function findBinary(directory) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await findBinary(fullPath);
      if (nested) return nested;
    } else if (entry.name.toLowerCase() === "cli-proxy-api.exe") {
      return fullPath;
    }
  }
  return "";
}

try {
  console.log(`Downloading CLIProxyAPI ${lock.version} from the pinned official release...`);
  const response = await fetch(url, {
    headers: { "User-Agent": "AntigravityCodexBridge-Build" },
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) throw new Error(`CLIProxyAPI 下载失败：HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const archiveSha256 = crypto.createHash("sha256").update(archive).digest("hex");
  if (archiveSha256 !== assetLock.archiveSha256.toLowerCase()) throw new Error("CLIProxyAPI 安装包 SHA-256 与版本锁不一致");
  const archivePath = path.join(tempRoot, asset);
  const extractPath = path.join(tempRoot, "extracted");
  await fs.mkdir(extractPath, { recursive: true });
  await fs.writeFile(archivePath, archive);
  await execFileAsync("tar.exe", ["-xf", archivePath, "-C", extractPath], { windowsHide: true, timeout: 60_000 });

  const sourceBinary = await findBinary(extractPath);
  if (!sourceBinary) throw new Error("CLIProxyAPI 安装包中没有 cli-proxy-api.exe");
  const binary = await fs.readFile(sourceBinary);
  const binarySha256 = crypto.createHash("sha256").update(binary).digest("hex");
  if (binarySha256 !== assetLock.binarySha256.toLowerCase()) throw new Error("CLIProxyAPI 可执行文件 SHA-256 与版本锁不一致");

  const candidate = path.join(tempRoot, "cli-proxy-api.exe");
  await fs.writeFile(candidate, binary);
  let versionText = "";
  try {
    const result = await execFileAsync(candidate, ["-h"], { windowsHide: true, timeout: 15_000 });
    versionText = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
  } catch (error) {
    versionText = `${error.stdout || ""}\n${error.stderr || ""}`.trim();
  }
  if (!versionText.includes(lock.version)) throw new Error(`CLIProxyAPI 版本输出不匹配：${versionText || "无版本输出"}`);

  await fs.mkdir(BIN_DIR, { recursive: true });
  await fs.writeFile(path.join(BIN_DIR, "cli-proxy-api.exe"), binary);
  await fs.writeFile(path.join(BIN_DIR, "cli-proxy.source.json"), JSON.stringify({
    repository: lock.repository,
    version: lock.version,
    tag: lock.tag,
    commit: lock.commit || "",
    asset,
    archiveSha256,
    binarySha256,
    versionText: versionText.split(/\r?\n/)[0],
  }, null, 2), "utf8");
  console.log(`CLIProxyAPI ${lock.version} installed and verified: ${path.join(BIN_DIR, "cli-proxy-api.exe")}`);
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
