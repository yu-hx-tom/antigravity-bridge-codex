import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import {
  compileMihomoConfig,
  compileMihomoProbeConfig,
  EmbeddedMihomo,
  isUsableMihomoSource,
  validateMihomoConfig,
  validateMihomoReleaseLock,
  verifyMihomoBindings,
} from "../mihomo-core.mjs";

const controllerSecret = "synthetic-controller-secret-32-bytes";

const sourceText = YAML.stringify({
  proxies: [
    { name: "新加坡 | IEPL专线", type: "anytls", server: "sg.example.com", port: 443, password: "secret" },
    { name: "美国 | IEPL专线", type: "trojan", server: "us.example.com", port: 443, password: "secret" },
  ],
});

test("内置 Mihomo 配置严格隔离并保留完整节点字段", () => {
  assert.equal(isUsableMihomoSource(sourceText), true);
  const result = compileMihomoConfig({
    sourceText,
    secret: controllerSecret,
    egressPlan: [
      { port: 17892, proxyName: "新加坡 | IEPL专线" },
      {
        port: 17893,
        proxyName: "ABC · 美国住宅",
        sourceProxy: {
          name: "ABC · 美国住宅",
          type: "socks5",
          server: "198.51.100.10",
          port: 443,
          username: "user",
          password: "pass",
          "dialer-proxy": "新加坡 | IEPL专线",
        },
      },
    ],
  });
  const config = YAML.parse(result.text);
  assert.equal(config.tun.enable, false);
  assert.equal(config.dns.enable, false);
  assert.equal(config["allow-lan"], false);
  assert.equal(config["bind-address"], "127.0.0.1");
  assert.equal(config["external-controller"], "127.0.0.1:19090");
  assert.equal(config["mixed-port"], undefined);
  assert.deepEqual(result.expectedPorts, [17892, 17893]);
  assert.equal(config.listeners[0].listen, "127.0.0.1");
  assert.equal(config.proxies.find((proxy) => proxy.name === "ABC · 美国住宅")["dialer-proxy"], "新加坡 | IEPL专线");
});

test("内置 Mihomo 支持合法的手动监听端口", () => {
  const result = compileMihomoConfig({ sourceText, egressPlan: [{ port: 18001, proxyName: "新加坡 | IEPL专线" }] });
  assert.deepEqual(result.expectedPorts, [18001]);
});

test("内置 Mihomo 拒绝把 Controller 端口用于独立通道", () => {
  assert.throws(
    () => compileMihomoConfig({ sourceText, egressPlan: [{ port: 19090, proxyName: "新加坡 | IEPL专线" }] }),
    /不能使用控制端口/,
  );
});

test("内置 Mihomo 拒绝重复监听端口", () => {
  assert.throws(
    () => compileMihomoConfig({
      sourceText,
      egressPlan: [
        { port: 17892, proxyName: "新加坡 | IEPL专线" },
        { port: 17892, proxyName: "美国 | IEPL专线" },
      ],
    }),
    /重复分配/,
  );
});

test("内置节点测速配置只开放本地 Controller，不创建代理端口", () => {
  const result = compileMihomoProbeConfig({ sourceText, secret: "probe-secret" });
  const config = YAML.parse(result.text);
  assert.deepEqual(config.listeners, []);
  assert.deepEqual(result.expectedPorts, []);
  assert.equal(config["external-controller"], "127.0.0.1:19090");
  assert.equal(config["unified-delay"], true);
  assert.equal(config["tcp-concurrent"], true);
  assert.equal(config.tun.enable, false);
  assert.equal(config.dns.enable, false);
  assert.equal(config["mixed-port"], undefined);
});

test("住宅节点测速配置包含新加坡跳板并且不开放代理端口", () => {
  const result = compileMihomoProbeConfig({
    sourceText,
    customProxies: [{
      name: "专属单节点 #1",
      type: "socks5",
      server: "198.51.100.10",
      port: 443,
      username: "user",
      password: "pass",
      "dialer-proxy": "新加坡 | IEPL专线",
    }],
  });
  const config = YAML.parse(result.text);
  const custom = config.proxies.find((proxy) => proxy.name === "专属单节点 #1");
  assert.equal(custom["dialer-proxy"], "新加坡 | IEPL专线");
  assert.deepEqual(config.listeners, []);
});

test("内置通道硬校验端口必须精确绑定到指定节点", () => {
  const plan = [{ port: 17892, proxyName: "新加坡 | IEPL专线" }];
  const result = compileMihomoConfig({ sourceText, egressPlan: plan, secret: controllerSecret });
  assert.equal(verifyMihomoBindings(result.text, plan), true);
  const changed = YAML.parse(result.text);
  changed.listeners[0].proxy = "美国 | IEPL专线";
  assert.throws(() => verifyMihomoBindings(YAML.stringify(changed), plan), /未精确绑定/);
});

test("启动前安全闸门拒绝公网监听、全局端口、失效节点和失效住宅跳板", () => {
  const plan = [{ port: 17892, proxyName: "新加坡 | IEPL专线" }];
  const compiled = compileMihomoConfig({ sourceText, egressPlan: plan, secret: controllerSecret });
  assert.deepEqual(validateMihomoConfig(compiled.text, { egressPlan: plan }).ports, [17892]);

  const mutate = (change) => {
    const config = YAML.parse(compiled.text);
    change(config);
    return YAML.stringify(config);
  };
  assert.throws(() => validateMihomoConfig(mutate((config) => { config["external-controller"] = "0.0.0.0:19090"; })), /Controller.*127\.0\.0\.1/);
  assert.throws(() => validateMihomoConfig(mutate((config) => { config.tun.enable = true; })), /隔离设置/);
  assert.throws(() => validateMihomoConfig(mutate((config) => { config.dns.enable = true; })), /隔离设置/);
  assert.throws(() => validateMihomoConfig(mutate((config) => { config["mixed-port"] = 7890; })), /全局入站端口/);
  assert.throws(() => validateMihomoConfig(mutate((config) => { config.listeners[0].listen = "0.0.0.0"; })), /只允许.*127\.0\.0\.1/);
  assert.throws(() => validateMihomoConfig(mutate((config) => { config.listeners[0].proxy = "不存在节点"; })), /绑定的节点.*不存在/);
  assert.throws(() => validateMihomoConfig(mutate((config) => { config.proxies[0]["dialer-proxy"] = "不存在跳板"; })), /跳板.*不在当前配置/);
  assert.throws(() => validateMihomoConfig(mutate((config) => { config.secret = "short"; })), /密钥缺失或强度不足/);
});

test("Mihomo 版本锁固定 current，并为 previous 和 candidate 保留明确验证线", () => {
  const current = {
    repository: "MetaCubeX/mihomo",
    version: "1.2.3",
    tag: "v1.2.3",
    asset: "mihomo-windows-amd64-v1.2.3.zip",
    archiveSha256: "a".repeat(64),
    binarySha256: "b".repeat(64),
    compatibility: { previous: null, candidate: null },
  };
  assert.equal(validateMihomoReleaseLock(current).current.version, "1.2.3");
  assert.throws(() => validateMihomoReleaseLock({ ...current, binarySha256: "missing" }), /版本锁不完整/);
  assert.throws(() => validateMihomoReleaseLock({
    ...current,
    compatibility: {
      previous: null,
      candidate: { ...current, version: "1.2.4", tag: "v1.2.4", asset: "mihomo-windows-amd64-v1.2.4.zip", compatibility: undefined },
    },
  }), /必须保留 previous/);
});

test("运行时只接受发布包内核，并拒绝被替换的 mihomo.exe", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "abc-mihomo-integrity-"));
  const dataDir = path.join(rootDir, "data");
  try {
    await fs.mkdir(path.join(rootDir, "bin"), { recursive: true });
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(path.join(dataDir, "mihomo.exe"), "untrusted-data-copy");
    const manager = new EmbeddedMihomo({ rootDir, dataDir });
    assert.equal(manager.binaryPath, "", "数据目录中的外部 mihomo.exe 不得被发现");

    const fakeBinary = Buffer.from("synthetic-mihomo-binary");
    const fakeSha = "0".repeat(64);
    const lock = {
      repository: "MetaCubeX/mihomo",
      version: "1.2.3",
      tag: "v1.2.3",
      asset: "mihomo-windows-amd64-v1.2.3.zip",
      archiveSha256: "a".repeat(64),
      binarySha256: fakeSha,
      compatibility: { previous: null, candidate: null },
    };
    await fs.writeFile(path.join(rootDir, "bin", "mihomo.exe"), fakeBinary);
    await fs.writeFile(path.join(rootDir, "mihomo.lock.json"), JSON.stringify(lock));
    await fs.writeFile(path.join(rootDir, "bin", "mihomo.source.json"), JSON.stringify(lock));
    await assert.rejects(manager.verifyBundledBinary({ force: true }), /SHA-256 不匹配/);
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});
