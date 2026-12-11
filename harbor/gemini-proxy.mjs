// Gemini free-tier pacing proxy for the Harbor runs (Node 22, built-ins only).
//
// Why: Gemini's free tier allows 15 requests and 250K tokens per minute. When a minute limit is hit, Gemini
// answers HTTP 429 "Quota exceeded for metric ... per minute", and Pi 1.8.0 files any error text containing
// "quota exceeded" under its NON-retryable patterns, so the whole session ends at the first 429
// (practice job A-practice-12, 11 Dec 2026). This proxy sits between Pi and Gemini in the task container:
//   * it starts at most MAX_PER_MIN requests in any 60 s window (stays under 15 RPM);
//   * on a 429 for a PER-MINUTE metric it waits the delay Gemini asks for and sends the same request again;
//   * a 429 for a per-DAY metric, and every other response, goes back to Pi unchanged (streamed as it arrives).
// It never changes a request or a response body. Pi is pointed at it with providers.google.baseUrl in
// ~/.pi/agent/models.json (written by harbor/pi_route_agent.py). Delegate children use the same file, so they
// share this proxy and its 60 s window. Every wait is logged as one JSON line (evidence for the write-up).
import http from "node:http";
import { appendFileSync } from "node:fs";
import { Readable } from "node:stream";

const PORT = Number(process.env.GEMINI_PROXY_PORT ?? 8787);
const UPSTREAM = process.env.GEMINI_PROXY_UPSTREAM ?? "https://generativelanguage.googleapis.com";
const LOG = process.env.GEMINI_PROXY_LOG ?? "/tmp/gemini-proxy.jsonl";
const MAX_PER_MIN = Number(process.env.GEMINI_PROXY_RPM ?? 14);
const MAX_RETRIES = 10;
const DROP_REQ = new Set(["host", "connection", "content-length", "accept-encoding", "transfer-encoding"]);
const DROP_RES = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

const log = (rec) => {
  try {
    appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), ...rec }) + "\n");
  } catch {}
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Rolling 60 s window of request starts, shared by all requests (one slot taken per upstream attempt).
const starts = [];
let gate = Promise.resolve();
function takeSlot() {
  const next = gate.then(async () => {
    for (;;) {
      const now = Date.now();
      while (starts.length && now - starts[0] >= 60_000) starts.shift();
      if (starts.length < MAX_PER_MIN) break;
      const waitMs = 60_000 - (now - starts[0]) + 50;
      log({ event: "pace_wait", wait_ms: waitMs, in_window: starts.length });
      await sleep(waitMs);
    }
    starts.push(Date.now());
  });
  gate = next.catch(() => {});
  return next;
}

// Exported for the unit test.
export function classify429(text) {
  if (/per.?day|PerDay/i.test(text)) return { retry: false, delayMs: 0 };
  const m = text.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/) ?? text.match(/retry in (\d+(?:\.\d+)?)\s*s/i);
  const delayMs = m ? Math.ceil(Number(m[1]) * 1000) + 1000 : 20_000;
  return { retry: true, delayMs: Math.min(Math.max(delayMs, 2000), 65_000) };
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

async function handle(req, res) {
  const body = await readBody(req);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!DROP_REQ.has(k.toLowerCase())) headers[k] = v;
  const url = UPSTREAM + req.url;
  const path = req.url.split("?")[0];
  for (let attempt = 0; ; attempt++) {
    await takeSlot();
    let up;
    try {
      up = await fetch(url, { method: req.method, headers, body: body.length ? body : undefined });
    } catch (err) {
      log({ event: "upstream_error", path, error: String(err).slice(0, 300) });
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: 502, message: `gemini-proxy: upstream fetch failed: ${err}` } }));
      return;
    }
    if (up.status === 429) {
      const text = await up.text();
      const c = classify429(text);
      if (c.retry && attempt < MAX_RETRIES) {
        log({ event: "retry_429", path, attempt: attempt + 1, wait_ms: c.delayMs, metric: (text.match(/metric: ([^,\s]+)/) ?? [])[1] ?? null });
        await sleep(c.delayMs);
        continue;
      }
      log({ event: "pass_429", path, attempt, per_day: !c.retry });
      res.writeHead(429, { "content-type": up.headers.get("content-type") ?? "application/json" });
      res.end(text);
      return;
    }
    const out = {};
    up.headers.forEach((v, k) => {
      if (!DROP_RES.has(k.toLowerCase())) out[k] = v;
    });
    res.writeHead(up.status, out);
    if (up.body) {
      // A stream that breaks mid-response (seen: "other side closed") must end this response, not the process.
      const body = Readable.fromWeb(up.body);
      body.on("error", (err) => {
        log({ event: "stream_error", path, error: String(err).slice(0, 300) });
        res.destroy(err);
      });
      res.on("close", () => body.destroy());
      body.pipe(res);
    } else res.end();
    if (attempt > 0) log({ event: "recovered", path, attempts: attempt + 1, status: up.status });
    return;
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  // Never die on one bad request: the first version crashed on a broken stream and Pi got ECONNREFUSED after.
  process.on("uncaughtException", (err) => log({ event: "uncaught", error: String(err?.stack ?? err).slice(0, 500) }));
  process.on("unhandledRejection", (err) => log({ event: "unhandled", error: String(err?.stack ?? err).slice(0, 500) }));
  http
    .createServer((req, res) => {
      handle(req, res).catch((err) => {
        log({ event: "proxy_error", error: String(err).slice(0, 300) });
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    })
    .listen(PORT, "127.0.0.1", () => log({ event: "listening", port: PORT, upstream: UPSTREAM, max_per_min: MAX_PER_MIN }));
}
