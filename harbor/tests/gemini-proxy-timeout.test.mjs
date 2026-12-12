// The proxy's time limits, against a fake upstream on localhost (node --test harbor/tests/*.test.mjs).
// Held-out job A-copier (11 Dec 2026): one Gemini request got no answer at all and the run sat idle for 63 minutes.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";

// A fake Gemini: the first request of each path hangs (never answers); later ones answer at once.
// "/stall" sends headers and one chunk, then stops.
const seen = new Map();
const upstream = http.createServer((req, res) => {
  const n = (seen.get(req.url) ?? 0) + 1;
  seen.set(req.url, n);
  if (req.url.startsWith("/stall")) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: first\n\n"); // ...and nothing more
    return;
  }
  if (req.url.startsWith("/hang-always") || n === 1) return; // no headers, ever
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, attempt: n }));
});
await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
const LOG = join(tmpdir(), `gemini-proxy-timeout-${process.pid}.jsonl`);
process.env.GEMINI_PROXY_UPSTREAM = `http://127.0.0.1:${upstream.address().port}`;
process.env.GEMINI_PROXY_HEADERS_TIMEOUT_MS = "300";
process.env.GEMINI_PROXY_IDLE_TIMEOUT_MS = "400";
process.env.GEMINI_PROXY_LOG = LOG;
const { handle } = await import("../gemini-proxy.mjs?timeouts");
const proxy = http.createServer((req, res) => handle(req, res));
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${proxy.address().port}`;
after(() => {
  proxy.close();
  upstream.close();
  proxy.closeAllConnections?.();
  upstream.closeAllConnections?.();
});
const events = () => readFileSync(LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("no answer within the header time limit: the request is sent again and succeeds", async () => {
  const r = await fetch(`${base}/v1beta/models/x:streamGenerateContent`, { method: "POST", body: "{}" });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, attempt: 2 });
  const ev = events();
  assert.ok(ev.some((e) => e.event === "upstream_timeout" && e.attempt === 1));
  assert.ok(ev.some((e) => e.event === "recovered" && e.attempts === 2));
});

test("an upstream that never answers ends in a clear 504 after the retries, not in silence", { timeout: 20_000 }, async () => {
  const r = await fetch(`${base}/hang-always`, { method: "POST", body: "{}" });
  assert.equal(r.status, 504);
  assert.match(await r.text(), /no answer from Gemini/);
  assert.ok(events().some((e) => e.event === "upstream_timeout_gave_up"));
});

test("a response that stalls mid-stream is cut off, so the client sees an error", async () => {
  const r = await fetch(`${base}/stall`, { method: "POST", body: "{}" });
  assert.equal(r.status, 200);
  await assert.rejects(r.text());
  assert.ok(events().some((e) => e.event === "stream_idle_timeout"));
});

test("a network error (no server at the upstream) is retried with waits, then reported as 502", { timeout: 20_000 }, async () => {
  // Uses a second proxy copy pointed at a closed port; NET_RETRIES 1 keeps the test short (one 5 s wait).
  const { spawn } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const port = 18700 + (process.pid % 200);
  const child = spawn(process.execPath, [fileURLToPath(new URL("../gemini-proxy.mjs", import.meta.url))], {
    env: { ...process.env, GEMINI_PROXY_PORT: String(port), GEMINI_PROXY_UPSTREAM: "http://127.0.0.1:1", GEMINI_PROXY_NET_RETRIES: "1", GEMINI_PROXY_LOG: LOG },
    stdio: "ignore",
  });
  try {
    for (let i = 0; i < 50; i++) {
      try { await fetch(`http://127.0.0.1:${port}/x`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", body: "{}" });
    assert.equal(r.status, 502);
    assert.ok(events().some((e) => e.event === "upstream_error_retry" && e.attempt === 1));
  } finally {
    child.kill();
  }
});
