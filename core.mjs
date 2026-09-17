import path from "node:path";
import { modelCapabilities, sanitizeToolSchema, THOUGHT_SIGNATURE_SENTINEL } from "./protocol.mjs";

export { sanitizeToolSchema, THOUGHT_SIGNATURE_SENTINEL };

export const COMMON_MODEL_ALIASES = [
  { id: "gpt-5.6-sol", displayName: "GPT-5.6 Sol" },
  { id: "gpt-5.5", displayName: "GPT-5.5" },
  { id: "gpt-5.6-luna", displayName: "GPT-5.6 Luna" },
  { id: "gpt-5.6-terra", displayName: "GPT-5.6 Terra" },
  { id: "codex-auto-review", displayName: "Codex Auto Review" },
  { id: "gpt-4o", displayName: "GPT-4o" },
  { id: "qwen3.7-plus", displayName: "Qwen 3.7 Plus" },
  { id: "qwen3-coder-plus", displayName: "Qwen 3 Coder Plus" },
  { id: "deepseek-v4-pro", displayName: "DeepSeek V4 Pro" },
];

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function numberOrNull(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function toPortablePath(value) {
  return path.resolve(value).replaceAll("\\", "/");
}

export function tomlString(value) {
  return JSON.stringify(String(value));
}

export function createProxyConfig({ port, authDir, clientKey, managementKey, defaultModel = "gemini-3.7-flash-high" }) {
  const modelMappings = COMMON_MODEL_ALIASES
    .map((alias) => `  - from: "${alias.id}"\n    to: "${defaultModel}"`)
    .join("\n");

  return `host: "127.0.0.1"
port: ${port}

tls:
  enable: false
  cert: ""
  key: ""

remote-management:
  allow-remote: false
  secret-key: "${managementKey}"
  disable-control-panel: true

auth-dir: "${toPortablePath(authDir)}"

api-keys:
  - "${clientKey}"

debug: false
logging-to-file: true
logs-max-total-size-mb: 20
usage-statistics-enabled: false
request-retry: 3
max-retry-interval: 15
disable-image-generation: "chat"

quota-exceeded:
  switch-project: true
  switch-preview-model: true
  antigravity-credits: false

routing:
  strategy: "round-robin"
  session-affinity: true
  session-affinity-ttl: "1h"

model-mapping:
${modelMappings}

ws-auth: true
tcp-keepalive: true
tcp-keepalive-interval: 10

streaming:
  keepalive-seconds: 5
  bootstrap-retries: 3
`;
}

export function normalizeModels(payload) {
  const source = Array.isArray(payload) ? payload : payload?.data;
  if (!Array.isArray(source)) return [];

  const seen = new Set();
  return source
    .map((item) => {
      const id = cleanText(typeof item === "string" ? item : item?.id || item?.name);
      if (!id || seen.has(id)) return null;
      seen.add(id);
      return {
        id,
        displayName: cleanText(item?.display_name || item?.displayName) || id,
        ownedBy: cleanText(item?.owned_by || item?.ownedBy) || "antigravity",
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id, "en"));
}

export function parseQuotaPayload(payload) {
  const rawModels = payload?.models ?? payload?.availableModels ?? payload?.available_models ?? [];
  const entries = Array.isArray(rawModels)
    ? rawModels.map((item, index) => [item?.name || item?.id || String(index), item])
    : Object.entries(rawModels || {});

  const models = entries.map(([key, raw]) => {
    const item = raw && typeof raw === "object" ? raw : {};
    const quota = item.quotaInfo || item.quota_info || item.quota || {};
    const remaining = numberOrNull(
      quota.remainingFraction ?? quota.remaining_fraction ?? item.remainingFraction ?? item.remaining_fraction,
    );
    const resetTime = cleanText(
      quota.resetTime ?? quota.reset_time ?? item.resetTime ?? item.reset_time,
    );
    return {
      id: cleanText(item.name || item.id || key) || key,
      displayName: cleanText(item.displayName || item.display_name) || cleanText(item.name || key),
      remainingFraction: remaining === null ? null : Math.max(0, Math.min(1, remaining)),
      resetTime: resetTime || null,
    };
  });

  return models
    .filter((model) => model.id)
    .sort((a, b) => {
      if (a.remainingFraction === null && b.remainingFraction !== null) return 1;
      if (a.remainingFraction !== null && b.remainingFraction === null) return -1;
      return a.id.localeCompare(b.id, "en");
    });
}

export function extractProjectId(payload) {
  const value = payload?.cloudaicompanionProject ?? payload?.cloudAiCompanionProject ?? null;
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  return cleanText(value.id || value.name || value.projectId || value.project_id);
}

function contextWindowFor(modelId) {
  return modelCapabilities(modelId).contextWindow;
}

function displayNameFor(modelId) {
  const words = String(modelId).split("-").map((word) => {
    if (/^gpt$/i.test(word)) return "GPT";
    if (/^oss$/i.test(word)) return "OSS";
    if (/^\d+(?:\.\d+)*$/.test(word) || /^\d+b$/i.test(word)) return word.toUpperCase();
    return word ? `${word[0].toUpperCase()}${word.slice(1)}` : word;
  });
  return words.join(" ");
}

function reasoningFor(modelId) {
  if (/extra-low|flash-lite|\blite\b/i.test(modelId)) return "low";
  if (/(?:^|-)low(?:-|$)/i.test(modelId)) return "low";
  if (/medium/i.test(modelId)) return "medium";
  if (/high|thinking|(?:^|-)pro(?:-|$)|opus/i.test(modelId)) return "high";
  return "medium";
}

const REASONING_DESCRIPTIONS = {
  low: "Fast responses with lighter reasoning",
  medium: "Balanced reasoning for everyday coding tasks",
  high: "Greater reasoning depth for complex coding tasks",
};

export function createModelCatalog(models) {
  const combined = [...models];
  const existingIds = new Set(models.map((m) => m.id));
  for (const alias of COMMON_MODEL_ALIASES) {
    if (!existingIds.has(alias.id)) {
      combined.push(alias);
      existingIds.add(alias.id);
    }
  }

  return {
    models: combined.map((model, index) => {
      const contextWindow = contextWindowFor(model.id);
      const reasoning = reasoningFor(model.id);
      const capabilities = modelCapabilities(model.id);
      return {
        slug: model.id,
        display_name: model.displayName && model.displayName !== model.id
          ? model.displayName
          : displayNameFor(model.id),
        description: "Antigravity via local CLIProxyAPI",
        default_reasoning_level: reasoning,
        supported_reasoning_levels: [{
          effort: reasoning,
          description: REASONING_DESCRIPTIONS[reasoning],
        }],
        shell_type: "shell_command",
        visibility: "list",
        supported_in_api: true,
        priority: index,
        additional_speed_tiers: [],
        service_tiers: [],
        availability_nux: null,
        upgrade: null,
        base_instructions: "You are Codex, a coding agent. Work with the user in the current workspace, follow instructions carefully, use tools when needed, and report results concisely.",
        model_messages: null,
        default_reasoning_summary: "none",
        supports_reasoning_summaries: false,
        support_verbosity: false,
        default_verbosity: null,
        apply_patch_tool_type: "freeform",
        web_search_tool_type: "text_and_image",
        truncation_policy: { mode: "tokens", limit: 10_000 },
        supports_parallel_tool_calls: capabilities.parallelTools,
        supports_image_detail_original: capabilities.imageInput,
        context_window: contextWindow,
        max_context_window: contextWindow,
        effective_context_window_percent: 95,
        comp_hash: `antigravity-${model.id}`,
        experimental_supported_tools: [],
        input_modalities: capabilities.imageInput ? ["text", "image"] : ["text"],
        supports_search_tool: false,
        use_responses_lite: false,
      };
    }),
  };
}

export function createCodexApiAuth() {
  return `${JSON.stringify({
    auth_mode: "apikey",
    OPENAI_API_KEY: "codex-api-service",
  }, null, 2)}\n`;
}

function codexProvider({ port, bearerToken, tokenCommandPath }) {
  const provider = [
    'name = "Codex API Service"',
    `base_url = "http://127.0.0.1:${port}/v1"`,
  ];
  if (bearerToken) {
    provider.push(`experimental_bearer_token = ${tomlString(bearerToken)}`);
  } else if (tokenCommandPath) {
    provider.push(`experimental_bearer_token_command = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ${tomlString(toPortablePath(tokenCommandPath))}]`);
  }
  provider.push(
    'wire_api = "responses"',
    "requires_openai_auth = false",
    "request_max_retries = 2",
    "stream_max_retries = 1",
    "stream_idle_timeout_ms = 300000",
    "supports_websockets = false",
  );
  return provider.join("\n");
}

export function createCodexProfile({ port, model, catalogPath, bearerToken, tokenCommandPath }) {
  return `model_provider = "antigravity_local"
model = ${tomlString(model)}
model_catalog_json = ${tomlString(toPortablePath(catalogPath))}

[windows]
sandbox = "unelevated"

[model_providers.antigravity_local]
${codexProvider({ port, bearerToken, tokenCommandPath })}
`;
}

// Locate complete TOML statements without reserializing the user's comments or values.
// Brackets inside strings/arrays are not table headers.
function tomlStatements(text) {
  const statements = [];
  let offset = 0;
  let start = null;
  let quote = "";
  let depth = 0;
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) || []) {
    if (start === null && line.trim() && !line.trimStart().startsWith("#")) start = offset;
    for (let index = 0; index < line.length; index++) {
      const char = line[index];
      if (quote) {
        if (quote.startsWith('"') && char === "\\") { index++; continue; }
        if (line.startsWith(quote, index)) {
          const width = quote.length;
          index += width - 1;
          if (width === 3) {
            while (line[index + 1] === char) index++;
          }
          quote = "";
        }
      } else if (char === "#") {
        break;
      } else if (char === '"' || char === "'") {
        quote = line.startsWith(char.repeat(3), index) ? char.repeat(3) : char;
        index += quote.length - 1;
      } else if (char === "[" || char === "{") {
        depth++;
      } else if (char === "]" || char === "}") {
        if (--depth < 0) throw new Error("Codex TOML contains an unbalanced value");
      }
    }
    offset += line.length;
    if (quote.length === 1) throw new Error("Codex TOML contains an unterminated string");
    if (!quote && depth === 0 && start !== null) {
      statements.push({ start, end: offset, text: text.slice(start, offset) });
      start = null;
    }
  }
  if (quote || depth !== 0) throw new Error("Codex TOML contains an unterminated value");
  return statements;
}

export function createActiveCodexConfig(originalToml, { port, model, catalogPath, bearerToken, tokenCommandPath }) {
  const providerBlock = `[model_providers.antigravity_local]
${codexProvider({ port, bearerToken, tokenCommandPath })}`;

  let text = String(originalToml || "").replace(/\r\n/g, "\n");
  const values = {
    model_provider: "antigravity_local",
    model,
    model_catalog_json: toPortablePath(catalogPath),
  };
  const statements = tomlStatements(text);
  const edits = [];
  const assigned = new Set();
  let section = "";
  let providerStart = null;
  let windowsHeader = null;
  let hasSandbox = false;
  for (const statement of statements) {
    if (statement.text.trimStart().startsWith("[")) {
      if (providerStart !== null) {
        edits.push({ start: providerStart, end: statement.start, value: "" });
        providerStart = null;
      }
      const header = statement.text.match(/^[ \t]*\[([^\n]+?)\][ \t]*(?:#.*)?\n?$/)?.[1];
      section = header?.split(".").map(key => key.trim().replace(/^(["'])(.*)\1$/, "$2")).join(".") || "other";
      if (section === "model_providers.antigravity_local") providerStart = statement.start;
      if (section === "windows") windowsHeader = statement;
      continue;
    }
    if (!section) {
      const key = statement.text.match(/^[ \t]*(?:["']?)(model_provider|model|model_catalog_json)(?:["']?)[ \t]*=/)?.[1];
      if (key) {
        if (assigned.has(key)) throw new Error(`Codex TOML contains a duplicate routing key: ${key}`);
        edits.push({ start: statement.start, end: statement.end, value: `${key} = ${tomlString(values[key])}\n` });
        assigned.add(key);
      }
    }
    if (section === "windows" && /^[ \t]*["']?sandbox["']?[ \t]*=/.test(statement.text)) hasSandbox = true;
  }
  if (providerStart !== null) edits.push({ start: providerStart, end: text.length, value: "" });
  if (windowsHeader && !hasSandbox) {
    edits.push({ start: windowsHeader.end, end: windowsHeader.end, value: '\nsandbox = "unelevated"\n' });
  }
  for (const edit of edits.sort((a, b) => b.start - a.start || b.end - a.end)) {
    text = text.slice(0, edit.start) + edit.value + text.slice(edit.end);
  }
  const missing = Object.entries(values).filter(([key]) => !assigned.has(key))
    .map(([key, value]) => `${key} = ${tomlString(value)}\n`).join("");
  text = `${missing}${text.trimEnd()}\n\n${providerBlock}\n`;
  if (!windowsHeader) text += '\n[windows]\nsandbox = "unelevated"\n';

  return `${text.trim()}\n`;
}

export function chooseDefaultModel(models, requestedModel = "") {
  const requested = cleanText(requestedModel);
  if (requested) {
    const selected = models.find((model) => model.id === requested);
    if (!selected) throw new Error(`所选模型不可用：${requested}`);
    return selected.id;
  }
  const preferred = [
    "gemini-3.7-flash-high",
    "gemini-3.7-flash",
    "gemini-3.6-flash-high",
    "gemini-3.6-flash",
    "gemini-3-flash",
    "gemini-3.1-pro-low",
    "claude-sonnet-4-6",
    "claude-opus-4-6-thinking",
  ];
  for (const candidate of preferred) {
    const matched = models.find((model) => model.id.toLowerCase() === candidate);
    if (matched) return matched.id;
  }
  return models[0]?.id || "gemini-3.7-flash-high";
}

export function isAntigravityAccount(account) {
  return /@(?:gmail\.com|googlemail\.com)$/i.test(account?.email || account?.name || "")
    || Boolean(account?.tokens?.refresh_token)
    || Boolean(account?.tokens?.id_token)
    || Boolean(account?.oauth);
}
