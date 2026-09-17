import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseDefaultModel,
  createActiveCodexConfig,
  createCodexApiAuth,
  createCodexProfile,
  createModelCatalog,
  createProxyConfig,
  extractProjectId,
  normalizeModels,
  parseQuotaPayload,
} from "../core.mjs";

test("proxy config stays loopback-only and enables safe routing defaults", () => {
  const config = createProxyConfig({
    port: 8317,
    authDir: "D:\\Data\\auths",
    clientKey: "client-secret",
    managementKey: "management-secret",
  });
  assert.match(config, /host: "127\.0\.0\.1"/);
  assert.match(config, /auth-dir: "D:\/Data\/auths"/);
  assert.match(config, /allow-remote: false/);
  assert.match(config, /session-affinity: true/);
  assert.match(config, /antigravity-credits: false/);
});

test("quota parser supports map-shaped Antigravity responses", () => {
  const models = parseQuotaPayload({
    models: {
      "gemini-3-flash": {
        displayName: "Gemini 3 Flash",
        quotaInfo: { remainingFraction: 0.73, resetTime: "2026-08-16T00:00:00Z" },
      },
    },
  });
  assert.deepEqual(models, [{
    id: "gemini-3-flash",
    displayName: "Gemini 3 Flash",
    remainingFraction: 0.73,
    resetTime: "2026-08-16T00:00:00Z",
  }]);
});

test("quota parser clamps fractions and supports array responses", () => {
  const models = parseQuotaPayload({
    models: [
      { name: "a", remainingFraction: 2 },
      { name: "b", quota_info: { remaining_fraction: -1 } },
    ],
  });
  assert.equal(models.find((model) => model.id === "a").remainingFraction, 1);
  assert.equal(models.find((model) => model.id === "b").remainingFraction, 0);
});

test("project id parser supports string and object loadCodeAssist responses", () => {
  assert.equal(extractProjectId({ cloudaicompanionProject: "project-a" }), "project-a");
  assert.equal(extractProjectId({ cloudaicompanionProject: { id: "project-b" } }), "project-b");
  assert.equal(extractProjectId({}), "");
});

test("models normalize, deduplicate and produce a Codex catalog", () => {
  const models = normalizeModels({ data: [
    { id: "gemini-3-flash", owned_by: "google" },
    { id: "gemini-3-flash" },
    { id: "claude-sonnet-4-5", display_name: "Claude Sonnet" },
  ] });
  assert.equal(models.length, 2);
  assert.equal(chooseDefaultModel(models), "gemini-3-flash");
  const catalog = createModelCatalog(models);
  assert.ok(catalog.models.length >= 2);
  assert.ok(catalog.models.some((m) => m.slug === "gpt-5.6-sol"));
  assert.equal(catalog.models[0].visibility, "list");
  assert.equal(catalog.models[0].apply_patch_tool_type, "freeform");
  assert.ok(catalog.models.every((model) => model.base_instructions?.length > 0));
  assert.ok(catalog.models.every((model) => model.supports_reasoning_summaries === false));
  assert.ok(catalog.models.every((model) => model.default_reasoning_level));
  assert.ok(catalog.models.every((model) => model.supported_reasoning_levels.length === 1));
  assert.ok(catalog.models.every((model) => model.input_modalities.includes("text")));
  assert.equal(catalog.models.find((model) => model.slug === "gemini-3-flash").display_name, "Gemini 3 Flash");
});

test("Codex profile uses Responses API and direct client token", () => {
  const profile = createCodexProfile({
    port: 8317,
    model: "gemini-3-flash",
    catalogPath: "D:\\Data\\models.json",
    bearerToken: "agc_test_token",
  });
  assert.match(profile, /model_provider = "antigravity_local"/);
  assert.match(profile, /base_url = "http:\/\/127\.0\.0\.1:8317\/v1"/);
  assert.match(profile, /name = "Codex API Service"/);
  assert.match(profile, /experimental_bearer_token = "agc_test_token"/);
  assert.match(profile, /wire_api = "responses"/);
  assert.match(profile, /requires_openai_auth = false/);
  assert.match(profile, /\[windows\]\nsandbox = "unelevated"/);
  assert.match(profile, /D:\/Data\/models\.json/);
});

test("Codex API Service auth uses API key mode without OAuth tokens", () => {
  const auth = JSON.parse(createCodexApiAuth("local-secret"));
  assert.deepEqual(auth, {
    auth_mode: "apikey",
    OPENAI_API_KEY: "codex-api-service",
  });
  assert.equal(auth.tokens, undefined);
});

test("active Codex config replaces only routing keys and preserves user settings", () => {
  const config = createActiveCodexConfig(`model = "gpt-official"
model_provider = "openai"
service_tier = "default"

[mcp_servers.demo]
command = "demo"

[model_providers.antigravity_local]
base_url = "http://old/v1"
experimental_bearer_token = "old"

[features]
apps = true

[windows]
sandbox = "elevated"
`, {
    port: 8317,
    model: "gemini-3-flash",
    catalogPath: "D:\\Data\\models.json",
    bearerToken: "agc_test_token",
  });

  assert.equal(config.match(/^model_provider\s*=/gm)?.length, 1);
  assert.equal(config.match(/^model\s*=/gm)?.length, 1);
  assert.match(config, /model = "gemini-3-flash"/);
  assert.match(config, /model_provider = "antigravity_local"/);
  assert.match(config, /\[model_providers\.antigravity_local\]/);
  assert.match(config, /experimental_bearer_token = "agc_test_token"/);
  assert.match(config, /requires_openai_auth = false/);
  assert.match(config, /\[mcp_servers\.demo\]\ncommand = "demo"/);
  assert.match(config, /service_tier = "default"/);
  assert.match(config, /\[features\]\napps = true/);
  assert.equal(config.match(/^\[windows\]$/gm)?.length, 1);
  assert.equal(config.match(/^sandbox\s*=/gm)?.length, 1);
  assert.match(config, /\[windows\]\nsandbox = "elevated"/);
  assert.doesNotMatch(config, /http:\/\/old/);
  assert.doesNotMatch(config, /openai_base_url/);
});

test("active Codex config adds the unelevated Windows fallback when absent", () => {
  const config = createActiveCodexConfig("service_tier = \"default\"\n", {
    port: 8317,
    model: "gemini-3-flash",
    catalogPath: "D:\\Data\\models.json",
    bearerToken: "local-secret",
  });

  assert.match(config, /\[windows\]\nsandbox = "unelevated"/);
});

test("fresh model selection prefers Gemini 3.7 Flash High", () => {
  const models = [
    { id: "gemini-3.1-pro-low" },
    { id: "gemini-3.7-flash-high" },
    { id: "claude-sonnet-4-6" },
  ];
  assert.equal(chooseDefaultModel(models), "gemini-3.7-flash-high");
  assert.equal(chooseDefaultModel(models, "claude-sonnet-4-6"), "claude-sonnet-4-6");
  assert.throws(() => chooseDefaultModel(models, "unavailable-model"), /所选模型不可用/);
});

test("routing edits preserve nested model choices and reuse an existing Windows table", () => {
  const config = createActiveCodexConfig('[profiles.other]\nmodel = "keep-other"\nmodel_provider = "other"\n\n[windows]\ncustom = true\n', {
    port: 8787, model: "gemini-3-flash", catalogPath: "models.json", bearerToken: "fixture",
  });
  assert.match(config, /^model_provider = "antigravity_local"/m);
  assert.match(config, /\[profiles\.other\]\nmodel = "keep-other"\nmodel_provider = "other"/);
  assert.equal(config.match(/^\[windows\]$/gm).length, 1);
  assert.match(config, /\[windows\]\n\nsandbox = "unelevated"\ncustom = true/);
});

test("routing edits leave multiline strings and arrays byte-for-byte intact", () => {
  const instructions = 'instructions = """\n[guide]\n[model_providers.antigravity_local]\nmodel = "inside the prompt"\n[windows]\nsandbox = "prompt only"\n"""\n';
  const customValues = "custom_values = [\n  '[literal]',\n  { value = \"[inline] and \\\"quoted\\\"\" },\n]\n";
  const literal = "notes = '''\n[other-table]\nmodel_provider = 'keep this example'\n'''\n";
  const source = `${instructions}${customValues}${literal}model = "original-model"\nmodel_provider = "openai"\n[features]\napps = true\n`;
  const config = createActiveCodexConfig(source, { port: 8787, model: "chosen", catalogPath: "models.json", bearerToken: "fixture" });
  assert.ok(config.includes(instructions));
  assert.ok(config.includes(customValues));
  assert.ok(config.includes(literal));
  assert.doesNotMatch(config, /model = "original-model"/);
  assert.match(config, /model = "chosen"/);
  assert.match(config, /\[features\]\napps = true/);
  assert.throws(() => createActiveCodexConfig('instructions = """unterminated', { port: 8787, model: "chosen", catalogPath: "models.json" }), /unterminated value/);
});

test("quoted managed table names and bracket comments are not duplicated", () => {
  const config = createActiveCodexConfig('["windows"] # keep [bracket comment]\nsandbox = "elevated"\n\n[model_providers . "antigravity_local"]\nbase_url = "old"\n', {
    port: 8787, model: "chosen", catalogPath: "models.json", bearerToken: "fixture",
  });
  assert.match(config, /\["windows"\] # keep \[bracket comment\]\nsandbox = "elevated"/);
  assert.doesNotMatch(config, /base_url = "old"/);
  assert.equal(config.match(/\[model_providers\.antigravity_local\]/g).length, 1);
  assert.doesNotMatch(config, /^\[windows\]$/m);
});
