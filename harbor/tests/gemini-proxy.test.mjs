// Unit test for the 429 classifier in harbor/gemini-proxy.mjs (node --test harbor/tests/).
// The per-minute fixture is the real error Pi recorded in practice job A-practice-12 (11 Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classify429 } from "../gemini-proxy.mjs";

const realPerMinute = readFileSync(new URL("./fixtures/gemini-429-per-minute.txt", import.meta.url), "utf8");

test("real per-minute 429 is retried after Gemini's own delay plus 1 s", () => {
  const c = classify429(realPerMinute);
  assert.equal(c.retry, true);
  const asked = Number(realPerMinute.match(/retry in (\d+(?:\.\d+)?)\s*s/i)[1]);
  assert.equal(c.delayMs, Math.min(Math.ceil(asked * 1000) + 1000, 65_000));
});

test("per-day quota is passed back to Pi, not retried", () => {
  assert.equal(classify429("Quota exceeded for metric ... GenerateRequestsPerDayPerProjectPerModel-FreeTier").retry, false);
  assert.equal(classify429("requests per day limit exceeded").retry, false);
});

test("retryDelay field is used; delay is clamped to 2-65 s; default 20 s", () => {
  assert.deepEqual(classify429('{"retryDelay": "7s"}'), { retry: true, delayMs: 8000 });
  assert.deepEqual(classify429('{"retryDelay": "0s"}'), { retry: true, delayMs: 2000 });
  assert.deepEqual(classify429('{"retryDelay": "300s"}'), { retry: true, delayMs: 65_000 });
  assert.deepEqual(classify429("Resource exhausted"), { retry: true, delayMs: 20_000 });
});
