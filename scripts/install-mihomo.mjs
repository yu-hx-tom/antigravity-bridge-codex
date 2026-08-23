import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { validateMihomoReleaseLock } from "../mihomo-core.mjs";

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCK_PATH = path.join(ROOT, "mihomo.lock.json");
const BIN_DIR = path.join(ROOT, "bin");

function digest(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function findBinary(directory) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await findBinary(fullPath);
      if (nested) return nested;
    } else if (/^mihomo.*\.exe$/i.test(entry.name)) {
      return fullPath;
    }
  }
  return "";
}

const lockFile = JSON.parse(await fs.readFile(LOCK_PATH, "utf8"));
const { current: lock } = validateMihomoReleaseLock(lockFile);

const downloadUrl = `https://github.com/${lock.repository}/releases/download/${lock.tag}/${lock.asset}`;
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "abc-mihomo-"));
try {
  console.log(`Downloading Mihomo ${lock.version} from the official GitHub release...`);
  const response = await fetch(downloadUrl, {
    headers: { "User-Agent": "AntigravityCodexBridge-Build" },
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) throw new Error(`Mihomo 下载失败：HTTP ${response.status}`);

  const archive = Buffer.from(await response.arrayBuffer());
  const archiveSha256 = digest(archive);
  if (archiveSha256 !== lock.archiveSha256) throw new Error("Mihomo 安装包 SHA-256 校验失败");

  const archivePath = path.join(tempRoot, lock.asset);
  const extractPath = path.join(tempRoot, "extracted");
  await fs.mkdir(extractPath, { recursive: true });
  await fs.writeFile(archivePath, archive);
  await execFileAsync("tar.exe", ["-xf", archivePath, "-C", extractPath], { windowsHide: true, timeout: 60_000 });

  const sourceBinary = await findBinary(extractPath);
  if (!sourceBinary) throw new Error("Mihomo 安装包中没有 Windows 可执行文件");
  const binary = await fs.readFile(sourceBinary);
  const binarySha256 = digest(binary);
  if (binarySha256 !== lock.binarySha256) throw new Error("Mihomo 可执行文件 SHA-256 与版本锁不一致");
  const candidatePath = path.join(tempRoot, "mihomo.exe");
  await fs.writeFile(candidatePath, binary);

  const { stdout, stderr } = await execFileAsync(candidatePath, ["-v"], { windowsHide: true, timeout: 15_000 });
  const versionText = String(stdout || stderr || "").trim();
  if (!versionText.toLowerCase().includes("mihomo") || !versionText.includes(lock.version) || !/windows\s+amd64/i.test(versionText)) {
    throw new Error(`Mihomo 版本或架构不匹配：${versionText || "无版本输出"}`);
  }

  await fs.mkdir(BIN_DIR, { recursive: true });
  await fs.writeFile(path.join(BIN_DIR, "mihomo.exe"), binary);
  await fs.writeFile(path.join(BIN_DIR, "mihomo.source.json"), JSON.stringify({
    repository: lock.repository,
    version: lock.version,
    tag: lock.tag,
    asset: lock.asset,
    archiveSha256,
    binarySha256,
    versionText,
  }, null, 2), "utf8");
  console.log(`Mihomo ${lock.version} installed and verified: ${path.join(BIN_DIR, "mihomo.exe")}`);
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
