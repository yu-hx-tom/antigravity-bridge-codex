import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import YAML from "yaml";

/**
 * 国家国旗与地区名称识别（精准匹配地区与排除受限地区）
 */
export function identifyCountry(nodeName) {
  const name = String(nodeName || "").toUpperCase();

  // 1. 优先检测受限制地区（香港、中国大陆、俄罗斯、伊朗）
  if (name.includes("香港") || name.includes("HONG KONG") || /\bHK\b/.test(name) || name.includes("HK-") || name.includes("HK_") || name.includes("HK｜")) {
    return { flag: "🇭🇰", region: "香港", isSupported: false, note: "Google AI 官方受限地区" };
  }
  if (name.includes("中国") || name.includes("大陆") || name.includes("CHINA") || /\bCN\b/.test(name) || name.includes("国内")) {
    return { flag: "🇨🇳", region: "中国大陆", isSupported: false, note: "国内直连节点" };
  }
  if (name.includes("俄罗斯") || name.includes("RUSSIA") || /\bRU\b/.test(name)) {
    return { flag: "🇷🇺", region: "俄罗斯", isSupported: false, note: "受限地区" };
  }

  // 2. 支持的国家与地区匹配
  if (name.includes("新加坡") || name.includes("SINGAPORE") || /\bSG\b/.test(name) || name.includes("狮城")) {
    return { flag: "🇸🇬", region: "新加坡", isSupported: true };
  }
  if (name.includes("台湾") || name.includes("TAIWAN") || /\bTW\b/.test(name) || name.includes("台北") || name.includes("新北")) {
    return { flag: "🇹🇼", region: "台湾", isSupported: true };
  }
  if (name.includes("日本") || name.includes("JAPAN") || /\bJP\b/.test(name) || name.includes("东京") || name.includes("大阪")) {
    return { flag: "🇯🇵", region: "日本", isSupported: true };
  }
  if (name.includes("美国") || name.includes("UNITED STATES") || /\bUS\b/.test(name) || name.includes("USA") || name.includes("纽约") || name.includes("洛杉矶") || name.includes("硅谷")) {
    return { flag: "🇺🇸", region: "美国", isSupported: true };
  }
  if (name.includes("韩国") || name.includes("KOREA") || /\bKR\b/.test(name) || name.includes("首尔")) {
    return { flag: "🇰🇷", region: "韩国", isSupported: true };
  }
  if (name.includes("英国") || name.includes("UNITED KINGDOM") || /\bUK\b/.test(name) || /\bGB\b/.test(name) || name.includes("伦敦")) {
    return { flag: "🇬🇧", region: "英国", isSupported: true };
  }
  if (name.includes("德国") || name.includes("GERMANY") || /\bDE\b/.test(name) || name.includes("法兰克福") || name.includes("柏林")) {
    return { flag: "🇩🇪", region: "德国", isSupported: true };
  }
  if (name.includes("法国") || name.includes("FRANCE") || /\bFR\b/.test(name) || name.includes("巴黎")) {
    return { flag: "🇫🇷", region: "法国", isSupported: true };
  }
  if (name.includes("加拿大") || name.includes("CANADA") || /\bCA\b/.test(name)) {
    return { flag: "🇨🇦", region: "加拿大", isSupported: true };
  }
  if (name.includes("澳大利亚") || name.includes("澳洲") || name.includes("AUSTRALIA") || /\bAU\b/.test(name) || name.includes("悉尼")) {
    return { flag: "🇦🇺", region: "澳大利亚", isSupported: true };
  }

  return { flag: "🌐", region: "其他地区", isSupported: true };
}

/**
 * 扫描本地所有 Clash / Follow / 西游云 / Clash Verge 的 profile 配置文件
 */
export function scanLocalClashProfiles() {
  const dirs = [
    path.join(os.homedir(), "AppData", "Roaming", "com.follow", "clash", "profiles"),
    path.join(os.homedir(), "AppData", "Roaming", "com.appshub", "XiyouYun", "profiles"),
    path.join(os.homedir(), "AppData", "Roaming", "Clash for Windows", "profiles"),
    path.join(os.homedir(), "AppData", "Roaming", "Clash Verge", "profiles"),
    path.join(os.homedir(), "AppData", "Roaming", "clash-verge", "profiles"),
    path.join(os.homedir(), "AppData", "Roaming", "clash-nyanpasu", "profiles"),
    path.join(os.homedir(), ".config", "clash", "profiles"),
  ];

  let bestNodes = [];

  for (const d of dirs) {
    if (fsSync.existsSync(d)) {
      try {
        const files = fsSync.readdirSync(d);
        for (const f of files) {
          if (/\.(?:ya?ml|plain)$/i.test(f)) {
            try {
              const content = fsSync.readFileSync(path.join(d, f), "utf8");
              const parsed = parseSubscriptionContent(content);
              if (parsed.length > bestNodes.length) {
                bestNodes = parsed;
              }
            } catch {}
          }
        }
      } catch {}
    }
  }

  return bestNodes;
}

/**
 * 查找并返回本地最完整的原始 Clash Profile YAML 文本内容
 */
export function findLocalRawProfileContent() {
  const dirs = [
    path.join(os.homedir(), "AppData", "Roaming", "com.follow", "clash", "profiles"),
    path.join(os.homedir(), "AppData", "Roaming", "com.appshub", "XiyouYun", "profiles"),
    path.join(os.homedir(), "AppData", "Roaming", "Clash for Windows", "profiles"),
    path.join(os.homedir(), "AppData", "Roaming", "Clash Verge", "profiles"),
    path.join(os.homedir(), "AppData", "Roaming", "clash-verge", "profiles"),
    path.join(os.homedir(), "AppData", "Roaming", "clash-nyanpasu", "profiles"),
    path.join(os.homedir(), ".config", "clash", "profiles"),
  ];

  let bestContent = "";
  let bestNodeCount = 0;
  for (const d of dirs) {
    if (fsSync.existsSync(d)) {
      try {
        const files = fsSync.readdirSync(d);
        for (const f of files) {
          if (f.endsWith(".yaml") || f.endsWith(".yml") || f.endsWith(".plain")) {
            try {
              const content = fsSync.readFileSync(path.join(d, f), "utf8");
              const document = parseSubscriptionDocument(content);
              if (document.nodes.length > bestNodeCount) {
                bestContent = document.sourceText;
                bestNodeCount = document.nodes.length;
              }
            } catch {}
          }
        }
      } catch {}
    }
  }
  return bestContent;
}

export function extractSubscriptionUrlsFromPreferences(rawText) {
  try {
    const outer = JSON.parse(String(rawText || ""));
    const innerRaw = outer["flutter.config"];
    const inner = typeof innerRaw === "string" ? JSON.parse(innerRaw) : innerRaw;
    const profiles = [...(inner?.profiles || [])];
    const currentProfileId = String(inner?.currentProfileId || inner?.currentProfile || "");
    profiles.sort((a, b) => Number(String(b?.id || "") === currentProfileId) - Number(String(a?.id || "") === currentProfileId));
    const urls = profiles
      .map((profile) => String(profile?.url || "").trim())
      .filter((url) => /^https?:\/\//i.test(url));
    return [...new Set(urls)];
  } catch {
    return [];
  }
}

export function scanLocalSubscriptionUrls() {
  const files = [
    path.join(os.homedir(), "AppData", "Roaming", "com.appshub", "XiyouYun", "shared_preferences.json"),
    path.join(os.homedir(), "AppData", "Roaming", "com.follow", "clash", "shared_preferences.json"),
  ];
  const urls = [];
  for (const file of files) {
    try {
      urls.push(...extractSubscriptionUrlsFromPreferences(fsSync.readFileSync(file, "utf8")));
    } catch {}
  }
  return [...new Set(urls)];
}

/**
 * 解析单个自定义节点（支持 IP:Port:User:Pass、IP:Port 以及标准 URL 格式）
 */
export function parseSingleCustomNode(rawText, customName = "") {
  if (!rawText) return null;
  const text = String(rawText).trim();

  // 1. 如果是 URL 格式 (socks5://..., http://..., trojan://..., ss://...)
  if (/^[a-zA-Z0-9_-]+:\/\//.test(text)) {
    try {
      const url = new URL(text);
      const rawProtocol = url.protocol.replace(":", "").toLowerCase();
      const protocol = rawProtocol === "socks" ? "socks5" : rawProtocol;
      const server = cleanHost(url.hostname);
      const port = parseInt(url.port, 10) || (protocol === "http" ? 80 : 1080);
      const username = decodeURIComponent(url.username || "");
      const password = decodeURIComponent(url.password || "");
      const name = customName || decodeURIComponent(url.hash.replace(/^#/, "")) || `自定义节点 (${server}:${port})`;
      const country = identifyCountry(name);

      return {
        id: `custom-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        name,
        type: protocol,
        protocol: protocol.toUpperCase(),
        server,
        port,
        username,
        password,
        country: country.flag,
        region: country.region,
        udp: true,
        "skip-cert-verify": true,
        isCustomIsp: true,
        isSupported: true,
      };
    } catch {}
  }

  // 2. 如果是标准的 IP:Port:User:Pass 或 IP:Port
  const parts = text.split(":");
  if (parts.length >= 2) {
    const server = parts[0].trim();
    const port = parseInt(parts[1].trim(), 10);
    if (!server || isNaN(port) || port <= 0 || port > 65535) return null;

    const username = parts[2]?.trim() || "";
    const password = parts[3]?.trim() || "";
    const name = customName || `专属静态住宅 (${server}:${port})`;
    const country = identifyCountry(name);

    return {
      id: `custom-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      name,
      type: "socks5",
      protocol: "SOCKS5",
      server,
      port,
      username,
      password,
      country: country.flag,
      region: country.region,
      udp: true,
      "skip-cert-verify": true,
      isCustomIsp: true,
      isSupported: true,
    };
  }
  return null;
}

/**
 * 解析多个自定义单节点输入
 */
export function parseCustomNodesList(customNodesOrText) {
  const result = [];
  if (!customNodesOrText) return result;

  if (Array.isArray(customNodesOrText)) {
    for (const item of customNodesOrText) {
      if (!item) continue;
      if (typeof item === "object") {
        if (item.server && item.port) {
          const name = item.name || `自定义节点 (${item.server}:${item.port})`;
          const country = identifyCountry(name);
          result.push({
            id: item.id || `custom-${result.length + 1}`,
            name,
            type: item.type || "socks5",
            protocol: (item.type || "SOCKS5").toUpperCase(),
            server: item.server,
            port: Number(item.port),
            username: item.username || "",
            password: item.password || "",
            country: country.flag,
            region: country.region,
            udp: true,
            "skip-cert-verify": true,
            isCustomIsp: true,
            isSupported: true,
          });
        } else if (item.raw) {
          const parsed = parseSingleCustomNode(item.raw, item.name);
          if (parsed) result.push(parsed);
        }
      } else if (typeof item === "string") {
        const parsed = parseSingleCustomNode(item);
        if (parsed) result.push(parsed);
      }
    }
    return result;
  }

  const lines = String(customNodesOrText).split(/[\r\n,]+/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed) {
      const parsed = parseSingleCustomNode(trimmed);
      if (parsed) result.push(parsed);
    }
  }
  return result;
}

/**
 * 兼容旧版的单行住宅 ISP 解析
 */
export function parseCustomIspText(rawText) {
  const list = parseCustomNodesList(rawText);
  return list.length > 0 ? list[0] : null;
}

/**
 * 过滤无效的宣传/流量节点
 */
export function isValidWorkingNode(name) {
  if (!name) return false;
  const lower = name.toLowerCase();
  const invalidKeywords = [
    "流量", "到期", "官网", "网址", "重置", "通知", "群", "公告",
    "expire", "traffic", "reset", "channel", "group", "website"
  ];
  return !invalidKeywords.some((k) => lower.includes(k));
}

const URI_PROTOCOLS = new Set(["ss", "trojan", "vmess", "vless", "anytls", "tuic", "hysteria2", "hy2", "socks", "socks5"]);

function stripBom(value) {
  return String(value || "").replace(/^\uFEFF/, "").trim();
}

function decodeText(value) {
  try { return decodeURIComponent(String(value || "")); } catch { return String(value || ""); }
}

function decodeBase64(value) {
  const compact = String(value || "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!compact || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return "";
  const padded = compact + "=".repeat((4 - compact.length % 4) % 4);
  try { return Buffer.from(padded, "base64").toString("utf8").replace(/^\uFEFF/, ""); } catch { return ""; }
}

function booleanParam(value) {
  return /^(?:1|true|yes|on)$/i.test(String(value || ""));
}

function cleanHost(value) {
  return String(value || "").replace(/^\[|\]$/g, "");
}

function proxyNameFromUrl(url, fallback) {
  return decodeText(String(url.hash || "").replace(/^#/, "")) || fallback;
}

function applyTransport(proxy, url, { tlsDefault = false, sniField = "servername" } = {}) {
  const params = url.searchParams;
  const security = String(params.get("security") || "").toLowerCase();
  if (tlsDefault || security === "tls" || security === "reality" || booleanParam(params.get("tls"))) proxy.tls = true;
  const sni = params.get("sni") || params.get("servername") || params.get("peer");
  if (sni) proxy[sniField] = sni;
  if (booleanParam(params.get("allowInsecure") || params.get("insecure") || params.get("skip-cert-verify"))) proxy["skip-cert-verify"] = true;
  const fingerprint = params.get("fp") || params.get("client-fingerprint");
  if (fingerprint) proxy["client-fingerprint"] = fingerprint;
  const alpn = params.get("alpn");
  if (alpn) proxy.alpn = alpn.split(",").map((item) => item.trim()).filter(Boolean);

  const network = String(params.get("type") || params.get("network") || "").toLowerCase();
  if (network && network !== "tcp") proxy.network = network;
  if (network === "ws") {
    const ws = {};
    if (params.get("path")) ws.path = params.get("path");
    const host = params.get("host");
    if (host) ws.headers = { Host: host };
    if (Object.keys(ws).length) proxy["ws-opts"] = ws;
  } else if (network === "grpc") {
    const serviceName = params.get("serviceName") || params.get("service-name") || params.get("path");
    if (serviceName) proxy["grpc-opts"] = { "grpc-service-name": serviceName };
  }

  if (security === "reality") {
    const publicKey = params.get("pbk") || params.get("public-key");
    const shortId = params.get("sid") || params.get("short-id");
    proxy.tls = true;
    proxy["reality-opts"] = {
      ...(publicKey ? { "public-key": publicKey } : {}),
      ...(shortId ? { "short-id": shortId } : {}),
    };
  }
  return proxy;
}

function parseServerPort(authority, defaultPort = 443) {
  try {
    const url = new URL(`scheme://user@${authority}`);
    return { server: cleanHost(url.hostname), port: Number(url.port) || defaultPort };
  } catch {
    return null;
  }
}

function parseShadowsocksUri(line) {
  const raw = String(line).slice(5);
  const hashAt = raw.indexOf("#");
  const name = hashAt >= 0 ? decodeText(raw.slice(hashAt + 1)) : "Shadowsocks 节点";
  const beforeHash = hashAt >= 0 ? raw.slice(0, hashAt) : raw;
  const queryAt = beforeHash.indexOf("?");
  const main = queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash;
  const query = new URLSearchParams(queryAt >= 0 ? beforeHash.slice(queryAt + 1) : "");
  let userInfo = "";
  let authority = "";
  const at = main.lastIndexOf("@");
  if (at >= 0) {
    userInfo = main.slice(0, at);
    authority = main.slice(at + 1);
    if (!userInfo.includes(":")) userInfo = decodeBase64(userInfo);
  } else {
    const decoded = decodeBase64(main);
    const decodedAt = decoded.lastIndexOf("@");
    if (decodedAt < 0) return null;
    userInfo = decoded.slice(0, decodedAt);
    authority = decoded.slice(decodedAt + 1);
  }
  userInfo = decodeText(userInfo);
  const separator = userInfo.indexOf(":");
  const endpoint = parseServerPort(authority);
  if (separator <= 0 || !endpoint) return null;
  const proxy = {
    name,
    type: "ss",
    server: endpoint.server,
    port: endpoint.port,
    cipher: userInfo.slice(0, separator),
    password: userInfo.slice(separator + 1),
    udp: true,
  };
  const pluginText = query.get("plugin");
  if (pluginText) {
    const [plugin, ...options] = pluginText.split(";");
    proxy.plugin = plugin;
    proxy["plugin-opts"] = Object.fromEntries(options.map((item) => {
      const equalAt = item.indexOf("=");
      return equalAt >= 0 ? [item.slice(0, equalAt), item.slice(equalAt + 1)] : [item, true];
    }));
  }
  return proxy;
}

function parseVmessUri(line) {
  const jsonText = decodeBase64(String(line).slice(8));
  if (!jsonText) return null;
  const value = JSON.parse(jsonText);
  const proxy = {
    name: String(value.ps || value.add || "VMess 节点"),
    type: "vmess",
    server: cleanHost(value.add),
    port: Number(value.port) || 443,
    uuid: String(value.id || ""),
    alterId: Number(value.aid) || 0,
    cipher: String(value.scy || "auto"),
    udp: true,
  };
  const params = new URLSearchParams();
  if (value.tls) params.set("security", value.tls);
  if (value.sni) params.set("sni", value.sni);
  if (value.net) params.set("type", value.net);
  if (value.path) params.set("path", value.path);
  if (value.host) params.set("host", value.host);
  applyTransport(proxy, new URL(`scheme://host/?${params}`));
  return proxy;
}

function parseProxyUri(line) {
  const scheme = String(line).match(/^([a-zA-Z0-9_-]+):\/\//)?.[1]?.toLowerCase();
  if (!URI_PROTOCOLS.has(scheme)) return null;
  if (scheme === "ss") return parseShadowsocksUri(line);
  if (scheme === "vmess") return parseVmessUri(line);

  const url = new URL(line);
  const server = cleanHost(url.hostname);
  const port = Number(url.port) || 443;
  const username = decodeText(url.username);
  const password = decodeText(url.password);
  const normalizedType = scheme === "hy2" ? "hysteria2" : (scheme === "socks" ? "socks5" : scheme);
  const proxy = {
    name: proxyNameFromUrl(url, `${normalizedType.toUpperCase()} 节点`),
    type: normalizedType,
    server,
    port,
    udp: true,
  };

  if (normalizedType === "vless") {
    proxy.uuid = username;
    const flow = url.searchParams.get("flow");
    const encryption = url.searchParams.get("encryption");
    if (flow) proxy.flow = flow;
    if (encryption) proxy.encryption = encryption;
    applyTransport(proxy, url, { sniField: "servername" });
  } else if (normalizedType === "trojan") {
    proxy.password = password || username;
    applyTransport(proxy, url, { tlsDefault: true, sniField: "sni" });
  } else if (normalizedType === "hysteria2") {
    proxy.password = password || username;
    const obfs = url.searchParams.get("obfs");
    const obfsPassword = url.searchParams.get("obfs-password") || url.searchParams.get("obfsParam");
    if (obfs) proxy.obfs = obfs;
    if (obfsPassword) proxy["obfs-password"] = obfsPassword;
    applyTransport(proxy, url, { tlsDefault: true, sniField: "sni" });
  } else if (normalizedType === "tuic") {
    proxy.uuid = username;
    proxy.password = password;
    const congestion = url.searchParams.get("congestion_control") || url.searchParams.get("congestion-controller");
    const relayMode = url.searchParams.get("udp_relay_mode") || url.searchParams.get("udp-relay-mode");
    if (congestion) proxy["congestion-controller"] = congestion;
    if (relayMode) proxy["udp-relay-mode"] = relayMode;
    applyTransport(proxy, url, { tlsDefault: true, sniField: "sni" });
  } else if (normalizedType === "anytls") {
    proxy.password = password || username;
    applyTransport(proxy, url, { tlsDefault: true, sniField: "sni" });
  } else {
    proxy.username = username;
    proxy.password = password;
  }
  return proxy;
}

function normalizeProxyList(rawProxies) {
  const proxies = [];
  const usedNames = new Set();
  const counts = new Map();
  for (const raw of rawProxies || []) {
    if (!raw || typeof raw !== "object") continue;
    const proxy = { ...raw };
    const baseName = String(proxy.name || "").trim();
    const type = String(proxy.type || "").toLowerCase();
    const server = cleanHost(proxy.server);
    const port = Number(proxy.port);
    if (!baseName || !type || !server || !Number.isInteger(port) || port < 1 || port > 65535 || !isValidWorkingNode(baseName)) continue;
    let ordinal = (counts.get(baseName) || 0) + 1;
    counts.set(baseName, ordinal);
    let name = ordinal === 1 ? baseName : `${baseName} (${ordinal})`;
    while (usedNames.has(name)) {
      ordinal += 1;
      counts.set(baseName, ordinal);
      name = `${baseName} (${ordinal})`;
    }
    usedNames.add(name);
    proxies.push({ ...proxy, name, type, server, port });
  }
  return proxies;
}

function nodeMetadata(proxy) {
  const country = identifyCountry(proxy.name);
  const fingerprint = crypto.createHash("sha256")
    .update(`${proxy.type}\u0000${proxy.server}\u0000${proxy.port}\u0000${proxy.name}`)
    .digest("hex").slice(0, 16);
  return {
    id: `node-${fingerprint}`,
    name: proxy.name,
    type: proxy.type,
    protocol: proxy.type.toUpperCase(),
    server: proxy.server,
    port: proxy.port,
    country: country.flag,
    region: country.region,
    isSupported: country.isSupported,
    note: country.note || "",
  };
}

function createSubscriptionDocument(proxies, format) {
  const normalized = normalizeProxyList(proxies);
  if (normalized.length === 0) throw new Error("订阅响应中没有可用节点，可能已过期或只返回了套餐信息");
  return {
    format,
    nodes: normalized.map(nodeMetadata),
    proxies: normalized,
    sourceText: YAML.stringify({ proxies: normalized }, { lineWidth: 0 }),
  };
}

function parseUriProxyList(content) {
  let decoded = stripBom(content);
  if (!decoded.includes("://")) {
    const candidate = decodeBase64(decoded);
    if (candidate && candidate.includes("://")) decoded = candidate;
  }
  const proxies = [];
  for (const line of decoded.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
    try {
      const proxy = parseProxyUri(line);
      if (proxy) proxies.push(proxy);
    } catch {}
  }
  return proxies;
}

export function parseSubscriptionDocument(content) {
  const text = stripBom(content);
  if (!text) throw new Error("订阅响应为空");
  if (/^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(text) || /<form\b[^>]*(?:login|signin)/i.test(text)) {
    throw new Error("订阅地址返回了登录网页，而不是节点配置，请检查订阅是否过期或需要重新登录");
  }

  let yamlValue = null;
  try { yamlValue = YAML.parse(text); } catch {}
  if (yamlValue && typeof yamlValue === "object" && !Array.isArray(yamlValue)) {
    if (Array.isArray(yamlValue.proxies) && yamlValue.proxies.length > 0) {
      return createSubscriptionDocument(yamlValue.proxies, "clash-yaml");
    }
    if (yamlValue["proxy-providers"] && Object.keys(yamlValue["proxy-providers"]).length > 0) {
      throw new Error("当前订阅只包含远程 proxy-providers，请导入最终 Clash YAML");
    }
  }

  const proxies = parseUriProxyList(text);
  return createSubscriptionDocument(proxies, text.includes("://") ? "uri-list" : "base64-uri-list");
}

export function parseClashYamlProxies(yamlContent) {
  try {
    const text = stripBom(yamlContent);
    const value = YAML.parse(text);
    if (!value || !Array.isArray(value.proxies)) return [];
    return createSubscriptionDocument(value.proxies, "clash-yaml").nodes;
  } catch {
    return [];
  }
}

export function parseBase64Subscription(rawText) {
  try { return createSubscriptionDocument(parseUriProxyList(rawText), "base64-uri-list").nodes; } catch { return []; }
}

export function parseSubscriptionContent(content) {
  return parseSubscriptionDocument(content).nodes;
}

/**
 * 为节点打上质量标签（专线、家宽、高速等）并计算推荐权重
 */
export function tagAndScoreNode(node) {
  const name = String(node.name || "").toUpperCase();
  const tags = [];
  let score = 50;

  if (node.isCustomIsp) {
    tags.push("静态住宅");
    score += 1000;
  }
  if (name.includes("IPLC") || name.includes("IEPL") || name.includes("专线") || name.includes("DIRECT")) {
    tags.push("专线");
    score += 100;
  }
  if (name.includes("家宽") || name.includes("住宅") || name.includes("RESIDENTIAL") || name.includes("原生") || name.includes("ISP")) {
    tags.push("家宽/原生");
    score += 80;
  }
  if (name.includes("BGP") || name.includes("高速") || name.includes("HYPER") || name.includes("PRO")) {
    tags.push("高速");
    score += 40;
  }
  if (name.includes("0.1X") || name.includes("0.2X") || name.includes("0.5X")) {
    tags.push("低倍率");
  }

  if (node.region === "台湾" || node.region === "新加坡") score += 30;
  else if (node.region === "日本" || node.region === "美国") score += 20;

  return {
    ...node,
    tags: tags.length > 0 ? tags : ["标准节点"],
    score,
  };
}

/**
 * 智能筛选并优选 Top 5 节点 (排除不支持地区，跨地区分散挑选)
 */
export function pickRecommendedNodes(nodes, maxCount = 5) {
  const supported = nodes.filter((n) => n.isSupported !== false);
  const scored = supported.map((n) => tagAndScoreNode(n));

  scored.sort((a, b) => b.score - a.score);

  const picked = [];
  const pickedRegions = new Map();

  for (const n of scored) {
    if (n.isCustomIsp && picked.length < maxCount) {
      picked.push(n);
      pickedRegions.set(n.region, (pickedRegions.get(n.region) || 0) + 1);
    }
  }

  for (const n of scored) {
    if (picked.length >= maxCount) break;
    if (picked.some((p) => p.id === n.id)) continue;
    const countInRegion = pickedRegions.get(n.region) || 0;
    if (countInRegion === 0) {
      picked.push(n);
      pickedRegions.set(n.region, countInRegion + 1);
    }
  }

  for (const n of scored) {
    if (picked.length >= maxCount) break;
    if (!picked.some((p) => p.id === n.id)) {
      picked.push(n);
    }
  }

  const pickedIds = new Set(picked.map((p) => p.id));
  const recList = picked.map((n) => ({ ...n, recommended: true }));
  const otherList = scored
    .filter((n) => !pickedIds.has(n.id))
    .map((n) => ({ ...n, recommended: false }));

  return [...recList, ...otherList];
}

/**
 * 计算节点的唯一稳定身份指纹 (SHA-256 截断前 16 位)
 */
export function computeNodeFingerprint(node) {
  const proto = String(node?.protocol || node?.type || "").trim().toLowerCase();
  const name = String(node?.name || "").trim().toLowerCase();
  const server = String(node?.server || "").trim().toLowerCase();
  const port = Number(node?.port) || 0;
  const raw = `${proto}:${name}:${server}:${port}`;
  return crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

/**
 * 严格寻找新加坡 IEPL/专线 跳板节点 (找不到时返回 null，绝不偷偷替换为其他国家)
 */
export function selectSingaporeRelay(nodes = []) {
  const candidates = nodes.filter((node) => !node.isCustomIsp && node.isSupported !== false);
  return candidates.find((node) => /新加坡|SINGAPORE|\bSG\b/i.test(node.name || "") && /IEPL|IPLC|专线/i.test(node.name || ""))
    || candidates.find((node) => /新加坡|SINGAPORE|\bSG\b/i.test(node.name || ""))
    || null;
}

/**
 * 根据选中的节点构建独立端口通道表 (支持稳定端口复用)
 */
export function buildPlanFromSelectedNodes(selectedNodes = [], startPort = 7892, { relayNodeName = "", previousPlan = [], portPool = [] } = {}) {
  const availablePorts = [...new Set((portPool || []).map(Number).filter(Number.isInteger))];
  const allowedPorts = new Set(availablePorts);
  const prevPortByFp = new Map();
  for (const prev of previousPlan) {
    if (prev && prev.fingerprint && prev.port) {
      prevPortByFp.set(prev.fingerprint, Number(prev.port));
    }
  }

  const usedPorts = new Set();
  const usedProxyNames = new Map();

  // 1. 第一轮：已存在稳定指纹的节点优先复用原来的端口
  const portAssignments = new Array(selectedNodes.length).fill(0);
  for (let i = 0; i < selectedNodes.length; i++) {
    const node = selectedNodes[i];
    const fp = computeNodeFingerprint(node);
    if (prevPortByFp.has(fp)) {
      const p = prevPortByFp.get(fp);
      if (!usedPorts.has(p) && (allowedPorts.size === 0 || allowedPorts.has(p))) {
        portAssignments[i] = p;
        usedPorts.add(p);
      }
    }
  }

  // 2. 第二轮：新节点分配下一个空闲端口
  let candidatePort = startPort;
  for (let i = 0; i < selectedNodes.length; i++) {
    if (portAssignments[i] === 0) {
      if (availablePorts.length > 0) {
        candidatePort = availablePorts.find((port) => !usedPorts.has(port));
        if (!candidatePort) throw new Error("可用端口池数量不足，无法为全部节点建立独立通道");
      } else {
        while (usedPorts.has(candidatePort)) candidatePort++;
      }
      portAssignments[i] = candidatePort;
      usedPorts.add(candidatePort);
    }
  }

  // 3. 构建完整的 Egress Channel 对象
  return selectedNodes.map((n, idx) => {
    const listenerPort = portAssignments[idx];
    const isCustomIsp = Boolean(n.isCustomIsp);
    const fingerprint = computeNodeFingerprint(n);
    const baseName = String(n.name || `节点 ${listenerPort}`).trim();
    const duplicateIndex = (usedProxyNames.get(baseName) || 0) + 1;
    usedProxyNames.set(baseName, duplicateIndex);
    const uniqueName = duplicateIndex === 1 ? baseName : `${baseName} #${duplicateIndex}`;
    const proxyName = isCustomIsp ? `ABC · ${uniqueName}` : uniqueName;
    const remotePort = Number(n.port) || 0;

    return {
      id: `egress-${n.id || fingerprint || listenerPort}`,
      egressId: fingerprint,
      fingerprint,
      name: uniqueName,
      proxyName,
      protocol: n.protocol || String(n.type || "HTTP").toUpperCase(),
      country: n.country || "🌐",
      region: n.region || "其他地区",
      port: listenerPort,
      entryHost: n.server || "",
      entryPort: remotePort,
      relayNodeName: isCustomIsp ? relayNodeName : "",
      desc: isCustomIsp
        ? `${n.region || ""}住宅落地 · 经 ${relayNodeName || "未配置跳板"} 中转`
        : `${n.region || ""}${n.tags && n.tags.length ? ` (${n.tags.join("/")})` : "专线出口"}`,
      display: `[${n.protocol || "HTTP"}] ${n.country || "🌐"} ${uniqueName} [端口 ${listenerPort}]`,
      isCustomIsp,
      isSupported: true,
      sourceProxy: isCustomIsp ? {
        name: proxyName,
        type: String(n.type || "socks5").toLowerCase(),
        server: String(n.server || ""),
        port: remotePort,
        username: String(n.username || ""),
        password: String(n.password || ""),
        udp: Boolean(n.udp),
        "skip-cert-verify": Boolean(n["skip-cert-verify"]),
        "dialer-proxy": relayNodeName || undefined,
      } : null,
    };
  });
}

export function findActivatedEgress(node, egressPlan = []) {
  const nodeId = String(node?.id || "");
  const nodeName = String(node?.name || "");
  const fp = node ? computeNodeFingerprint(node) : "";
  return egressPlan.find((item) => Number(item?.port) > 0 && (
    (fp && (item.fingerprint === fp || item.egressId === fp))
    || (nodeId && (item.id === nodeId || item.id === `egress-${nodeId}`))
    || (nodeName && (item.name === nodeName || item.proxyName === nodeName))
  )) || null;
}

/**
 * 严格按照西游云 (FlClash) 现有格式生成覆写脚本
 */
export function createXiyouOverrideScript(egressPlan = []) {
  const customProxies = egressPlan.map((item) => item.sourceProxy).filter(Boolean);
  const listeners = egressPlan.map((item) => ({
    name: `abc-egress-${item.port}`,
    type: "mixed",
    port: Number(item.port),
    listen: "127.0.0.1",
    udp: false,
    proxy: item.proxyName,
    region: item.region || "",
  }));

  return `function main(config) {
  config.proxies = Array.isArray(config.proxies) ? config.proxies : [];
  config.listeners = Array.isArray(config.listeners) ? config.listeners : [];

  const customProxies = ${JSON.stringify(customProxies)};
  const desiredListeners = ${JSON.stringify(listeners)};
  const managedProxyNames = new Set(customProxies.map(proxy => proxy.name));

  // 1. 注入自定义代理；跳板不存在时不生成错误链路，后续 Listener 校验会明确失败。
  config.proxies = config.proxies.filter(proxy => !proxy || !managedProxyNames.has(proxy.name));
  const baseProxyNames = new Set(config.proxies.map(proxy => proxy && proxy.name).filter(Boolean));
  for (const proxy of customProxies) {
    if (proxy["dialer-proxy"] && !baseProxyNames.has(proxy["dialer-proxy"])) {
      continue;
    }
    config.proxies.push(proxy);
  }

  const availableProxyNames = new Set(config.proxies.map(proxy => proxy && proxy.name).filter(Boolean));

  // 2. 只替换本项目管理的 Listener，不触碰用户或西游云自己的 Listener。
  config.listeners = config.listeners.filter(listener => {
    const lName = String(listener && listener.name || "");
    return !lName.startsWith("abc-egress-");
  });

  // 3. 只允许精确名称绑定。绝不按地区或去数字模糊匹配，避免账号串线。
  for (const item of desiredListeners) {
    if (availableProxyNames.has(item.proxy)) {
      config.listeners.push({
        name: item.name,
        type: "mixed",
        port: Number(item.port),
        listen: "127.0.0.1",
        udp: false,
        proxy: item.proxy
      });
    }
  }

  return config;
}`;
}

/**
 * 纯函数：检查西游云配置中的脚本状态
 */
export function inspectXiyouPreferences(rawText) {
  try {
    const rawObj = JSON.parse(rawText || "{}");
    const flutterConfig = JSON.parse(rawObj["flutter.config"] || "{}");
    const scriptProps = flutterConfig.scriptProps || {};
    const scripts = Array.isArray(scriptProps.scripts) ? scriptProps.scripts : [];
    const currentId = scriptProps.currentId || null;
    const selectedScript = scripts.find((s) => s.id === currentId) || null;
    const activeScript = selectedScript?.id === "abc-multi-proxy-script" || selectedScript?.label === "Antigravity多端口并发代理脚本"
      ? selectedScript
      : scripts.find((s) => s.id === "abc-multi-proxy-script" || s.label === "Antigravity多端口并发代理脚本") || null;
    const content = activeScript?.content || activeScript?.code || "";
    const scriptHash = content ? crypto.createHash("sha256").update(content).digest("hex") : "";

    return {
      ok: true,
      currentId,
      scriptCount: scripts.length,
      hasAbcScript: Boolean(activeScript),
      isActive: Boolean(activeScript && activeScript.id === currentId),
      scriptHash,
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * 纯函数：将标准格式的脚本补丁写入西游云 JSON 文本中
 */
export function patchXiyouPreferences(rawText, scriptCode) {
  const rawObj = JSON.parse(rawText || "{}");
  const flutterConfig = JSON.parse(rawObj["flutter.config"] || "{}");

  const scriptId = "abc-multi-proxy-script";
  const scriptItem = {
    id: scriptId,
    label: "Antigravity多端口并发代理脚本",
    content: scriptCode,
    url: null,
  };

  if (!flutterConfig.scriptProps) {
    flutterConfig.scriptProps = { currentId: scriptId, scripts: [scriptItem] };
  } else {
    flutterConfig.scriptProps.currentId = scriptId;
    if (!Array.isArray(flutterConfig.scriptProps.scripts)) flutterConfig.scriptProps.scripts = [];
    const existingIdx = flutterConfig.scriptProps.scripts.findIndex((s) => s.id === scriptId || s.label === scriptItem.label);
    if (existingIdx >= 0) {
      flutterConfig.scriptProps.scripts[existingIdx] = scriptItem;
    } else {
      flutterConfig.scriptProps.scripts.push(scriptItem);
    }
  }

  rawObj["flutter.config"] = JSON.stringify(flutterConfig);
  return JSON.stringify(rawObj);
}

/**
 * 组装多端口分配表 (自动分配 7892, 7893, 7894, 7895...)
 */
export function buildMultiPortEgressPlan({ customIsp = null, customNodes = [], parsedNodes = [], startPort = 7892, previousPlan = [] } = {}) {
  const allCandidates = [];
  const customList = parseCustomNodesList(customNodes || customIsp);
  for (const cNode of customList) {
    allCandidates.push(cNode);
  }
  allCandidates.push(...parsedNodes);

  const recommendedNodes = pickRecommendedNodes(allCandidates, 5).filter((n) => n.recommended);
  const relay = selectSingaporeRelay(recommendedNodes);
  return buildPlanFromSelectedNodes(recommendedNodes, startPort, { relayNodeName: relay?.name || "", previousPlan });
}
