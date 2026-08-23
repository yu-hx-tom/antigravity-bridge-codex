import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { redactSensitive } from "../security.mjs";

test("logs redact passwords, tokens, OAuth credentials and proxy authentication", () => {
  const secrets = [
    "bearer-secret-123",
    "refresh-secret-456",
    "plain-password-789",
    "oauth-code-abc",
    "oauth-verifier-def",
    "proxy-user",
    "proxy-password",
    "cookie-session-secret",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123",
  ];
  const input = [
    "Authorization: Bearer bearer-secret-123",
    '{"refresh_token":"refresh-secret-456","password":"plain-password-789"}',
    "https://example.test/callback?code=oauth-code-abc&code_verifier=oauth-verifier-def",
    "socks5://proxy-user:proxy-password@127.0.0.1:1080",
    "Cookie: session=cookie-session-secret",
    secrets.at(-1),
  ].join("\n");
  const output = redactSensitive(input);
  for (const secret of secrets) assert.equal(output.includes(secret), false, `secret leaked: ${secret}`);
  assert.match(output, /\[redacted/);
});

test("all core child-process logs use the shared redactor and startup enforces the pinned digest", async () => {
  const root = path.resolve(import.meta.dirname, "..");
  const server = await fs.readFile(path.join(root, "server.mjs"), "utf8");
  const mihomo = await fs.readFile(path.join(root, "mihomo-core.mjs"), "utf8");
  assert.match(server, /redactSensitive as redact/);
  assert.match(server, /const compatibility = await inspectProxyCompatibility\(true\)/);
  assert.match(server, /if \(!compatibility\.compatible\)/);
  assert.match(mihomo, /message: redactSensitive\(message\)/);
});

test("release gate bundles pinned CLIProxyAPI and keeps the DPI matrix", async () => {
  const root = path.resolve(import.meta.dirname, "..");
  const [build, workflow, manifest, checklist] = await Promise.all([
    fs.readFile(path.join(root, "scripts", "build-exe.mjs"), "utf8"),
    fs.readFile(path.join(root, ".github", "workflows", "release.yml"), "utf8"),
    fs.readFile(path.join(root, "src", "app.manifest"), "utf8"),
    fs.readFile(path.join(root, "docs", "WINDOWS_DPI_ACCEPTANCE.md"), "utf8"),
  ]);
  assert.match(build, /bin["'], "cli-proxy-api\.exe/);
  assert.match(build, /provenance\.binarySha256 !== expectedSha256/);
  assert.doesNotMatch(workflow, /WINDOWS_SIGNING_CERTIFICATE/);
  assert.match(manifest, /PerMonitorV2, PerMonitor/);
  for (const scale of ["100%", "125%", "150%", "175%"]) assert.match(checklist, new RegExp(scale));
});
