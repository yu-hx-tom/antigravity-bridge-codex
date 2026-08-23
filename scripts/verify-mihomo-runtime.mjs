import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { EmbeddedMihomo } from "../mihomo-core.mjs";

const execFileAsync = promisify(execFile);
const rootDir = path.resolve(import.meta.dirname, "..");
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "abc-mihomo-runtime-"));
const ports = [17892, 17893, 17894, 17895, 17896];
const controllerPort = 19090;
const manager = new EmbeddedMihomo({ rootDir, dataDir, controllerPort });

const sourceText = `
proxies:
  - name: Runtime Check
    type: socks5
    server: 127.0.0.1
    port: 9
`;
const egressPlan = ports.map((port) => ({ port, proxyName: "Runtime Check" }));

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

async function waitUntilClosed(timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const states = await Promise.all([controllerPort, ...ports].map(canConnect));
    if (states.every((open) => !open)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("隔离验收结束后，Mihomo 监听端口没有全部释放");
}

try {
  const result = await manager.apply({ sourceText, egressPlan });
  assert.deepEqual(result.expectedPorts, ports);
  assert.ok(result.pid, "Mihomo 没有返回受管进程号");

  const { stdout } = await execFileAsync("netstat.exe", ["-ano", "-p", "TCP"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 5000,
  });
  const ownedLines = String(stdout).split(/\r?\n/).filter((line) => new RegExp(`\\s${result.pid}\\s*$`).test(line));
  for (const port of [controllerPort, ...ports]) {
    assert.ok(
      ownedLines.some((line) => line.includes(`127.0.0.1:${port}`)),
      `端口 ${port} 没有只绑定到 127.0.0.1`,
    );
    assert.ok(
      !ownedLines.some((line) => line.includes(`0.0.0.0:${port}`) || line.includes(`[::]:${port}`)),
      `端口 ${port} 意外绑定到非回环地址`,
    );
  }

  const status = await manager.status();
  assert.equal(status.running, true);
  console.log(`Isolated Mihomo runtime verified on 127.0.0.1:${ports[0]}-${ports.at(-1)} (PID ${result.pid}).`);
} finally {
  await manager.stop();
  await waitUntilClosed();
  await fs.rm(dataDir, { recursive: true, force: true });
}
