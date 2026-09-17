/**
 * Build Script: Packages Antigravity Codex Bridge into a standalone Windows Executable distribution.
 *
 * Produces:
 * 1. dist/AntigravityCodexBridge/AntigravityCodexBridge.exe (Native Windows System Tray Executable)
 * 2. dist/AntigravityCodexBridge/ (complete standalone portable folder)
 * 3. dist/启动.bat
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateMihomoReleaseLock } from "../mihomo-core.mjs";

// Validate before touching an existing output directory: this exact runtime is bundled below.
if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("Node.js 24 or newer is required to build the release");
const { DatabaseSync } = await import("node:sqlite");
const runtimeProbe = new DatabaseSync(":memory:");
try {
  if (runtimeProbe.prepare("SELECT 1 AS ok").get().ok !== 1) throw new Error("The bundled runtime must support SQLite");
} finally {
  runtimeProbe.close();
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isStaging = process.argv.includes("--staging");
const outputArg = process.argv.find((arg) => arg.startsWith("--output="));
const outputName = outputArg ? outputArg.slice("--output=".length).trim() : (isStaging ? "dist-staging" : "dist");
if (!/^dist(?:-[a-z0-9_-]+)?$/i.test(outputName)) throw new Error("--output 只能指定项目内的 dist 或 dist-* 目录");
const DIST = path.join(ROOT, outputName);
const APP_DIR = path.join(DIST, "AntigravityCodexBridge");

console.log(`=== Building Antigravity Codex Bridge Standalone Package (${isStaging ? "STAGING MODE" : "RELEASE MODE"}) ===`);

// 1. Clean and prepare output directories
try {
  await fs.rm(DIST, { recursive: true, force: true });
} catch (error) {
  throw new Error(`输出目录正在使用，请先退出旧版 Bridge，或使用 --staging 构建：${error.message}`);
}
await fs.mkdir(APP_DIR, { recursive: true });
await fs.mkdir(path.join(APP_DIR, "public"), { recursive: true });

// 2. Copy static web assets
console.log("Copying public web interface...");
const publicFiles = ["index.html", "app.js", "styles.css"];
for (const file of publicFiles) {
  await fs.copyFile(path.join(ROOT, "public", file), path.join(APP_DIR, "public", file));
}

// 3. Copy essential project files
console.log("Copying core server files...");
const appFiles = [
  "server.mjs",
  "core.mjs",
  "protocol.mjs",
  "transaction.mjs",
  "history.mjs",
  "subscription.mjs",
  "telemetry.mjs",
  "xiyou-runtime.mjs",
  "mihomo-core.mjs",
  "security.mjs",
  "package.json",
  "cliproxy.lock.json",
  "mihomo.lock.json",
  "launch-codex-api-service.ps1",
];

for (const file of appFiles) {
  const src = path.join(ROOT, file);
  if (fsSync.existsSync(src)) {
    await fs.copyFile(src, path.join(APP_DIR, file));
  }
}

// Copy node_modules (yaml)
const nodeModulesSrc = path.join(ROOT, "node_modules");
const nodeModulesDest = path.join(APP_DIR, "node_modules");
if (fsSync.existsSync(nodeModulesSrc)) {
  await fs.cp(nodeModulesSrc, nodeModulesDest, { recursive: true });
}

const bundledMihomo = path.join(ROOT, "bin", "mihomo.exe");
if (fsSync.existsSync(bundledMihomo)) {
  const lockFile = JSON.parse(await fs.readFile(path.join(ROOT, "mihomo.lock.json"), "utf8"));
  const { current: mihomoLock } = validateMihomoReleaseLock(lockFile);
  const provenancePath = path.join(ROOT, "bin", "mihomo.source.json");
  if (!fsSync.existsSync(provenancePath)) throw new Error("bin/mihomo.source.json is missing; run npm run install:mihomo first");
  const provenance = JSON.parse(await fs.readFile(provenancePath, "utf8"));
  const binary = await fs.readFile(bundledMihomo);
  const actualBinarySha256 = crypto.createHash("sha256").update(binary).digest("hex");
  if (provenance.version !== mihomoLock.version
      || provenance.archiveSha256 !== mihomoLock.archiveSha256
      || provenance.binarySha256 !== mihomoLock.binarySha256
      || actualBinarySha256 !== mihomoLock.binarySha256) {
    throw new Error("Bundled Mihomo provenance does not match mihomo.lock.json");
  }
  await fs.mkdir(path.join(APP_DIR, "bin"), { recursive: true });
  await fs.copyFile(bundledMihomo, path.join(APP_DIR, "bin", "mihomo.exe"));
  await fs.copyFile(provenancePath, path.join(APP_DIR, "bin", "mihomo.source.json"));
  const mihomoLicense = path.join(ROOT, "THIRD_PARTY_NOTICES.md");
  if (fsSync.existsSync(mihomoLicense)) await fs.copyFile(mihomoLicense, path.join(APP_DIR, "THIRD_PARTY_NOTICES.md"));
} else {
  if (!isStaging) throw new Error("bin/mihomo.exe is missing; run npm run install:mihomo before a release build");
  console.warn("Warning: bin/mihomo.exe is missing; this staging build keeps Xiyou compatibility mode only.");
}

const bundledCliProxy = path.join(ROOT, "bin", "cli-proxy-api.exe");
if (fsSync.existsSync(bundledCliProxy)) {
  const lock = JSON.parse(await fs.readFile(path.join(ROOT, "cliproxy.lock.json"), "utf8"));
  const architecture = process.arch === "arm64" ? "arm64" : "amd64";
  const expectedSha256 = lock.assets?.[architecture]?.binarySha256?.toLowerCase();
  const provenancePath = path.join(ROOT, "bin", "cli-proxy.source.json");
  if (!expectedSha256 || !fsSync.existsSync(provenancePath)) throw new Error("CLIProxyAPI 版本锁或来源记录缺失，请运行 npm run install:cliproxy");
  const provenance = JSON.parse(await fs.readFile(provenancePath, "utf8"));
  const actualSha256 = crypto.createHash("sha256").update(await fs.readFile(bundledCliProxy)).digest("hex");
  if (actualSha256 !== expectedSha256
      || provenance.binarySha256 !== expectedSha256
      || provenance.archiveSha256 !== lock.assets?.[architecture]?.archiveSha256
      || provenance.version !== lock.version) {
    throw new Error("Bundled CLIProxyAPI provenance does not match cliproxy.lock.json");
  }
  await fs.mkdir(path.join(APP_DIR, "bin"), { recursive: true });
  await fs.copyFile(bundledCliProxy, path.join(APP_DIR, "bin", "cli-proxy-api.exe"));
  await fs.copyFile(provenancePath, path.join(APP_DIR, "bin", "cli-proxy.source.json"));
  const cliProxyLicense = path.join(ROOT, "licenses", "CLIProxyAPI-LICENSE.txt");
  if (fsSync.existsSync(cliProxyLicense)) {
    await fs.mkdir(path.join(APP_DIR, "licenses"), { recursive: true });
    await fs.copyFile(cliProxyLicense, path.join(APP_DIR, "licenses", "CLIProxyAPI-LICENSE.txt"));
  }
} else {
  if (!isStaging) throw new Error("bin/cli-proxy-api.exe is missing; run npm run install:cliproxy before a release build");
  console.warn("Warning: bin/cli-proxy-api.exe is missing; CLIProxyAPI cannot start in this staging build.");
}

// Bundle the build runtime so the target computer does not need Node.js installed.
await fs.copyFile(process.execPath, path.join(APP_DIR, "node.exe"));

// 4. Compile Native Desktop GUI Cockpit .EXE (WPF Native Window)
console.log("Compiling Native Windows Desktop Cockpit Application...");
const cscPath = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
const wpfLib = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF";
const desktopCsPath = path.join(ROOT, "src", "DesktopApp.cs");
const targetExePath = path.join(APP_DIR, "AntigravityCodexBridge.exe");

const manifestPath = path.join(ROOT, "src", "app.manifest");
const icoPath = path.join(ROOT, "src", "app.ico");

if (fsSync.existsSync(cscPath) && fsSync.existsSync(desktopCsPath)) {
  try {
    const manifestFlag = fsSync.existsSync(manifestPath) ? `/win32manifest:"${manifestPath}"` : "";
    const iconFlag = fsSync.existsSync(icoPath) ? `/win32icon:"${icoPath}"` : "";
    const tmpExePath = path.join(APP_DIR, "AntigravityCodexBridge.build.exe");
    const compileCmd = `"${cscPath}" /target:winexe /optimize+ /platform:anycpu ${manifestFlag} ${iconFlag} /out:"${tmpExePath}" /lib:"${wpfLib}" /r:PresentationFramework.dll,PresentationCore.dll,WindowsBase.dll,System.dll,System.Drawing.dll,System.Windows.Forms.dll,System.Xaml.dll,System.Web.Extensions.dll "${desktopCsPath}"`;
    execSync(compileCmd, { stdio: "inherit" });
    console.log("✓ Native Desktop GUI Client compiled successfully!");

    if (fsSync.existsSync(targetExePath)) {
      try {
        fsSync.unlinkSync(targetExePath);
      } catch {
        const oldPath = path.join(APP_DIR, `AntigravityCodexBridge.${Date.now()}.old`);
        try { fsSync.renameSync(targetExePath, oldPath); } catch {}
      }
    }
    try {
      fsSync.renameSync(tmpExePath, targetExePath);
    } catch {
      fsSync.copyFileSync(tmpExePath, targetExePath);
    }
  } catch (err) {
    throw new Error(`Could not compile Desktop .EXE: ${err.message}`);
  }
} else {
  throw new Error(`Missing C# compiler or desktop source: ${cscPath}`);
}

if (!fsSync.existsSync(targetExePath)) throw new Error("Desktop compiler completed without producing the EXE");

// 5. Create Batch Fallback Launchers
console.log("Creating standalone Windows Launchers...");

const launcherBat = `@echo off
chcp 65001 >nul 2>&1
title Antigravity Codex Bridge
cd /d "%~dp0"
if exist "AntigravityCodexBridge.exe" (
  start "" "AntigravityCodexBridge.exe"
  exit
)
start "" "http://127.0.0.1:8787/"
if exist "node.exe" (
  "node.exe" server.mjs
) else (
  node server.mjs
)
`;

await fs.writeFile(path.join(APP_DIR, "启动.bat"), launcherBat, "utf8");
await fs.writeFile(path.join(DIST, "启动.bat"), `@echo off\r\nstart "" "%~dp0AntigravityCodexBridge\\AntigravityCodexBridge.exe"\r\n`, "utf8");

// 6. Create README for the portable package
const readmeTxt = `Antigravity Codex Bridge 便携运行包
========================================

使用说明：
0. 西游云可以继续作为日常代理；内置 Mihomo 仅为 Bridge 提供独立端口，不修改系统网络。
1. 双击运行 "AntigravityCodexBridge.exe"（或 "启动.bat"）。
2. 工具将在系统右下角任务栏托盘静默运行，并自动启动本地服务（127.0.0.1:8787）。
3. 右键点击托盘图标：
   - 🌟 打开控制面板 (Dashboard)：管理账号、查看圆形额度
   - 🚀 一键启动 Codex：一键安全切换并打开 Codex
   - 🔄 快速切换模型：Gemini 3.7 Flash / Claude Sonnet 4.6
   - 🛡️ 恢复官方配置：一键恢复官方 OpenAI 默认配置
   - 🚪 退出程序
4. 关闭 Codex 窗口时，系统会自动将配置还原为官方，无需手动操作。
5. 多端口配置可选择“内置 Mihomo”，勾选最多 5 个节点后点击“一键应用独立通道”。
   内置端口固定为 17892～17896，不会占用西游云的 7892～7896。

本地管理界面与兼容接口仅监听 127.0.0.1；登录、订阅和模型请求会连接对应远程服务。
升级请完整退出旧版 Bridge 后再启动新目录，不能只替换 EXE。历史文件不自动迁移或清理；恢复失败时保留备份并明确报错。
`;

await fs.writeFile(path.join(APP_DIR, "使用说明.txt"), readmeTxt, "utf8");

console.log("\n✓ Build complete!");
console.log(` Output location: ${APP_DIR}`);
console.log(` Native EXE: ${targetExePath}`);
