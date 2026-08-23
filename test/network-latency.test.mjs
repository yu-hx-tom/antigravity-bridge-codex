import test from "node:test";
import assert from "node:assert/strict";
import { CANDIDATE_DELAY_URL, parseXiyouControllerConfig } from "../server.mjs";
import { parseXiyouPreferences } from "../xiyou-runtime.mjs";

test("Xiyou controller address can be recovered from a profile config", () => {
  assert.deepEqual(
    parseXiyouControllerConfig("external-controller: '127.0.0.1:9090'\nsecret: ''\n"),
    { baseUrl: "http://127.0.0.1:9090", secret: "" },
  );
  assert.equal(parseXiyouControllerConfig('external-controller: ""\n'), null);
});

test("candidate node delay uses the same g.cn URLTest target as Xiyou", () => {
  assert.equal(CANDIDATE_DELAY_URL, "https://g.cn/generate_204");
});

test("Xiyou controller address can be recovered from shared preferences", () => {
  const raw = JSON.stringify({
    "flutter.config": JSON.stringify({
      currentProfileId: "profile-a",
      patchClashConfig: {
        "external-controller": "0.0.0.0:9090",
        secret: "local-test-secret",
      },
      profiles: [{ id: "profile-a", label: "Test" }],
    }),
  });
  const parsed = parseXiyouPreferences(raw);
  assert.equal(parsed.controller.baseUrl, "http://127.0.0.1:9090");
  assert.equal(parsed.controller.secret, "local-test-secret");
  assert.equal(parsed.currentProfileId, "profile-a");
});
