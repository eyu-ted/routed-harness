// Free-tier pacing proxy for the Harbor runs (Node 22, built-ins only). Named after its first use, Gemini; since the
// held-out B run (11 Dec 2026) a second copy also sits in front of NVIDIA (GEMINI_PROXY_UPSTREAM=
// https://integrate.api.nvidia.com, port 47188): B lost 3 of 5 tasks to NVIDIA "429 Too Many Requests" (Pi gives up
// after a few retries), 1 to a request that hung for 2 h 45 min and 1 to a DNS failure. Both providers now get the
// same treatment: rate-limit 429s are waited out, hung requests are cut off, network errors are retried; any other
// answer (e.g. 503 "high demand") goes to Pi unchanged, as it did for configuration A.
//
// Why: Gemini's free tier allows 15 requests and 250K tokens per minute. When a minute limit is hit, Gemini
// answers HTTP 429 "Quota exceeded for metric ... per minute", and Pi 1.8.0 files any error text containing
// "quota exceeded" under its NON-retryable patterns, so the whole session ends at the first 429
// (practice job A-practice-12, 11 Dec 2026). This proxy sits between Pi and Gemini in the task container:
//   * it starts at most MAX_PER_MIN requests in any 60 s window (stays under 15 RPM);
//   * on a 429 for a PER-MINUTE metric it waits the delay Gemini asks for and sends the same request again;
//   * a 429 for a per-DAY metric, and every other response, goes back to Pi unchanged (streamed as it arrives);
//   * an upstream that sends no response headers within HEADERS_TIMEOUT_MS is aborted and the request sent again
//     (held-out job A-copier, 11 Dec 2026: one request got no answer at all and the run sat idle for 63 minutes,
//     because neither this proxy nor Pi had a time limit); a response body that stalls for IDLE_TIMEOUT_MS is cut
//     off, so Pi sees an error instead of waiting forever.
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
const NET_RETRIES = Number(process.env.GEMINI_PROXY_NET_RETRIES ?? 6); // 5+10+20+40+60+60 s
const HEADERS_TIMEOUT_MS = Number(process.env.GEMINI_PROXY_HEADERS_TIMEOUT_MS ?? 120_000);
const IDLE_TIMEOUT_MS = Number(process.env.GEMINI_PROXY_IDLE_TIMEOUT_MS ?? 180_000);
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

// Exported for the unit test. Gemini says how long to wait (retryDelay); NVIDIA's 429 says nothing
// ({"status":429,"title":"Too Many Requests"}), so then: a Retry-After header, else 10 s, 20 s, 40 s, then 60 s.
export function classify429(text, attempt = 0, retryAfter = null) {
  if (/per.?day|PerDay/i.test(text)) return { retry: false, delayMs: 0 };
  const m = text.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/) ?? text.match(/retry in (\d+(?:\.\d+)?)\s*s/i);
  const header = retryAfter !== null && /^\d+(\.\d+)?$/.test(String(retryAfter).trim()) ? Number(retryAfter) : null;
  const delayMs = m
    ? Math.ceil(Number(m[1]) * 1000) + 1000
    : header !== null
      ? Math.ceil(header * 1000) + 1000
      : Math.min(10_000 * 2 ** attempt, 60_000);
  return { retry: true, delayMs: Math.min(Math.max(delayMs, 2000), 65_000) };
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

export async function handle(req, res) {
  const body = await readBody(req);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!DROP_REQ.has(k.toLowerCase())) headers[k] = v;
  const url = UPSTREAM + req.url;
  const path = req.url.split("?")[0];
  for (let attempt = 0; ; attempt++) {
    await takeSlot();
    let up;
    const ctl = new AbortController();
    let timedOut = false;
    const headerTimer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, HEADERS_TIMEOUT_MS);
    try {
      up = await fetch(url, { method: req.method, headers, body: body.length ? body : undefined, signal: ctl.signal });
    } catch (err) {
      clearTimeout(headerTimer);
      if (timedOut) {
        if (attempt < MAX_RETRIES) {
          log({ event: "upstream_timeout", path, attempt: attempt + 1, after_ms: HEADERS_TIMEOUT_MS });
          continue;
        }
        log({ event: "upstream_timeout_gave_up", path, attempts: attempt + 1 });
        res.writeHead(504, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: 504, message: `gemini-proxy: no answer from Gemini within ${HEADERS_TIMEOUT_MS} ms, ${attempt + 1} attempts` } }));
        return;
      }
      // Network errors (held-out B-copier: "getaddrinfo ENOTFOUND", "other side closed"): wait and send again.
      if (attempt < NET_RETRIES) {
        const waitMs = Math.min(5_000 * 2 ** attempt, 60_000);
        log({ event: "upstream_error_retry", path, attempt: attempt + 1, wait_ms: waitMs, error: String(err?.cause?.code ?? err).slice(0, 200) });
        await sleep(waitMs);
        continue;
      }
      log({ event: "upstream_error", path, error: String(err).slice(0, 300) });
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: 502, message: `gemini-proxy: upstream fetch failed: ${err}` } }));
      return;
    }
    clearTimeout(headerTimer);
    if (up.status === 429) {
      const text = await up.text();
      const c = classify429(text, attempt, up.headers.get("retry-after"));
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
      // A body that stops sending (no chunk for IDLE_TIMEOUT_MS) is cut off: Pi then sees an error, not silence.
      let idle;
      const arm = () => {
        clearTimeout(idle);
        idle = setTimeout(() => {
          log({ event: "stream_idle_timeout", path, after_ms: IDLE_TIMEOUT_MS });
          ctl.abort();
          body.destroy(new Error("gemini-proxy: response stalled"));
        }, IDLE_TIMEOUT_MS);
      };
      arm();
      body.on("data", arm);
      body.on("end", () => clearTimeout(idle));
      body.on("error", (err) => {
        clearTimeout(idle);
        log({ event: "stream_error", path, error: String(err).slice(0, 300) });
        res.destroy(err);
      });
      res.on("close", () => {
        clearTimeout(idle);
        body.destroy();
      });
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
