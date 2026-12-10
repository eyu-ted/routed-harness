import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelPrice } from "../src/policy-loader.ts";
import { estimate, loses, type EstimateInput } from "../src/pricer.ts";
import { loaded } from "./helpers.ts";

const unit = (p: Partial<ModelPrice>): ModelPrice => ({
  provider: "x", input: 1, output: 1, cache_read: 0.05, cache_write_premium: 0.25, cache_ttl_s: 300, cache_min_tokens: null, effort_change_keeps_cache: true, ...p,
});

const base = (over: Partial<EstimateInput>): EstimateInput => ({
  from: { modelId: "big", effort: "medium", price: unit({}) },
  to: { modelId: "small", effort: "medium", price: unit({ input: 0.2, cache_read: 0.01, output: 0.2 }) },
  prefix_tokens: 60_000,
  new_tokens: 0,
  ms_since_last_call: 1_000,
  compacted_since_last_call: false,
  assume_cache_ttl_s: 300,
  avg_output_tokens: 0,
  avg_new_tokens_per_call: 0,
  ...over,
});

test("the brief's worked example: 60K prefix, stay = 3,000 units, switch to a 5x cheaper model = 15,000 units", () => {
  const e = estimate(base({}));
  // Prices are "per 1M tokens", so 1 unit = $1 per 1M tokens: multiply back by 1e6.
  assert.equal(Math.round(e.stay_usd * 1e6), 3_000);
  assert.equal(Math.round(e.switch_usd * 1e6), 15_000);
  assert.equal(e.kind, "cache_lost");
  assert.equal(e.warm, true);
});

test("payback: extra cost of the switch / saving per later call", () => {
  const e = estimate(base({ avg_output_tokens: 1_000, avg_new_tokens_per_call: 2_000 }));
  // later call on big:   60K x 0.05 + 2K x 1 + 1K x 1   = 3,000 + 2,000 + 1,000 = 6,000 units
  // later call on small: 60K x 0.01 + 2K x 0.2 + 1K x 0.2 = 600 + 400 + 200      = 1,200 units
  assert.equal(Math.round(e.saving_per_call_usd * 1e6), 4_800);
  // extra = 15,000 - 3,000 = 12,000 -> ceil(12,000 / 4,800) = 3 calls
  assert.equal(e.payback_calls, 3);
});

test("a cold cache (idle past the TTL, or compaction) makes staying cost full price", () => {
  assert.equal(estimate(base({ ms_since_last_call: 301_000 })).warm, false);
  assert.equal(Math.round(estimate(base({ ms_since_last_call: 301_000 })).stay_usd * 1e6), 60_000);
  assert.equal(estimate(base({ compacted_since_last_call: true })).warm, false);
  // A cold cache makes the switch pay at once: 15,000 < 60,000.
  assert.equal(estimate(base({ compacted_since_last_call: true })).payback_calls, 0);
});

test("below the provider's cache minimum the prefix is never warm (Gemini 4,096; seen in docs/probes/phase2)", () => {
  const gem = loaded().prices.models["gemini-3.5-flash-lite"];
  const small = estimate(base({ prefix_tokens: 2_500, from: { modelId: "g", effort: "medium", price: gem } }));
  assert.equal(small.warm, false);
  assert.equal(Math.round(small.stay_usd * 1e8), Math.round(2_500 * 0.3 * 100));
  assert.equal(estimate(base({ prefix_tokens: 5_000, from: { modelId: "g", effort: "medium", price: gem } })).warm, true);
});

test("effort change: free on NVIDIA (keeps cache), a full switch on Gemini (tested, platform-notes T16/T18/T20)", () => {
  const prices = loaded().prices.models;
  const nemo = "nvidia/nemotron-3.5-lightning-30b-a3b";
  const gem = "gemini-3.5-flash-lite";
  const n = estimate(base({ from: { modelId: nemo, effort: "low", price: prices[nemo] }, to: { modelId: nemo, effort: "high", price: prices[nemo] } }));
  assert.equal(n.kind, "effort_keeps_cache");
  assert.equal(n.switch_usd, n.stay_usd);
  const g = estimate(base({ from: { modelId: gem, effort: "medium", price: prices[gem] }, to: { modelId: gem, effort: "high", price: prices[gem] } }));
  assert.equal(g.kind, "cache_lost");
  assert.ok(g.switch_usd > g.stay_usd * 5);
});

test("a step up never pays back in money (payback null) and lists what it loses", () => {
  const up = estimate(base({ from: base({}).to, to: base({}).from, avg_output_tokens: 500 }));
  assert.equal(up.payback_calls, null);
  const l = loses({ ...base({}).from, provider: "google" }, { ...base({}).to, provider: "nvidia" }, true);
  assert.equal(l.length, 2);
  assert.match(l[0], /google prompt cache/);
});
