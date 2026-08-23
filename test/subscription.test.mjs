import test from "node:test";
import assert from "node:assert/strict";
import {
  identifyCountry,
  parseCustomIspText,
  isValidWorkingNode,
  parseClashYamlProxies,
  parseSubscriptionContent,
  parseSubscriptionDocument,
  tagAndScoreNode,
  pickRecommendedNodes,
  buildMultiPortEgressPlan,
  buildPlanFromSelectedNodes,
  createXiyouOverrideScript,
  extractSubscriptionUrlsFromPreferences,
  selectSingaporeRelay,
  findActivatedEgress,
} from "../subscription.mjs";
import { isUsableMihomoSource } from "../mihomo-core.mjs";

test("extractSubscriptionUrlsFromPreferences prefers the active Xiyou profile", () => {
  const inner = {
    currentProfileId: "active",
    profiles: [
      { id: "old", url: "https://example.com/old" },
      { id: "active", url: "https://example.com/current" },
      { id: "duplicate", url: "https://example.com/old" },
    ],
  };
  const raw = JSON.stringify({ "flutter.config": JSON.stringify(inner) });
  assert.deepEqual(extractSubscriptionUrlsFromPreferences(raw), [
    "https://example.com/current",
    "https://example.com/old",
  ]);
});

test("identifyCountry recognizes regions correctly and excludes Hong Kong", () => {
  assert.equal(identifyCountry("新加坡｜IEPL专线").region, "新加坡");
  assert.equal(identifyCountry("台湾｜高速-家宽").region, "台湾");
  assert.equal(identifyCountry("日本1｜高速").region, "日本");
  assert.equal(identifyCountry("美国｜精品专线").region, "美国");
  
  const hk = identifyCountry("香港｜IEPL专线");
  assert.equal(hk.region, "香港");
  assert.equal(hk.isSupported, false); // 香港受限
});

test("parseCustomIspText parses standard IP:Port:User:Pass text", () => {
  const isp = parseCustomIspText("203.0.113.10:443:test-user:test-pass");
  assert.ok(isp);
  assert.equal(isp.server, "203.0.113.10");
  assert.equal(isp.port, 443);
  assert.equal(isp.username, "test-user");
  assert.equal(isp.password, "test-pass");
  assert.equal(isp.type, "socks5");
});

test("isValidWorkingNode filters out traffic and expiration notices", () => {
  assert.equal(isValidWorkingNode("剩余流量：100G"), false);
  assert.equal(isValidWorkingNode("到期时间：2026-12-31"), false);
  assert.equal(isValidWorkingNode("台湾｜高速-家宽"), true);
});

test("parseClashYamlProxies parses both inline and multi-line indented YAML properly", () => {
  const yamlSample = `
port: 7890
proxies:
  - name: "新加坡｜IEPL专线"
    type: ss
    server: sg.example.com
    port: 443
  - name: 台湾｜高速-家宽
    type: trojan
    server: tw.example.com
    port: 443
  - name: 美国｜精品专线
    type: vmess
    server: us.example.com
    port: 8443
  - name: 香港｜IEPL专线
    type: ss
    server: hk.example.com
    port: 443
  - name: "到期时间：2026"
    type: ss
    server: 127.0.0.1
    port: 443
proxy-groups:
  - name: PROXY
`;
  const nodes = parseClashYamlProxies(yamlSample);
  assert.equal(nodes.length, 4); // 新加坡 + 台湾 + 美国 + 香港 (排除到期时间)
  assert.equal(nodes[0].name, "新加坡｜IEPL专线");
  assert.equal(nodes[0].server, "sg.example.com");
  assert.equal(nodes[0].port, 443);
  assert.equal(nodes[1].name, "台湾｜高速-家宽");
  assert.equal(nodes[2].name, "美国｜精品专线");
});

test("unified subscription document preserves Mihomo fields but keeps candidate metadata secret-free", () => {
  const yamlSample = `\uFEFFproxies:
  - name: "新加坡｜专线 / 特殊字符 #1"
    type: anytls
    server: edge.example
    port: 443
    password: synthetic-secret
    sni: gateway.example
    skip-cert-verify: true
  - name: "重复节点"
    type: vless
    server: 2001:db8::10
    port: 8443
    uuid: 00000000-0000-4000-8000-000000000001
    tls: true
    servername: reality.example
    reality-opts:
      public-key: synthetic-public-key
      short-id: 01234567
  - name: "重复节点"
    type: tuic
    server: tuic.example
    port: 443
    uuid: 00000000-0000-4000-8000-000000000002
    password: synthetic-tuic-password
    alpn: [h3]
`;

  const document = parseSubscriptionDocument(yamlSample);
  assert.equal(document.format, "clash-yaml");
  assert.equal(document.nodes.length, 3);
  assert.deepEqual(document.nodes.map((node) => node.name), [
    "新加坡｜专线 / 特殊字符 #1",
    "重复节点",
    "重复节点 (2)",
  ]);
  assert.equal(document.proxies[0].password, "synthetic-secret");
  assert.equal(document.proxies[1].server, "2001:db8::10");
  assert.equal(document.proxies[1]["reality-opts"]["public-key"], "synthetic-public-key");
  assert.equal("password" in document.nodes[0], false);
  assert.equal("uuid" in document.nodes[1], false);
  assert.equal(isUsableMihomoSource(document.sourceText), true);
});

test("base64 URI subscriptions normalize SS, Trojan, VMess, VLESS, AnyTLS, TUIC, Hysteria2 and SOCKS5", () => {
  const vmess = Buffer.from(JSON.stringify({
    v: "2",
    ps: "VMess 人工样本",
    add: "vmess.example",
    port: "443",
    id: "00000000-0000-4000-8000-000000000003",
    aid: "0",
    net: "ws",
    host: "cdn.example",
    path: "/synthetic",
    tls: "tls",
    sni: "vmess-sni.example",
  })).toString("base64url");
  const ssUserInfo = Buffer.from("aes-128-gcm:synthetic-ss-password").toString("base64url");
  const lines = [
    `ss://${ssUserInfo}@198.51.100.10:8388#SS%20%E4%BA%BA%E5%B7%A5%E6%A0%B7%E6%9C%AC`,
    "trojan://synthetic-trojan-password@trojan.example:443?sni=trojan-sni.example&allowInsecure=1#Trojan%20%E4%BA%BA%E5%B7%A5%E6%A0%B7%E6%9C%AC",
    `vmess://${vmess}`,
    "vless://00000000-0000-4000-8000-000000000004@[2001:db8::20]:443?security=reality&sni=reality.example&fp=chrome&pbk=synthetic-key&sid=abcd&type=grpc&serviceName=synthetic#VLESS%20Reality",
    "anytls://synthetic-anytls-password@anytls.example:443?sni=anytls-sni.example&insecure=1#AnyTLS%20%E4%BA%BA%E5%B7%A5%E6%A0%B7%E6%9C%AC",
    "tuic://00000000-0000-4000-8000-000000000005:synthetic-tuic-password@tuic.example:443?sni=tuic-sni.example&congestion_control=bbr&udp_relay_mode=native#TUIC%20%E4%BA%BA%E5%B7%A5%E6%A0%B7%E6%9C%AC",
    "hy2://synthetic-hy2-password@hy2.example:443?sni=hy2-sni.example&obfs=salamander&obfs-password=synthetic-obfs#Hysteria2%20%E4%BA%BA%E5%B7%A5%E6%A0%B7%E6%9C%AC",
    "socks5://synthetic-user:synthetic-password@[2001:db8::30]:1080#SOCKS5%20%E4%BD%8F%E5%AE%85%E6%A0%B7%E6%9C%AC",
  ];
  const encodedSubscription = Buffer.from(lines.join("\n")).toString("base64");
  const document = parseSubscriptionDocument(encodedSubscription);

  assert.equal(document.format, "base64-uri-list");
  assert.equal(document.nodes.length, 8);
  assert.deepEqual(new Set(document.proxies.map((proxy) => proxy.type)), new Set([
    "ss", "trojan", "vmess", "vless", "anytls", "tuic", "hysteria2", "socks5",
  ]));
  const reality = document.proxies.find((proxy) => proxy.type === "vless");
  assert.equal(reality.server, "2001:db8::20");
  assert.equal(reality.network, "grpc");
  assert.equal(reality["reality-opts"]["public-key"], "synthetic-key");
  const socks = document.proxies.find((proxy) => proxy.type === "socks5");
  assert.equal(socks.server, "2001:db8::30");
  assert.equal(socks.username, "synthetic-user");
  assert.equal(isUsableMihomoSource(document.sourceText), true);
});

test("subscription parser rejects empty, login HTML, expired-only and provider-only responses clearly", () => {
  assert.throws(() => parseSubscriptionDocument("\uFEFF  \r\n"), /订阅响应为空/);
  assert.throws(() => parseSubscriptionDocument("<!doctype html><html><body><form id='login'>Sign in</form></body></html>"), /登录网页/);
  assert.throws(() => parseSubscriptionDocument(`proxies:
  - name: "到期时间：2026-01-01"
    type: ss
    server: expired.example
    port: 443
    cipher: aes-128-gcm
    password: synthetic
`), /没有可用节点|已过期/);
  assert.throws(() => parseSubscriptionDocument(`proxy-providers:
  remote:
    type: http
    url: https://provider.example/final.yaml
    path: ./providers/remote.yaml
`), /只包含远程 proxy-providers.*最终 Clash YAML/);
});

test("buildMultiPortEgressPlan creates structured port assignments with multiple custom nodes", () => {
  const customNodes = [
    { name: "美国住宅1", raw: "203.0.113.10:443:user1:pass1" },
    { name: "美国住宅2", raw: "203.0.113.11:443:user2:pass2" }
  ];
  const nodes = [
    { id: "1", name: "新加坡｜IEPL专线", protocol: "ANYTLS", country: "🇸🇬", region: "新加坡", isSupported: true },
    { id: "2", name: "台湾｜高速-家宽", protocol: "ANYTLS", country: "🇹🇼", region: "台湾", isSupported: true },
    { id: "3", name: "日本1｜高速", protocol: "ANYTLS", country: "🇯🇵", region: "日本", isSupported: true },
    { id: "4", name: "香港｜IEPL专线", protocol: "ANYTLS", country: "🇭🇰", region: "香港", isSupported: false },
  ];

  const plan = buildMultiPortEgressPlan({ customNodes, parsedNodes: nodes, startPort: 7892 });
  assert.equal(plan.length, 5); // 2个ISP + 新加坡 + 台湾 + 日本 (香港被排除)
  assert.equal(plan[0].port, 7892);
  assert.equal(plan[1].port, 7893);
  assert.equal(plan[2].port, 7894);
  assert.equal(plan[3].port, 7895);
  assert.equal(plan[4].port, 7896);
  assert.equal(plan[0].sourceProxy["dialer-proxy"], "新加坡｜IEPL专线");
});

test("Xiyou override script binds each Listener to a fixed proxy and chains ISP through Singapore", () => {
  const relay = {
    id: "sg",
    name: "新加坡｜IEPL专线",
    protocol: "ANYTLS",
    country: "🇸🇬",
    region: "新加坡",
    isSupported: true,
  };
  const residential = {
    id: "home-us",
    name: "美国住宅",
    type: "socks5",
    protocol: "SOCKS5",
    server: "203.0.113.10",
    port: 443,
    username: "test-user",
    password: "test-pass",
    country: "🇺🇸",
    region: "美国",
    isCustomIsp: true,
    isSupported: true,
  };

  assert.equal(selectSingaporeRelay([residential, relay]), relay);
  const plan = buildPlanFromSelectedNodes([residential, relay], 7892, { relayNodeName: relay.name });
  const script = createXiyouOverrideScript(plan);
  assert.equal(script.includes("DIRECT"), false);

  const main = new Function(`${script}; return main;`)();
  const config = main({
    proxies: [{ name: relay.name, type: "ss" }],
    listeners: [
      { name: "keep-me", type: "mixed", port: 7888 },
      { name: "mixed-user-owned", type: "mixed", port: 7889 },
      { name: "port-user-owned", type: "mixed", port: 7890 },
    ],
  });
  const customProxy = config.proxies.find((proxy) => proxy.name === "ABC · 美国住宅");
  assert.equal(customProxy["dialer-proxy"], relay.name);
  assert.deepEqual(config.listeners.map((listener) => [listener.name, listener.port, listener.proxy]), [
    ["keep-me", 7888, undefined],
    ["mixed-user-owned", 7889, undefined],
    ["port-user-owned", 7890, undefined],
    ["abc-egress-7892", 7892, "ABC · 美国住宅"],
    ["abc-egress-7893", 7893, relay.name],
  ]);
  assert.equal(findActivatedEgress(residential, plan).port, 7892);
  assert.equal(findActivatedEgress({ id: "missing", name: "未激活节点" }, plan), null);
});

test("Xiyou override refuses fuzzy node or relay substitution", () => {
  const selected = {
    id: "sg-2",
    name: "新加坡2｜高速",
    protocol: "ANYTLS",
    region: "新加坡",
    isSupported: true,
  };
  const plan = buildPlanFromSelectedNodes([selected], 7892);
  const main = new Function(`${createXiyouOverrideScript(plan)}; return main;`)();
  const config = main({
    proxies: [{ name: "新加坡1｜高速", type: "anytls" }],
    listeners: [],
  });

  assert.deepEqual(config.listeners, [], "节点名称不完全一致时必须拒绝绑定，不能按地区或去数字替换");
});

test("selected nodes use the configured port pool and preserve stable assignments", () => {
  const first = { id: "sg", name: "新加坡｜IEPL专线", protocol: "ANYTLS", region: "新加坡", isSupported: true };
  const second = { id: "us", name: "美国｜IEPL专线", protocol: "ANYTLS", region: "美国", isSupported: true };
  const portPool = [18001, 18002, 17892];
  const initial = buildPlanFromSelectedNodes([first, second], 18001, { portPool });
  assert.deepEqual(initial.map((item) => item.port), [18001, 18002]);

  const reordered = buildPlanFromSelectedNodes([second, first], 18001, { portPool, previousPlan: initial });
  assert.equal(reordered.find((item) => item.name === second.name).port, 18002);
  assert.equal(reordered.find((item) => item.name === first.name).port, 18001);
});

test("selected nodes fail clearly when the configured port pool is too small", () => {
  const nodes = [
    { id: "sg", name: "新加坡｜IEPL专线", protocol: "ANYTLS", region: "新加坡", isSupported: true },
    { id: "us", name: "美国｜IEPL专线", protocol: "ANYTLS", region: "美国", isSupported: true },
  ];
  assert.throws(() => buildPlanFromSelectedNodes(nodes, 18001, { portPool: [18001] }), /端口池数量不足/);
});

test("tagAndScoreNode and pickRecommendedNodes prioritize IPLC and Residential across regions", () => {
  const rawNodes = [
    { id: "1", name: "新加坡｜普通节点", protocol: "ANYTLS", country: "🇸🇬", region: "新加坡", isSupported: true },
    { id: "2", name: "新加坡｜IEPL专线", protocol: "ANYTLS", country: "🇸🇬", region: "新加坡", isSupported: true },
    { id: "3", name: "台湾｜高速-家宽", protocol: "ANYTLS", country: "🇹🇼", region: "台湾", isSupported: true },
    { id: "4", name: "香港｜IEPL专线", protocol: "ANYTLS", country: "🇭🇰", region: "香港", isSupported: false },
    { id: "5", name: "美国｜原生住宅", protocol: "ANYTLS", country: "🇺🇸", region: "美国", isSupported: true },
    { id: "6", name: "日本1｜高速", protocol: "ANYTLS", country: "🇯🇵", region: "日本", isSupported: true },
  ];

  const tagged = rawNodes.map((n) => tagAndScoreNode(n));
  assert.ok(tagged[1].tags.includes("专线"));
  assert.ok(tagged[2].tags.includes("家宽/原生"));
  assert.ok(tagged[4].tags.includes("家宽/原生"));

  const recommended = pickRecommendedNodes(rawNodes, 4);
  const recPicked = recommended.filter((n) => n.recommended);
  assert.equal(recPicked.length, 4);
  // 确认前 4 个元素全为推荐节点（置顶排布）
  assert.equal(recommended[0].recommended, true);
  assert.equal(recommended[1].recommended, true);
  assert.equal(recommended[2].recommended, true);
  assert.equal(recommended[3].recommended, true);
  assert.equal(recommended[4].recommended, false);
  // 香港被排除
  assert.ok(!recPicked.some((n) => n.region === "香港"));
  // 包含台湾家宽与新加坡专线
  assert.ok(recPicked.some((n) => n.id === "2"));
  assert.ok(recPicked.some((n) => n.id === "3"));
});
