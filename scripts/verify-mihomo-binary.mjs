import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { compileMihomoConfig, compileMihomoProbeConfig, EmbeddedMihomo } from "../mihomo-core.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const binaryPath = path.join(ROOT, "bin", "mihomo.exe");
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "abc-mihomo-verify-"));
const manager = new EmbeddedMihomo({ rootDir: ROOT, dataDir: tempRoot });

try {
  await fs.access(binaryPath);
  const sourceText = YAML.stringify({ proxies: [{ name: "fixture-relay", type: "direct" }] });
  const egressPlan = [
    { port: 17892, proxyName: "fixture-relay" },
    {
      port: 17893,
      proxyName: "fixture-residential",
      sourceProxy: {
        name: "fixture-residential",
        type: "socks5",
        server: "127.0.0.1",
        port: 9,
        username: "fixture",
        password: "fixture",
        "dialer-proxy": "fixture-relay",
      },
    },
  ];
  const compiled = compileMihomoConfig({
    sourceText,
    secret: "fixture-controller-secret",
    egressPlan,
  });
  const configPath = path.join(tempRoot, "config.yaml");
  await fs.writeFile(configPath, compiled.text, "utf8");
  console.log((await manager.testConfig(configPath, { egressPlan })) || "Mihomo config test passed");

  const probePath = path.join(tempRoot, "probe.yaml");
  await fs.writeFile(probePath, compileMihomoProbeConfig({
    sourceText,
    secret: "fixture-controller-secret",
    customProxies: [{
      name: "fixture-residential-probe",
      type: "socks5",
      server: "127.0.0.1",
      port: 9,
      username: "fixture",
      password: "fixture",
      "dialer-proxy": "fixture-relay",
    }],
  }).text, "utf8");
  await manager.testConfig(probePath, { egressPlan: [] });
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
