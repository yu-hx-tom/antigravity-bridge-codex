import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { forwardV1Request } from "../server.mjs";
import { TelemetryCollector } from "../telemetry.mjs";

async function gatewayFixture(context, handler, options = {}) {
  const collector = new TelemetryCollector();
  const upstream = http.createServer((request, response) => {
    void (async () => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      await handler(request, response, Buffer.concat(chunks));
    })().catch((error) => response.destroy(error));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const gateway = http.createServer((request, response) => {
    void forwardV1Request(request, response, new URL(request.url, "http://localhost"), {
      proxyPort: upstream.address().port, collector, ...options,
    });
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  context.after(async () => {
    gateway.closeAllConnections();
    upstream.closeAllConnections();
    await Promise.all([gateway, upstream].map((server) => new Promise((resolve) => server.close(resolve))));
  });
  const base = `http://127.0.0.1:${gateway.address().port}`;
  return { collector, gateway, base, post: (pathname = "/v1/responses", body = {}) => fetch(`${base}${pathname}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(2000),
  }) };
}

function frame(payload, eol = "\n") {
  return `event: ${payload.type || "message"}${eol}data: ${JSON.stringify(payload)}${eol}${eol}`;
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await delay(5);
  }
  assert.ok(predicate(), "gateway did not settle");
}

test("gateway preserves split UTF-8/CRLF and only clears actual foreign reasoning fields", async (context) => {
  const literal = '你好😀 {"encrypted_content":"cpa-literal"}';
  const delta = { type: "response.output_text.delta", delta: literal };
  const reasoning = { type: "response.output_item.added", item: { type: "reasoning", encrypted_content: 'cpa-quote"\\你好' }, metadata: { encrypted_content: "cpa-preserve" } };
  const completed = { type: "response.completed", response: { status: "completed", usage: { output_tokens: 64 } } };
  const fixture = await gatewayFixture(context, async (_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const bytes = Buffer.from(frame(delta, "\r\n"));
    const split = bytes.indexOf(Buffer.from("你")) + 1;
    response.write(bytes.subarray(0, split));
    await delay(10);
    response.write(bytes.subarray(split, bytes.length - 1));
    await delay(10);
    response.write(bytes.subarray(bytes.length - 1));
    response.write(frame(reasoning, "\r\n"));
    response.write(': comment {"encrypted_content":"cpa-opaque"}\r\n\r\n');
    await delay(10);
    response.end(frame(completed, "\r\n"));
  });
  const text = await (await fixture.post()).text();
  const payloads = text.split("\n").filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5)));
  assert.equal(payloads[0].delta, literal);
  assert.equal(payloads[1].item.encrypted_content, null);
  assert.equal(payloads[1].metadata.encrypted_content, "cpa-preserve");
  assert.match(text, /: comment \{"encrypted_content":"cpa-opaque"\}/);
  await waitFor(() => fixture.collector.completedRequests === 1);
  assert.equal(fixture.collector.lastRecord.outputTokens, 64);
  assert.notEqual(fixture.collector.lastRecord.ttftMs, null);
  assert.ok(fixture.collector.lastRecord.generationMs > 0);
});

test("gateway buffers split usage, multiline SSE data, and tool-call deltas", async (context) => {
  const fixture = await gatewayFixture(context, async (_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write('data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"{\\\"path\\\":\\\"你好\\\"}"}}]}}]}\r\r');
    await delay(10);
    response.write('data: {"usage":\ndata: {"completion_');
    await delay(10);
    response.end('tokens":1234}}\n\ndata: [DONE]\n\n');
  });
  await (await fixture.post("/v1/chat/completions")).text();
  await waitFor(() => fixture.collector.completedRequests === 1);
  assert.equal(fixture.collector.lastRecord.outputTokens, 1234);
  assert.equal(fixture.collector.lastRecord.estimated, false);
  assert.notEqual(fixture.collector.lastRecord.ttftMs, null);
});

test("gateway marks failed, incomplete, error, and missing-terminal SSE as failures", async (context) => {
  const fixture = await gatewayFixture(context, (request, response) => {
    const type = new URL(request.url, "http://localhost").searchParams.get("type");
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(frame({ type, delta: "unfinished", response: { error: { message: "synthetic" } } }));
  });
  for (const type of ["response.failed", "response.incomplete", "error", "response.output_text.delta"]) {
    await (await fixture.post(`/v1/responses?type=${type}`)).text();
  }
  await waitFor(() => fixture.collector.failedRequests === 4);
  assert.equal(fixture.collector.completedRequests, 0);
});

test("non-stream Responses/Chat usage stays accurate without inventing TTFT or generation speed", async (context) => {
  const fixture = await gatewayFixture(context, (request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url.includes("incomplete")) {
      response.end(JSON.stringify({ status: "incomplete", usage: { output_tokens: 3 } }));
    } else if (request.url.includes("chat")) {
      response.end(JSON.stringify({ choices: [{ message: { content: "Hello" } }], usage: { completion_tokens: 7 } }));
    } else {
      response.end(JSON.stringify({ output: [{ content: [{ type: "output_text", text: "你好" }] }], usage: { output_tokens: 5 } }));
    }
  });
  await (await fixture.post()).text();
  await (await fixture.post("/v1/chat/completions")).text();
  await (await fixture.post("/v1/responses?incomplete")).text();
  await waitFor(() => fixture.collector.failedRequests === 1);
  assert.equal(fixture.collector.completedRequests, 2);
  assert.equal(fixture.collector.totalOutputTokens, 12);
  assert.equal(fixture.collector.lastRecord.ttftMs, null);
  assert.equal(fixture.collector.lastRecord.generationMs, 0);
  assert.equal(fixture.collector.lastRecord.tokensPerSec, null);
});

test("gateway forwards chunked requests without hop headers and preserves unknown models", async (context) => {
  const observed = [];
  const fixture = await gatewayFixture(context, (request, response, body) => {
    observed.push({ headers: request.headers, body: body.toString() });
    response.writeHead(200, { "Content-Type": "application/json", Connection: "keep-alive, X-Upstream-Hop", "X-Upstream-Hop": "remove" });
    response.end(JSON.stringify({ output: [], usage: { output_tokens: 0 } }));
  }, { defaultModel: "gemini-active" });
  const client = http.request(`${fixture.base}/v1/responses`, {
    method: "POST", headers: { "Content-Type": "application/json", Connection: "keep-alive, X-Client-Hop", "X-Client-Hop": "remove" },
  });
  const reply = once(client, "response");
  client.write('{ "model": ');
  client.end('"future-upstream-model" }');
  const [response] = await reply;
  response.resume();
  await once(response, "end");
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["x-upstream-hop"], undefined);
  assert.equal(observed[0].headers["transfer-encoding"], undefined);
  assert.equal(observed[0].headers["x-client-hop"], undefined);
  assert.equal(observed[0].body, '{ "model": "future-upstream-model" }');
  await (await fixture.post("/v1/responses", { model: "gpt-4o" })).text();
  assert.equal(JSON.parse(observed[1].body).model, "gemini-active");
});

test("gateway keeps encoded bodies intact and rejects oversized uploads without forwarding", async (context) => {
  const observed = [];
  const fixture = await gatewayFixture(context, (_request, response, body) => { observed.push(body); response.end("{}"); }, { maxBodyBytes: 100 });
  const compressed = gzipSync('{"model":"gpt-4o","input":"你好"}');
  const ok = await fetch(`${fixture.base}/v1/responses`, { method: "POST", headers: { "Content-Encoding": "gzip" }, body: compressed });
  await ok.text();
  assert.deepEqual(observed[0], compressed);
  const tooLarge = await fixture.post("/v1/responses", { input: "x".repeat(101) });
  assert.equal(tooLarge.status, 413);
  await tooLarge.text();
  assert.equal(observed.length, 1);
});

test("gateway aborts its upstream when the downstream disconnects", async (context) => {
  let upstreamClosed = false;
  const fixture = await gatewayFixture(context, (_request, response) => {
    response.once("close", () => { upstreamClosed = true; });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(frame({ type: "response.output_text.delta", delta: "partial" }));
  });
  const client = http.request(`${fixture.base}/v1/responses`, { method: "POST" });
  const reply = once(client, "response");
  client.end("{}");
  const [response] = await reply;
  await once(response, "data");
  response.destroy();
  await waitFor(() => upstreamClosed && fixture.collector.cancelledRequests === 1);
  assert.equal(fixture.collector.completedRequests, 0);
});

test("gateway closes truncated upstream responses promptly instead of leaving clients hung", async (context) => {
  const fixture = await gatewayFixture(context, async (_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(frame({ type: "response.output_text.delta", delta: "partial" }));
    await delay(10);
    response.destroy();
  });
  await assert.rejects(async () => (await fixture.post()).text(), (error) => error.name !== "TimeoutError");
  await waitFor(() => fixture.collector.failedRequests === 1);
  assert.equal(fixture.collector.cancelledRequests, 0);
});

test("gateway idle timeout returns 502 before headers and terminates stalled streams", async (context) => {
  const fixture = await gatewayFixture(context, (request, response) => {
    if (request.url.includes("started")) {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(": keepalive\n\n");
    }
  }, { idleTimeoutMs: 40 });
  const timeout = await fixture.post();
  assert.equal(timeout.status, 502);
  await timeout.text();
  await assert.rejects(async () => (await fixture.post("/v1/responses?started")).text(), (error) => error.name !== "TimeoutError");
  await waitFor(() => fixture.collector.failedRequests === 2);
});

test("gateway preserves backpressure and does not retain large non-stream bodies", async (context) => {
  const chunk = Buffer.alloc(64 * 1024, 65);
  const fixture = await gatewayFixture(context, async (_request, response) => {
    response.writeHead(200, { "Content-Type": "application/octet-stream" });
    for (let n = 0; n < 64; n++) if (!response.write(chunk)) await once(response, "drain");
    response.end();
  });
  let peakBuffered = 0;
  fixture.gateway.on("request", (_request, response) => {
    const write = response.write;
    response.write = function (...args) {
      const result = write.apply(this, args);
      peakBuffered = Math.max(peakBuffered, this.writableLength);
      return result;
    };
  });
  const response = await fixture.post();
  await delay(30);
  const body = Buffer.from(await response.arrayBuffer());
  assert.equal(body.length, 64 * chunk.length);
  assert.equal(body.every((byte) => byte === 65), true);
  assert.ok(peakBuffered < 1024 * 1024, `unbounded downstream buffering: ${peakBuffered}`);
  await waitFor(() => fixture.collector.completedRequests === 1);
  assert.equal(fixture.collector.lastRecord.outputText, undefined);
});
