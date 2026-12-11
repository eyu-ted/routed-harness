// Pricer: before every change of model or effort, estimate "stay" vs "switch" for the next call, and how many
// later calls the switch needs to pay itself back. Pure functions; prices come from prices.yaml (USD per 1M).
//
//   stay   = cached(prefix) x cache_read + (prefix - cached(prefix)) x input + new x input      [current; cold: all input]
//            cached(prefix) = prefix rounded down to whole cache blocks (NVIDIA: 2,112 tokens; practice/estimates.md)
//   switch = (prefix + new) x input[target] x (1 + cache_write_premium[target])     (target cache is cold)
//
// The brief's worked example: a 60,000-token prefix, cache read at 0.05x, a write premium of 1.25x, a target
// 5x cheaper: stay = 60,000 x 0.05 = 3,000 units; switch = 60,000 x 1.25 / 5 = 15,000 units (tests/pricer.test.ts).
// Output tokens are the same whichever way the prefix is paid, so they are left out of stay/switch and counted
// only in the per-call saving that decides the payback.
import type { ModelPrice } from "./policy-loader.ts";

export interface Side {
  modelId: string;
  effort: string | null;
  price: ModelPrice;
}

export interface EstimateInput {
  from: Side;
  to: Side;
  prefix_tokens: number; // cacheable prompt of the latest call
  new_tokens: number; // its output + tool results since: never cached yet
  ms_since_last_call: number | null;
  compacted_since_last_call: boolean;
  assume_cache_ttl_s: number; // policy value used when the price file has no TTL
  avg_output_tokens: number;
  avg_new_tokens_per_call: number;
}

export interface Estimate {
  kind: "none" | "effort_keeps_cache" | "cache_lost";
  warm: boolean;
  prefix_tokens: number;
  new_tokens: number;
  stay_usd: number;
  switch_usd: number;
  extra_usd: number; // switch - stay (negative = the switch is cheaper even on this call)
  saving_per_call_usd: number; // each later call, target vs current
  payback_calls: number | null; // null = never pays back
}

const per = (tokens: number, usdPerM: number) => (tokens * usdPerM) / 1e6;

// The part of a prefix the provider reports as cached: nothing below its minimum, whole blocks only.
export function cachedPart(p: ModelPrice, prefix: number): number {
  if (p.cache_min_tokens !== null && prefix < p.cache_min_tokens) return 0;
  return p.cache_block_tokens ? Math.floor(prefix / p.cache_block_tokens) * p.cache_block_tokens : prefix;
}
// A prefix read from a warm cache: the cached part at cache_read, the rest at input.
const warmPrefix = (p: ModelPrice, prefix: number) => {
  const c = cachedPart(p, prefix);
  return per(c, p.cache_read) + per(prefix - c, p.input);
};
const round = (x: number) => Math.round(x * 1e8) / 1e8;

// Whether the target can read the current prompt cache.
export function sharesCache(from: Side, to: Side): boolean {
  if (from.modelId !== to.modelId) return false;
  if (from.effort === to.effort) return true;
  return from.price.effort_change_keeps_cache;
}

export function isWarm(i: Pick<EstimateInput, "from" | "prefix_tokens" | "ms_since_last_call" | "compacted_since_last_call" | "assume_cache_ttl_s">): boolean {
  if (i.compacted_since_last_call || i.ms_since_last_call === null) return false;
  // Below the provider's minimum nothing is cached (seen in docs/probes/phase2: Gemini, 2.5K-token prompts, cacheRead 0).
  if (i.from.price.cache_min_tokens !== null && i.prefix_tokens < i.from.price.cache_min_tokens) return false;
  const ttl = i.from.price.cache_ttl_s ?? i.assume_cache_ttl_s;
  return i.ms_since_last_call < ttl * 1000;
}

export function estimate(i: EstimateInput): Estimate {
  const warm = isWarm(i);
  const keeps = sharesCache(i.from, i.to);
  const kind: Estimate["kind"] = i.from.modelId === i.to.modelId && i.from.effort === i.to.effort ? "none" : keeps ? "effort_keeps_cache" : "cache_lost";

  const stay = (warm ? warmPrefix(i.from.price, i.prefix_tokens) : per(i.prefix_tokens, i.from.price.input)) + per(i.new_tokens, i.from.price.input);
  const sw = keeps
    ? stay
    : per(i.prefix_tokens + i.new_tokens, i.to.price.input * (1 + i.to.price.cache_write_premium));

  // A later call, once both caches are warm: the cached part of the prefix at cache price (whole blocks, none
  // below the cache minimum), the rest and the growth at input, the output.
  const later = (p: ModelPrice) =>
    warmPrefix(p, i.prefix_tokens + i.new_tokens) + per(i.avg_new_tokens_per_call, p.input) + per(i.avg_output_tokens, p.output);
  const saving = later(i.from.price) - later(i.to.price);
  const extra = sw - stay;
  const payback = extra <= 0 ? 0 : saving > 0 ? Math.ceil(extra / saving) : null;

  return {
    kind,
    warm,
    prefix_tokens: i.prefix_tokens,
    new_tokens: i.new_tokens,
    stay_usd: round(stay),
    switch_usd: round(sw),
    extra_usd: round(extra),
    saving_per_call_usd: round(saving),
    payback_calls: payback,
  };
}

// What the switch costs us besides money; written into each switch's trace record (brief requirement 5).
export function loses(from: Side & { provider: string }, to: Side & { provider: string }, warm: boolean): string[] {
  const out: string[] = [];
  if (!sharesCache(from, to) && warm) out.push(`${from.provider} prompt cache for ${from.modelId}`);
  if (from.modelId !== to.modelId) out.push(`${from.modelId} thinking blocks and signatures (Pi drops them for another model)`);
  return out;
}
