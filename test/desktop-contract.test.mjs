import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import vm from "node:vm";

const root = path.resolve(import.meta.dirname, "..");
const desktopPath = path.join(root, "src", "DesktopApp.cs");
const desktop = await fs.readFile(desktopPath, "utf8");
const execFileAsync = promisify(execFile);

test("desktop does not kill port owners and only reuses a matching backend", () => {
  assert.doesNotMatch(desktop, /CleanupStaleBackendProcesses|Get-NetTCPConnection|Stop-Process/);
  const startup = desktop.split("private void StartBackendServer()")[1].split("private void LoadBridgeKey()")[0];
  assert.match(startup, /IsMatchingBackend\(SendApiGet\("api\/dashboard", 3000\), GetBridgeDataDirectory\(\)\)/);
  assert.match(startup, /if \(!matches\) throw new Exception/);
  assert.match(startup, /reusingBackendServer = true;\s+ShowToast\([^;]+;\s+return;/);
  const exit = desktop.split("private void ExitApplication()")[1].split("private static bool IsMatchingBackend")[0];
  assert.match(exit, /if \(!reusingBackendServer\) SendApiPost/);
  assert.match(exit, /nodeProcess != null && !nodeProcess.HasExited/);
});

test("desktop settings use PUT and report success only after backend confirmation", async () => {
  const save = desktop.split("private void SaveSettingsFromModal()")[1].split("private void CheckForUpdates")[0];
  assert.match(save, /SendApiRequest\("PUT", "api\/settings", json\)/);
  assert.doesNotMatch(save, /SendApiPost|isCoreRunning|proxyPort =/);
  assert.ok(save.indexOf('SendApiRequest("PUT"') < save.indexOf('ShowToast("⚙️ 设置已保存'));
  assert.match(save, /if \(settings == null \|\| !settings.ContainsKey\("codexHome"\)\) throw/);
  assert.match(save, /ShowToast\("⚠️ 保存失败: " \+ ex.Message\)/);
  assert.match(desktop, /txtSettingsPort = new TextBox\s*\{\s*Text = proxyPort.ToString\(\),\s*IsReadOnly = true/);
  assert.match(desktop, /Environment.GetEnvironmentVariable\("BRIDGE_PORT"\)/);
  assert.match(desktop, /Environment.GetEnvironmentVariable\("BRIDGE_DATA_DIR"\)/);
  assert.match(desktop, /req.Method = method;/);
  assert.match(desktop, /Codex Home 数据目录（不是安装目录/);
  const server = await fs.readFile(path.join(root, "server.mjs"), "utf8");
  assert.match(server, /key === "PUT \/api\/settings"/);
});

test("OAuth ambiguity is shown to the user and refreshes accounts", () => {
  const poll = desktop.split("private void PollOAuthStatus(string oauthState)")[1].split("private void RefreshQuota()")[0];
  const failure = poll.split('else if (st == "error")')[1];
  assert.match(failure, /dict\["error"\]\.ToString\(\)/);
  assert.match(failure, /FetchDashboardData\(\);/);
  assert.match(failure, /MessageBox.Show\(errorMessage,/);
});

test("source launcher checks the runtime before writes and legacy tray does not control other backends", async () => {
  const [batch, tray] = await Promise.all([
    fs.readFile(path.join(root, "启动.bat"), "utf8"),
    fs.readFile(path.join(root, "src", "TrayApp.cs"), "utf8"),
  ]);
  const gate = batch.match(/^node -e "([^"]+)" >nul 2>&1/m)?.[1];
  assert.ok(gate);
  assert.ok(batch.indexOf(gate) < batch.indexOf("if not defined BRIDGE_DATA_DIR"));
  assert.match(batch, /Node.js 24/);
  assert.doesNotMatch(batch, /Node.js 18/);
  assert.throws(() => vm.runInNewContext(gate, {
    process: { versions: { node: "20.20.0" }, exit: (code) => { throw new Error(`exit:${code}`); } },
    require: () => { throw new Error("SQLite must not load for an unsupported runtime"); },
  }), /exit:1/);
  await execFileAsync(process.execPath, ["-e", gate], { windowsHide: true, timeout: 5000 });
  assert.doesNotMatch(tray, /Get-NetTCPConnection|Stop-Process/);
  const start = tray.split("private void StartBackend()")[1].split("private void SendApi(")[0];
  assert.ok(start.indexOf("GetActiveTcpListeners") < start.indexOf("Process.Start(psi)"));
  assert.match(start, /throw new InvalidOperationException/);
  assert.match(tray, /if \(nodeProcess == null \|\| nodeProcess.HasExited\) throw/);
  const exit = tray.split("private void OnExit(")[1];
  assert.match(exit, /if \(nodeProcess != null && !nodeProcess.HasExited\)\s*\{\s*SendApi\("api\/codex\/restore"/);
});

test("release runtime contract requires Node 24 and working SQLite before output deletion", async () => {
  const [manifestText, lockText, workflow, build, historyTest] = await Promise.all([
    fs.readFile(path.join(root, "package.json"), "utf8"),
    fs.readFile(path.join(root, "package-lock.json"), "utf8"),
    fs.readFile(path.join(root, ".github", "workflows", "release.yml"), "utf8"),
    fs.readFile(path.join(root, "scripts", "build-exe.mjs"), "utf8"),
    fs.readFile(path.join(root, "test", "history.test.mjs"), "utf8"),
  ]);
  assert.equal(JSON.parse(manifestText).engines.node, ">=24");
  assert.equal(JSON.parse(lockText).packages[""].engines.node, ">=24");
  assert.match(workflow, /node-version: 24\b/);
  assert.match(workflow, /- name: Run Unit Tests\s+run: npm test\s+- name: Verify Syntax\s+run: npm run check/);
  assert.match(workflow, /Release tag must match package.json version/);
  assert.match(workflow, /SHA256SUMS.txt/);
  assert.match(workflow, /body_path: docs\/releases\//);
  const version = JSON.parse(manifestText).version;
  assert.equal(JSON.parse(lockText).version, version);
  assert.equal(JSON.parse(lockText).packages[""].version, version);
  const server = await fs.readFile(path.join(root, "server.mjs"), "utf8");
  assert.ok(server.includes(`const APP_VERSION = "${version}";`));
  assert.match(server, /const CURRENT_VERSION = APP_VERSION;/);
  assert.ok((await fs.readFile(path.join(root, "docs", "releases", `v${version}.md`), "utf8")).length > 100);
  assert.doesNotMatch(historyTest, /context.skip/);
  const gate = build.slice(build.indexOf("// Validate before"), build.indexOf("const ROOT ="));
  assert.ok(gate.includes('await import("node:sqlite")'));
  assert.ok(build.indexOf(gate) < build.indexOf("await fs.rm(DIST"));
  const checkRuntime = new (Object.getPrototypeOf(async function () {}).constructor)("process", gate);
  await assert.rejects(checkRuntime({ versions: { node: "20.20.0" } }), /Node.js 24/);
  await checkRuntime({ versions: { node: process.versions.node } });
});

test("compiled desktop helpers preserve OAuth names and reject unrelated backends", {
  skip: process.platform !== "win32", timeout: 30_000,
}, async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-desktop-contract-"));
  try {
    const compilerRoot = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319");
    const compiler = path.join(compilerRoot, "csc.exe");
    const library = path.join(temp, "Desktop-contract.dll");
    await execFileAsync(compiler, [
      "/nologo", "/target:library", `/out:${library}`, `/lib:${path.join(compilerRoot, "WPF")}`,
      "/r:PresentationFramework.dll,PresentationCore.dll,WindowsBase.dll,System.dll,System.Drawing.dll,System.Windows.Forms.dll,System.Xaml.dll,System.Web.Extensions.dll",
      desktopPath,
    ], { windowsHide: true, timeout: 15_000 });
    await execFileAsync(compiler, [
      "/nologo", "/target:library", `/out:${path.join(temp, "Tray-contract.dll")}`,
      "/r:System.dll,System.Drawing.dll,System.Windows.Forms.dll", path.join(root, "src", "TrayApp.cs"),
    ], { windowsHide: true, timeout: 10_000 });
    const probeSource = path.join(temp, "Probe.cs");
    await fs.writeFile(probeSource, String.raw`
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Web.Script.Serialization;
public class Probe {
  public static void Main(string[] args) {
    Type type = Assembly.LoadFrom(args[0]).GetType("AntigravityDesktopClient.MainWindow", true);
    var serializer = new JavaScriptSerializer();
    var serialize = type.GetMethod("SerializeOAuthRequest", BindingFlags.Static | BindingFlags.NonPublic);
    string name = "US \"Premium\" \\ shared\n新加坡";
    string json = (string)serialize.Invoke(null, new object[] { 17892, name });
    var body = serializer.Deserialize<Dictionary<string, object>>(json);
    if ((string)body["proxyName"] != name || (int)body["proxyPort"] != 17892 || !(bool)body["launchBrowser"]) throw new Exception("OAuth payload changed");
    var match = type.GetMethod("IsMatchingBackend", BindingFlags.Static | BindingFlags.NonPublic);
    string directory = args[1];
    string response = serializer.Serialize(new { app = new { name = "Antigravity Codex Bridge" }, paths = new { dataDir = directory } });
    if (!(bool)match.Invoke(null, new object[] { response, directory })) throw new Exception("Matching backend rejected");
    foreach (string wrong in new[] { "not-json", "{}", response.Replace("Antigravity Codex Bridge", "Other service") })
      if ((bool)match.Invoke(null, new object[] { wrong, directory })) throw new Exception("Unrelated backend accepted");
    if ((bool)match.Invoke(null, new object[] { response, directory + "-other" })) throw new Exception("Different data directory accepted");
    Console.WriteLine("DESKTOP_CONTRACT_PASS");
  }
}
`, "utf8");
    const probe = path.join(temp, "Probe.exe");
    await execFileAsync(compiler, ["/nologo", `/out:${probe}`, "/r:System.Web.Extensions.dll", probeSource], { windowsHide: true, timeout: 10_000 });
    // Only this pure probe runs: no MainWindow instance, application entrypoint or backend is started.
    const { stdout } = await execFileAsync(probe, [library, temp], { windowsHide: true, timeout: 10_000 });
    assert.match(stdout, /DESKTOP_CONTRACT_PASS/);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});
