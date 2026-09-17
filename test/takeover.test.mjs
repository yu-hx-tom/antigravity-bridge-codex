import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const originalConfig = 'model = "official-fixture"\nmodel_provider = "other_provider"\n\n[mcp_servers.fixture]\ncommand = "synthetic-only"\n\n[features]\napps = true\n\n[windows]\nsandbox = "elevated"\n';
const originalAuth = '{"auth_mode":"chatgpt","tokens":{"fixture":"NOT_A_REAL_TOKEN"}}';
const sessionText = '{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"explain cpa-gemini and rs_resp_example"}]}}\n';

async function fixture(context) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ag-takeover-regression-"));
  const liveHome = path.join(dataDir, "live-codex-home");
  await fs.mkdir(liveHome);
  await fs.writeFile(path.join(liveHome, "config.toml"), originalConfig);
  await fs.writeFile(path.join(liveHome, "auth.json"), originalAuth);
  for (const directory of ["sessions", "archived_sessions"]) {
    await fs.mkdir(path.join(liveHome, directory));
    await fs.writeFile(path.join(liveHome, directory, "fixture.jsonl"), sessionText);
  }
  const databasePath = path.join(liveHome, "state_5.sqlite");
  const database = new DatabaseSync(databasePath);
  database.exec("CREATE TABLE threads(id TEXT, title TEXT, model_provider TEXT, model TEXT, archived INTEGER, created_at INTEGER, updated_at INTEGER, history_mode TEXT); INSERT INTO threads VALUES ('official','Official','openai','fixture',0,1,2,'legacy'),('other','Other','other_provider','fixture',0,1,2,'legacy'),('bridge','Bridge','antigravity_local','fixture',0,1,2,'legacy');");
  database.close();
  const databaseBytes = await fs.readFile(databasePath);
  const upstream = http.createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/v1/models") {
      response.end(JSON.stringify({ data: [{ id: "gemini-3.7-flash-high" }, { id: "claude-sonnet-4-6" }] }));
    } else if (request.url === "/v0/management/auth-files") {
      response.end(JSON.stringify({ files: [{ name: "fixture", email: "synthetic@gmail.com", auth_index: "fixture" }] }));
    } else {
      response.writeHead(404).end("{}");
    }
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const reservation = http.createServer();
  await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const settingsPath = path.join(dataDir, "settings.json");
  await fs.writeFile(settingsPath, JSON.stringify({
    clientKey: "synthetic-client", managementKey: "synthetic-management", uiKey: "synthetic-ui",
    proxyPort: upstream.address().port, codexHome: liveHome,
    networkSettings: { mode: "default", selectedNodes: ["新加坡 | IEPL专线"] },
  }));
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: path.resolve(import.meta.dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, BRIDGE_DATA_DIR: dataDir, BRIDGE_CODEX_HOME: liveHome, BRIDGE_PORT: String(port),
      BRIDGE_NO_OPEN: "1", BRIDGE_NO_CORE_AUTOSTART: "1", BRIDGE_DISABLE_XIYOU_CONTROLLER: "1",
      USERPROFILE: dataDir, LOCALAPPDATA: dataDir, APPDATA: dataDir,
      XIYOUYUN_CONFIG_DIR: path.join(dataDir, "synthetic-xiyou") },
  });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  context.after(async () => {
    if (child.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
    assert.equal(path.dirname(dataDir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dataDir).startsWith("ag-takeover-regression-"));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let count = 0; count < 100; count++) {
    try { if ((await fetch(base)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(ready, output);
  const api = async (route, body = {}, method = "POST") => {
    const response = await fetch(base + route, { method,
      headers: { "X-Bridge-Key": "synthetic-ui", "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    return { status: response.status, body: await response.json() };
  };
  const readSettings = async () => JSON.parse(await fs.readFile(settingsPath, "utf8"));
  const historyUnchanged = async () => {
    assert.deepEqual(await fs.readFile(databasePath), databaseBytes);
    for (const directory of ["sessions", "archived_sessions"]) {
      assert.equal(await fs.readFile(path.join(liveHome, directory, "fixture.jsonl"), "utf8"), sessionText);
    }
  };
  return { api, readSettings, historyUnchanged, dataDir, liveHome, settingsPath };
}

test("takeover, reapply and restore preserve history and user settings and honor the selected model", { timeout: 20000 }, async context => {
  const f = await fixture(context);
  const active = await f.api("/api/codex/activate", { model: "claude-sonnet-4-6" });
  assert.equal(active.status, 200, JSON.stringify(active.body));
  assert.equal(active.body.model, "claude-sonnet-4-6");
  const content = await fs.readFile(path.join(f.liveHome, "config.toml"), "utf8");
  assert.match(content, /model = "claude-sonnet-4-6"/);
  assert.match(content, /\[mcp_servers\.fixture\]/);
  assert.match(content, /\[features\]\napps = true/);
  assert.match(content, /\[windows\]\nsandbox = "elevated"/);
  assert.equal(await fs.readFile(path.join(f.liveHome, "auth.json"), "utf8"), originalAuth);
  await f.historyUnchanged();
  assert.equal((await f.api("/api/codex/reapply")).status, 200);
  assert.equal((await f.api("/api/settings", { codexHome: path.join(f.dataDir, "other-home") }, "PUT")).status, 500);
  const restored = await f.api("/api/codex/restore");
  assert.equal(restored.body.restored, true);
  assert.equal(await fs.readFile(path.join(f.liveHome, "config.toml"), "utf8"), originalConfig);
  assert.equal(await fs.readFile(path.join(f.liveHome, "auth.json"), "utf8"), originalAuth);
  assert.equal((await f.readSettings()).codexActiveBackup, "");
  await f.historyUnchanged();
  assert.equal((await f.api("/api/codex/restore")).body.restored, false);
});

test("failed restore retains the original recovery pointer and refuses to replace a corrupt backup", { timeout: 20000 }, async context => {
  const f = await fixture(context);
  const active = await f.api("/api/codex/activate", { model: "claude-sonnet-4-6" });
  assert.equal(active.status, 200);
  const backupPath = active.body.backupPath;
  assert.ok(backupPath.startsWith(f.dataDir + path.sep));
  const backupConfig = path.join(backupPath, "config.toml");
  await fs.writeFile(backupConfig, "synthetic-corruption");
  const beforeRestore = await fs.readFile(path.join(f.liveHome, "config.toml"));
  const restored = await f.api("/api/codex/restore");
  assert.equal(restored.status, 500);
  assert.match(restored.body.error, /Backup verification failed/);
  assert.equal((await f.readSettings()).codexActiveBackup, backupPath);
  assert.deepEqual(await fs.readFile(path.join(f.liveHome, "config.toml")), beforeRestore);
  assert.equal((await f.api("/api/codex/activate", { model: "claude-sonnet-4-6" })).status, 500);
  assert.equal((await f.readSettings()).codexActiveBackup, backupPath);
  assert.equal(await fs.readFile(backupConfig, "utf8"), "synthetic-corruption");
  await f.historyUnchanged();
  await fs.writeFile(backupConfig, originalConfig);
  assert.equal((await f.api("/api/codex/restore")).body.restored, true);
});

test("failed snapshot creation never overwrites live configuration", { timeout: 20000 }, async context => {
  const f = await fixture(context);
  await fs.mkdir(path.join(f.dataDir, "backups"));
  await fs.writeFile(path.join(f.dataDir, "backups", "codex-live"), "synthetic-write-blocker");
  assert.equal((await f.api("/api/codex/activate", { model: "claude-sonnet-4-6" })).status, 500);
  assert.equal((await f.readSettings()).codexActiveBackup, "");
  assert.equal(await fs.readFile(path.join(f.liveHome, "config.toml"), "utf8"), originalConfig);
  await f.historyUnchanged();
});

test("model switching while inactive never edits another provider config and invalid choices fail", { timeout: 20000 }, async context => {
  const f = await fixture(context);
  assert.equal((await f.api("/api/codex/model", { model: "claude-sonnet-4-6" })).status, 200);
  assert.equal(await fs.readFile(path.join(f.liveHome, "config.toml"), "utf8"), originalConfig);
  assert.equal((await f.api("/api/codex/activate", { model: "not-in-model-list" })).status, 500);
  assert.equal((await f.readSettings()).codexActiveBackup, "");
  assert.equal(await fs.readFile(path.join(f.liveHome, "config.toml"), "utf8"), originalConfig);
  await f.historyUnchanged();
});

test("concurrent takeover requests keep one original snapshot", { timeout: 20000 }, async context => {
  const f = await fixture(context);
  const results = await Promise.all([
    f.api("/api/codex/activate", { model: "claude-sonnet-4-6" }),
    f.api("/api/codex/activate", { model: "gemini-3.7-flash-high" }),
  ]);
  assert.ok(results.every(result => result.status === 200));
  assert.equal(results[0].body.backupPath, results[1].body.backupPath);
  assert.equal(await fs.readFile(path.join(results[0].body.backupPath, "config.toml"), "utf8"), originalConfig);
  assert.equal((await f.api("/api/codex/restore")).body.restored, true);
  assert.equal(await fs.readFile(path.join(f.liveHome, "config.toml"), "utf8"), originalConfig);
  await f.historyUnchanged();
});

test("settings saves during activation cannot discard the recovery pointer", { timeout: 20000 }, async context => {
  const f = await fixture(context);
  const results = await Promise.all([
    f.api("/api/codex/activate", { model: "claude-sonnet-4-6" }),
    f.api("/api/settings", { quotaIntervalMinutes: 15 }, "PUT"),
    f.api("/api/settings", { quotaIntervalMinutes: 20 }, "PUT"),
  ]);
  assert.ok(results.every(result => result.status === 200));
  assert.equal((await f.readSettings()).codexActiveBackup, results[0].body.backupPath);
  assert.equal((await f.api("/api/codex/restore")).body.restored, true);
  assert.equal(await fs.readFile(path.join(f.liveHome, "config.toml"), "utf8"), originalConfig);
});

test("reapply preserves newly added options and restore does not roll back refreshed credentials", { timeout: 20000 }, async context => {
  const f = await fixture(context);
  assert.equal((await f.api("/api/codex/activate", { model: "claude-sonnet-4-6" })).status, 200);
  await fs.appendFile(path.join(f.liveHome, "config.toml"), '\n[mcp_servers.new_during_takeover]\ncommand = "preserve"\n');
  const refreshedAuth = '{"auth_mode":"chatgpt","tokens":{"fixture":"REFRESHED_SYNTHETIC_TOKEN"}}';
  await fs.writeFile(path.join(f.liveHome, "auth.json"), refreshedAuth);
  assert.equal((await f.api("/api/codex/reapply")).status, 200);
  assert.match(await fs.readFile(path.join(f.liveHome, "config.toml"), "utf8"), /mcp_servers.new_during_takeover/);
  assert.equal((await f.api("/api/codex/model", { model: "gemini-3.7-flash-high" })).status, 200);
  const reapplied = await f.api("/api/codex/reapply");
  assert.equal(reapplied.body.model, "gemini-3.7-flash-high");
  assert.equal((await f.api("/api/codex/restore")).body.restored, true);
  assert.equal(await fs.readFile(path.join(f.liveHome, "auth.json"), "utf8"), refreshedAuth);
  await f.historyUnchanged();
});

test("interrupted creation of auth never deletes a later user login when applied hashes are missing", { timeout: 20000 }, async context => {
  const f = await fixture(context);
  const authPath = path.join(f.liveHome, "auth.json");
  await fs.rm(authPath);
  const active = await f.api("/api/codex/activate", { model: "claude-sonnet-4-6" });
  assert.equal(active.status, 200);
  const manifestPath = path.join(active.body.backupPath, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  manifest.state = "applying";
  delete manifest.applied;
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  const newLogin = '{"auth_mode":"chatgpt","tokens":{"fixture":"NEW_SYNTHETIC_LOGIN"}}';
  await fs.writeFile(authPath, newLogin);
  assert.equal((await f.api("/api/codex/restore")).body.restored, true);
  assert.equal(await fs.readFile(authPath, "utf8"), newLogin);
});

test("generated and standalone PowerShell read Chinese UTF8 settings without launching Codex", { timeout: 20000, skip: process.platform !== "win32" }, async context => {
  const f = await fixture(context);
  assert.equal((await f.api("/api/codex/prepare", { model: "claude-sonnet-4-6" })).status, 200);
  const sources = await Promise.all([
    fs.readFile(path.join(f.dataDir, "launch-codex-api-service.ps1"), "utf8"),
    fs.readFile(path.resolve(import.meta.dirname, "..", "launch-codex-api-service.ps1"), "utf8"),
  ]);
  for (const source of sources) {
    const readLine = source.split(/\r?\n/).find(line => line.startsWith("$settings = Get-Content"));
    assert.match(readLine, /-Encoding UTF8/);
    const command = `$ErrorActionPreference='Stop'\n$ProgressPreference='SilentlyContinue'\n$settingsPath='${f.settingsPath.replaceAll("'", "''")}'\n${readLine}\n[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($settings.networkSettings.selectedNodes[0]))`;
    const output = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")], { windowsHide: true, encoding: "utf8" }).trim();
    assert.equal(Buffer.from(output, "base64").toString("utf8"), "新加坡 | IEPL专线");
  }
  assert.equal(await fs.readFile(path.join(f.liveHome, "config.toml"), "utf8"), originalConfig);
});
