import test from "node:test";
import assert from "node:assert/strict";
import { channelHealthFromMeasurement, findBindingTarget, planChannelPorts, requireVerifiedEgress, shouldMigrateLegacyBackend, summarizeChannelStatus } from "../server.mjs";

test("requireVerifiedEgress rejects port <= 0 in isolated mode", async () => {
  await assert.rejects(
    async () => requireVerifiedEgress(0, { requireListening: false }),
    /必须指定合法的专属独立出口端口/
  );
});

test("requireVerifiedEgress rejects when network is inactive in isolated mode", async () => {
  await assert.rejects(
    async () => requireVerifiedEgress(7892, { requireListening: false }),
    /多通道网络尚未完全就绪/
  );
});

test("legacy OAuth binding follows the same exact node when ports migrate", () => {
  const plan = [
    { name: "新加坡 | IEPL专线", proxyName: "新加坡 | IEPL专线", egressId: "fp-sg", port: 17892 },
    { name: "美国 | IEPL专线", proxyName: "美国 | IEPL专线", egressId: "fp-us", port: 17893 },
  ];
  assert.equal(findBindingTarget(plan, { name: "美国 | IEPL专线", port: 7895 })?.egressId, "fp-us");
  assert.equal(findBindingTarget(plan, { name: "美国", port: 7895 }), null);
});

test("stable OAuth binding never falls back to a different node name", () => {
  const plan = [{ name: "美国 | IEPL专线", egressId: "new-fingerprint", port: 17892 }];
  assert.equal(findBindingTarget(plan, { egressId: "old-fingerprint", name: "美国 | IEPL专线" }), null);
});

test("legacy inactive Xiyou preference migrates once to bundled Mihomo", () => {
  assert.equal(shouldMigrateLegacyBackend({
    mihomoInstalled: true,
    backend: "xiyouyun",
    activationState: "awaiting_save",
  }), true);
  assert.equal(shouldMigrateLegacyBackend({
    mihomoInstalled: true,
    backend: "xiyouyun",
    backendChoiceVersion: 1,
    activationState: "inactive",
  }), false);
  assert.equal(shouldMigrateLegacyBackend({
    mihomoInstalled: true,
    backend: "xiyouyun",
    activationState: "active",
  }), false);
});

test("公网测速结果只是通道健康状态，不改变配置验证结果", () => {
  assert.deepEqual(channelHealthFromMeasurement(null), {
    health: "untested",
    healthMessage: "尚未测速",
    internetOk: null,
    latencyMs: null,
    testedAt: null,
  });
  const unstable = channelHealthFromMeasurement({ ok: false, label: "节点测速超时", testedAt: "2026-08-22T00:00:00.000Z" });
  assert.equal(unstable.health, "unstable");
  assert.equal(unstable.internetOk, false);
  const healthy = channelHealthFromMeasurement({ ok: true, valueMs: 321, label: "完整中转链 321ms" });
  assert.equal(healthy.health, "healthy");
  assert.equal(healthy.latencyMs, 321);
});

test("仪表盘通道摘要只统计实际监听的已配置端口", () => {
  assert.deepEqual(summarizeChannelStatus([
    { port: 17892 },
    { port: 17893 },
    { port: 17894 },
  ], [17892, 17894]), {
    capacity: 5,
    configured: 3,
    listening: 2,
    failed: 1,
  });
});

test("通道端口规划默认 5 个，也支持扩展和部分手动端口", () => {
  assert.deepEqual(planChannelPorts(), {
    channelLimit: 5,
    manualPorts: [],
    channelPorts: [17892, 17893, 17894, 17895, 17896],
  });
  assert.deepEqual(planChannelPorts({ channelLimit: 8, manualPorts: [18001, 18002] }).channelPorts, [
    18001, 18002, 17892, 17893, 17894, 17895, 17896, 17897,
  ]);
  assert.equal(summarizeChannelStatus([], [], 8).capacity, 8);
});

test("通道端口规划拒绝重复、保留端口和超出上限", () => {
  assert.throws(() => planChannelPorts({ manualPorts: [18001, 18001] }), /不能重复/);
  assert.throws(() => planChannelPorts({ manualPorts: [19090] }), /已被.*保留/);
  assert.throws(() => planChannelPorts({ channelLimit: 1, manualPorts: [18001, 18002] }), /不能超过通道上限/);
  assert.throws(() => planChannelPorts({ channelLimit: 51 }), /1～50/);
});
