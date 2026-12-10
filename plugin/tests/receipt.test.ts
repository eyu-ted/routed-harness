import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReceipt, countSwitches, renderReceipt } from "../src/receipt.ts";
import { collectCalls } from "../src/signals.ts";
import { Convo, GEMINI, NEMO, bash, edit, loaded, read } from "./helpers.ts";

const L = loaded();

test("receipt: model mix, list-price cost split three ways, cache hit rate, switches, delegations", () => {
  const c = new Convo().user()
    .call(GEMINI, [read("a.py")], { input: 10_000, output: 100 })
    .call(GEMINI, [edit("a.py")], { input: 1_000, cacheRead: 10_000, output: 200 })
    .call(NEMO, [bash("pytest")], { input: 12_000, output: 50, effort: "low" })
    .call(NEMO, [], { input: 500, cacheRead: 12_000, output: 30, effort: "high" });
  const child = { calls: [{ level: 2 as const, provider: "google", model: "gemini-3.5-flash-lite", thinkingLevel: "medium", usage: { input: 2_000, output: 300, cacheRead: 0, cacheWrite: 0 } }] };
  const r = buildReceipt(collectCalls(c.messages), [child], L.policy, L.prices);

  assert.deepEqual(r.calls, { total: 5, level1: 4, level2: 1 });
  assert.equal(r.delegations, 1);
  assert.deepEqual(r.switches, { model: 1, effort_only: 1 });
  const g = r.by_model["google/gemini-3.5-flash-lite"];
  assert.equal(g.calls, 3);
  assert.equal(g.cached_input, 10_000);
  // Gemini: uncached 13,000 x 0.30 + cached 10,000 x 0.03 + out 600 x 2.50 = 3,900 + 300 + 1,500 = 5,700 per 1M
  assert.equal(Math.round(g.usd_list * 1e6), 5_700);
  // Nemotron: uncached 12,500 x 0.05 + cached 12,000 x 0.01 + out 80 x 0.16 = 625 + 120 + 12.8
  assert.equal(Math.round(r.by_model["nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"].usd_list * 1e7), 7_578);
  assert.equal(r.cache_hit_rate, Math.round((22_000 / 47_500) * 1000) / 1000);
  assert.equal(r.paid_usd, 0);
  assert.equal(Math.round(r.cost_usd_list.total * 1e7), 57_000 + 7_578);
});

test("the pinned-A figure is labelled an estimate and prices every token at the strong model", () => {
  const c = new Convo().user().call(NEMO, [], { input: 100_000, cacheRead: 0, output: 1_000 });
  const r = buildReceipt(collectCalls(c.messages), [], L.policy, L.prices);
  assert.equal(Math.round(r.estimated_if_pinned_A.usd * 1e6), 100_000 * 0.3 + 1_000 * 2.5);
  assert.match(r.estimated_if_pinned_A.method, /^ESTIMATE/);
  const text = renderReceipt(r);
  assert.match(text, /ESTIMATED cost if pinned to google\/gemini-3.5-flash-lite/);
  assert.match(text, /paid \$0/);
});

test("switch counting: a model change counts once; an effort change on the same model is separate", () => {
  const s = countSwitches([
    { provider: "google", model: "g", thinkingLevel: "medium" },
    { provider: "google", model: "g", thinkingLevel: "medium" },
    { provider: "nvidia", model: "n", thinkingLevel: "low" },
    { provider: "nvidia", model: "n", thinkingLevel: "high" },
  ]);
  assert.deepEqual(s, { model: 1, effort_only: 1 });
});
