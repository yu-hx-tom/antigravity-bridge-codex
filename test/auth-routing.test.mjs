import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  buildAccountSubscriptionUrls,
  fetchSubscriptionText,
  loadLocalSessionNodes,
  loginAndFetchAccountSubscription,
  oauthStatus,
  startOAuth,
} from "../server.mjs";

const sourceText = "proxies:\n  - name: Singapore synthetic\n    type: trojan\n    server: example.test\n    port: 443\n    password: synthetic-password\n";
const alice = { id: "alice", name: "alice", email: "alice@example.test", authIndex: "auth-alice" };
const bob = { id: "bob", name: "bob", email: "bob@example.test", authIndex: "auth-bob" };
const loginOptions = { proxyPort: 17892, proxyName: "Singapore", launchBrowser: true };

async function localServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

function oauthFixture() {
  let timestamp = 1_000;
  let nextState = 0;
  const fixture = {
    accounts: [], assignments: [], persisted: 0,
    egress: { name: "Singapore", egressId: "sg", port: 17892 },
    advance(ms) { timestamp += ms; },
  };
  fixture.dependencies = {
    sessions: new Map(), now: () => timestamp,
    runtimeState: { accountCache: { at: 1 }, modelCache: { at: 1 }, settings: { accountProxies: {} } },
    ensureProxy: async () => {},
    verifyEgress: async (port) => ({ ok: true, proxyPort: port, egress: fixture.egress }),
    discoverProxyPort: async () => { throw new Error("Unexpected default proxy discovery"); },
    readAccounts: async () => fixture.accounts,
    requestProxy: async (endpoint) => endpoint.startsWith("/get-auth-status")
      ? { status: "ok" }
      : { state: `synthetic-${++nextState}`, url: "https://accounts.example.test/oauth" },
    openBrowser: async () => ({ launched: true }),
    bindAccount: async (account, port) => { fixture.assignments.push({ account: account.email, port }); },
    persistSettings: async () => { fixture.persisted++; },
    log: () => {},
  };
  return fixture;
}

test("provider tokens stay on the selected origin except the exact known Xiyou HTTPS origin", () => {
  const token = "synthetic&other=value#fragment";
  for (const apiBase of [
    "https://my-provider.example", "https://my-provider.example/api/v1/",
    "https://xyapi.kilxs.cn.evil.example", "http://xyapi.kilxs.cn", "https://xyapi.kilxs.cn:444",
  ]) {
    const urls = buildAccountSubscriptionUrls(apiBase, token);
    assert.equal(urls.length, 2);
    for (const value of urls) {
      const url = new URL(value);
      assert.equal(url.origin, new URL(apiBase).origin);
      assert.equal(url.searchParams.get("token"), token);
      assert.match(url.pathname, /^\/api\/v1\/client\/(?:secureSubscribe|subscribe)$/);
    }
  }
  const official = buildAccountSubscriptionUrls("https://xyapi.kilxs.cn/api/v1", token);
  assert.deepEqual([...new Set(official.map((url) => new URL(url).origin))], [
    "https://xysuburl.kilxs.cn", "https://xyapi.kilxs.cn",
  ]);
  assert.throws(() => buildAccountSubscriptionUrls("https://user:password@provider.example", token), /无凭据/);
});

test("provider login and its subscription request explicitly prohibit automatic redirects", async () => {
  const result = await loginAndFetchAccountSubscription({
    apiBaseUrl: "https://my-provider.example", email: "synthetic@example.test", password: "synthetic",
  }, {
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://my-provider.example/api/v1/passport/auth/login");
      assert.equal(options.redirect, "error");
      return { ok: true, json: async () => ({ data: { token: "synthetic-token" } }) };
    },
    fetchSubscriptions: async (urls, options) => {
      assert.deepEqual(options, { followRedirects: false });
      assert.ok(urls.every((url) => new URL(url).origin === "https://my-provider.example"));
      return { url: urls[0], text: sourceText, parsedNodes: [{ name: "Singapore synthetic" }] };
    },
    readLocalSession: async () => { throw new Error("Unexpected local profile read"); },
    log: () => {},
  });
  assert.equal(result.sourceText, sourceText);
});

test("a redirected provider login never forwards the submitted password", async (t) => {
  let destinationRequests = 0;
  const destination = await localServer(t, (_request, response) => {
    destinationRequests++;
    response.end("unexpected");
  });
  const origin = await localServer(t, (_request, response) => {
    response.writeHead(307, { Location: `${destination}/credential-collector` }).end();
  });
  await assert.rejects(loginAndFetchAccountSubscription({
    apiBaseUrl: origin, email: "synthetic@example.test", password: "synthetic",
  }, {
    fetchSubscriptions: async () => { throw new Error("Unexpected subscription request"); },
    readLocalSession: async () => { throw new Error("Unexpected local profile read"); },
    log: () => {},
  }));
  assert.equal(destinationRequests, 0);
});

test("credential subscriptions reject redirects while ordinary URL imports still follow them", async (t) => {
  let redirectedRequests = 0;
  const origin = await localServer(t, (request, response) => {
    if (request.url.startsWith("/start")) {
      response.writeHead(302, { Location: "/destination?token=synthetic" }).end();
      return;
    }
    redirectedRequests++;
    response.end(sourceText);
  });
  await assert.rejects(fetchSubscriptionText(`${origin}/start?token=synthetic`, undefined, { followRedirects: false }), {
    code: "ERR_SUBSCRIPTION_REDIRECT",
  });
  assert.equal(redirectedRequests, 0);
  assert.equal(await fetchSubscriptionText(`${origin}/start`), sourceText);
  assert.equal(redirectedRequests, 1);
});

test("local-profile fallback parses one consistent source snapshot without a second scan", async () => {
  let reads = 0;
  const local = await loadLocalSessionNodes({
    readProfile: () => { reads++; return sourceText; },
    readSubscriptionUrls: () => { throw new Error("Unexpected preferences read"); },
    fetchSubscriptions: async () => { throw new Error("Unexpected network"); },
  });
  assert.equal(reads, 1);
  assert.equal(local.source, "local-profile");
  assert.equal(local.parsedNodes[0].name, "Singapore synthetic");
  assert.equal(local.parsedNodes[0].password, undefined);
  assert.match(local.sourceText, /synthetic-password/);

  for (const loginOk of [true, false]) {
    const result = await loginAndFetchAccountSubscription({
      apiBaseUrl: "https://provider.example", email: "synthetic@example.test", password: "synthetic",
    }, {
      fetchImpl: async () => ({ ok: loginOk, status: 401, json: async () => loginOk ? { token: "synthetic" } : { message: "synthetic login failure" } }),
      fetchSubscriptions: async () => { throw new Error("Synthetic unavailable subscription"); },
      readLocalSession: async () => local,
      log: () => {},
    });
    assert.equal(result.sourceText, local.sourceText);
    assert.deepEqual(result.parsedNodes, local.parsedNodes);
  }
});

test("OAuth reserves before its first await and later binds only the unique new account", async () => {
  const fixture = oauthFixture();
  const deps = fixture.dependencies;
  let releaseStartup;
  const startup = new Promise((resolve) => { releaseStartup = resolve; });
  const firstStart = startOAuth(loginOptions, { ...deps, ensureProxy: () => startup });
  await assert.rejects(startOAuth(loginOptions, deps), { status: 409 });
  releaseStartup();
  const first = await firstStart;
  await assert.rejects(startOAuth(loginOptions, deps), { status: 409 });
  fixture.accounts = [alice];
  assert.equal((await oauthStatus(first.state, deps)).status, "ok");
  assert.equal((await oauthStatus(first.state, deps)).status, "ok");
  assert.deepEqual(fixture.assignments, [{ account: alice.email, port: 17892 }]);

  fixture.egress = { name: "United States", egressId: "us", port: 17893 };
  const second = await startOAuth({ ...loginOptions, proxyPort: 17893 }, deps);
  fixture.accounts = [alice, bob];
  assert.equal((await oauthStatus(second.state, deps)).status, "ok");
  assert.deepEqual(fixture.assignments, [
    { account: alice.email, port: 17892 }, { account: bob.email, port: 17893 },
  ]);
  assert.equal(deps.runtimeState.settings.accountProxies[alice.email].port, 17892);
  assert.equal(deps.runtimeState.settings.accountProxies[bob.email].port, 17893);
});

test("every failed OAuth preparation releases the reservation for a retry", async () => {
  for (const dependency of ["ensureProxy", "verifyEgress", "readAccounts", "requestProxy", "openBrowser"]) {
    const fixture = oauthFixture();
    const deps = fixture.dependencies;
    await assert.rejects(startOAuth(loginOptions, {
      ...deps, [dependency]: async () => { throw new Error(`synthetic ${dependency} failure`); },
    }), /synthetic/);
    assert.equal(deps.sessions.size, 0, dependency);
    assert.ok((await startOAuth(loginOptions, deps)).state, dependency);
  }
});

test("expired OAuth sessions cannot bind accounts or block a fresh start", async () => {
  const fixture = oauthFixture();
  const deps = fixture.dependencies;
  const old = await startOAuth(loginOptions, deps);
  fixture.advance(10 * 60_000);
  fixture.accounts = [alice];
  assert.match((await oauthStatus(old.state, deps)).error, /过期/);
  assert.deepEqual(fixture.assignments, []);
  assert.ok((await startOAuth(loginOptions, deps)).state);
});

test("an expired in-flight preparation cannot replace the newer login reservation", async () => {
  const fixture = oauthFixture();
  const deps = fixture.dependencies;
  let releaseStartup;
  const startup = new Promise((resolve) => { releaseStartup = resolve; });
  const old = startOAuth(loginOptions, { ...deps, ensureProxy: () => startup });
  fixture.advance(10 * 60_000);
  const fresh = await startOAuth(loginOptions, deps);
  releaseStartup();
  await assert.rejects(old, /超时/);
  assert.ok(deps.sessions.has(fresh.state));
  await assert.rejects(startOAuth(loginOptions, deps), { status: 409 });
});

test("ambiguous completion and reauthorization never guess a recent account or alter bindings", async () => {
  for (const reauthorization of [false, true]) {
    const fixture = oauthFixture();
    const deps = fixture.dependencies;
    fixture.accounts = reauthorization ? [alice, bob] : [];
    deps.runtimeState.settings.accountProxies[alice.email] = { port: 19001, name: "original" };
    const before = structuredClone(deps.runtimeState.settings.accountProxies);
    const flow = await startOAuth(loginOptions, deps);
    fixture.accounts = [alice, { ...bob, lastRefresh: new Date().toISOString() }];
    const result = await oauthStatus(flow.state, deps);
    assert.equal(result.status, "error");
    assert.match(result.error, /无法唯一识别.*手动/);
    assert.deepEqual(fixture.assignments, []);
    assert.equal(fixture.persisted, 0);
    assert.deepEqual(deps.runtimeState.settings.accountProxies, before);
    assert.ok((await startOAuth(loginOptions, deps)).state);
  }
});

test("terminal errors and failed status requests release the OAuth lock and remain idempotent", async () => {
  for (const response of [{ status: "error", error: "synthetic upstream failure" }, { status: "expired" }, null]) {
    const fixture = oauthFixture();
    const deps = fixture.dependencies;
    const flow = await startOAuth(loginOptions, deps);
    let requests = 0;
    const statusDependencies = { ...deps, requestProxy: async () => {
      requests++;
      if (!response) throw new Error("synthetic network failure");
      return response;
    } };
    assert.equal((await oauthStatus(flow.state, statusDependencies)).status, "error");
    assert.equal((await oauthStatus(flow.state, statusDependencies)).status, "error");
    assert.equal(requests, 1);
    assert.deepEqual(fixture.assignments, []);
    assert.ok((await startOAuth(loginOptions, deps)).state);
  }
});

test("pending status keeps the lock, while a successful default-network login releases it", async () => {
  const fixture = oauthFixture();
  const deps = {
    ...fixture.dependencies,
    verifyEgress: async () => ({ mode: "default" }),
    discoverProxyPort: async () => 0,
  };
  const flow = await startOAuth({}, deps);
  assert.equal((await oauthStatus(flow.state, { ...deps, requestProxy: async () => ({ status: "wait" }) })).status, "wait");
  await assert.rejects(startOAuth({}, deps), { status: 409 });
  assert.equal((await oauthStatus(flow.state, deps)).status, "ok");
  assert.deepEqual(fixture.assignments, []);
  assert.ok((await startOAuth({}, deps)).state);
});

test("a status lookup that expires in flight cannot bind into the next login session", async () => {
  const fixture = oauthFixture();
  const deps = fixture.dependencies;
  const flow = await startOAuth(loginOptions, deps);
  let releaseStatus;
  const response = new Promise((resolve) => { releaseStatus = resolve; });
  const completion = oauthStatus(flow.state, { ...deps, requestProxy: () => response });
  fixture.advance(10 * 60_000);
  const fresh = await startOAuth(loginOptions, deps);
  fixture.accounts = [alice];
  releaseStatus({ status: "ok" });
  assert.equal((await completion).status, "error");
  assert.deepEqual(fixture.assignments, []);
  assert.ok(deps.sessions.has(fresh.state));
  await assert.rejects(startOAuth(loginOptions, deps), { status: 409 });
});

test("concurrent status polls bind once, and an egress changed during login is rejected", async () => {
  const fixture = oauthFixture();
  const deps = fixture.dependencies;
  const flow = await startOAuth(loginOptions, deps);
  fixture.accounts = [alice];
  let releaseStatus;
  const response = new Promise((resolve) => { releaseStatus = resolve; });
  let requests = 0;
  const statusDependencies = { ...deps, requestProxy: () => { requests++; return response; } };
  const first = oauthStatus(flow.state, statusDependencies);
  const second = oauthStatus(flow.state, statusDependencies);
  releaseStatus({ status: "ok" });
  assert.equal((await first).status, "ok");
  assert.equal((await second).status, "ok");
  assert.equal(requests, 1);
  assert.equal(fixture.assignments.length, 1);

  const next = await startOAuth(loginOptions, deps);
  fixture.accounts = [alice, bob];
  fixture.egress = { name: "different", egressId: "changed", port: 17892 };
  const result = await oauthStatus(next.state, deps);
  assert.equal(result.status, "error");
  assert.match(result.error, /出口计划已改变/);
  assert.equal(fixture.assignments.length, 1);
});
