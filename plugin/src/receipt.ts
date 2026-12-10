// Receipt at the end of a task (brief requirement 7): model mix, list-price cost (cached input, uncached input,
// output), cache hit rate, switches, delegations, and an ESTIMATED cost had the task been pinned to configuration A.
// Pure: built from Pi's messages (level 1) and the delegate results (level 2).
import type { Policy, Prices } from "./policy-loader.ts";
import type { CallInfo, Usage } from "./signals.ts";

export interface LevelCall {
  level: 1 | 2;
  provider: string;
  model: string;
  thinkingLevel: string | null;
  usage: Usage;
}

export interface ModelLine {
  calls: number;
  uncached_input: number; // input + cache write
  cached_input: number; // cache read
  output: number;
  usd_list: number;
}

export interface Receipt {
  event: "receipt";
  paid_usd: 0;
  calls: { total: number; level1: number; level2: number };
  by_model: Record<string, ModelLine>;
  tokens: { uncached_input: number; cached_input: number; output: number };
  cost_usd_list: { total: number; uncached_input: number; cached_input: number; output: number };
  cache_hit_rate: number | null; // cached / (cached + uncached) input tokens
  switches: { model: number; effort_only: number };
  delegations: number;
  estimated_if_pinned_A: { usd: number; model: string; method: string };
  unpriced_models: string[];
  prices_version: string;
}

// 8 decimals: Nemotron calls cost fractions of a thousandth of a cent.
const r6 = (x: number) => Math.round(x * 1e8) / 1e8;

export function countSwitches(calls: readonly { model: string; provider: string; thinkingLevel: string | null }[]): { model: number; effort_only: number } {
  let model = 0;
  let effort = 0;
  for (let i = 1; i < calls.length; i++) {
    const a = calls[i - 1];
    const b = calls[i];
    if (a.provider !== b.provider || a.model !== b.model) model++;
    else if (a.thinkingLevel !== b.thinkingLevel) effort++;
  }
  return { model, effort_only: effort };
}

export function buildReceipt(parent: readonly CallInfo[], children: readonly { calls: readonly LevelCall[] }[], policy: Policy, prices: Prices): Receipt {
  const all: LevelCall[] = [
    ...parent.map((c) => ({ level: 1 as const, provider: c.provider, model: c.model, thinkingLevel: c.thinkingLevel, usage: c.usage })),
    ...children.flatMap((d) => d.calls.map((c) => ({ ...c, level: 2 as const }))),
  ];
  const by_model: Record<string, ModelLine> = {};
  const unpriced = new Set<string>();
  const cost = { total: 0, uncached_input: 0, cached_input: 0, output: 0 };
  const tokens = { uncached_input: 0, cached_input: 0, output: 0 };
  const strong = prices.models[policy.models.strong.id];
  let pinnedA = 0;

  for (const c of all) {
    const key = `${c.provider}/${c.model}`;
    const line = (by_model[key] ??= { calls: 0, uncached_input: 0, cached_input: 0, output: 0, usd_list: 0 });
    const uncached = c.usage.input + c.usage.cacheWrite;
    const cached = c.usage.cacheRead;
    line.calls++;
    line.uncached_input += uncached;
    line.cached_input += cached;
    line.output += c.usage.output;
    tokens.uncached_input += uncached;
    tokens.cached_input += cached;
    tokens.output += c.usage.output;
    const p = prices.models[c.model];
    if (!p) {
      unpriced.add(key);
    } else {
      const u = (c.usage.input * p.input + c.usage.cacheWrite * p.input * (1 + p.cache_write_premium)) / 1e6;
      const k = (cached * p.cache_read) / 1e6;
      const o = (c.usage.output * p.output) / 1e6;
      line.usd_list += u + k + o;
      cost.uncached_input += u;
      cost.cached_input += k;
      cost.output += o;
    }
    if (strong) pinnedA += (uncached * strong.input + cached * strong.cache_read + c.usage.output * strong.output) / 1e6;
  }
  for (const l of Object.values(by_model)) l.usd_list = r6(l.usd_list);
  cost.total = cost.uncached_input + cost.cached_input + cost.output;
  const inTotal = tokens.cached_input + tokens.uncached_input;

  return {
    event: "receipt",
    paid_usd: 0,
    calls: { total: all.length, level1: parent.length, level2: all.length - parent.length },
    by_model,
    tokens,
    cost_usd_list: { total: r6(cost.total), uncached_input: r6(cost.uncached_input), cached_input: r6(cost.cached_input), output: r6(cost.output) },
    cache_hit_rate: inTotal ? Math.round((tokens.cached_input / inTotal) * 1000) / 1000 : null,
    switches: countSwitches(parent),
    delegations: children.length,
    estimated_if_pinned_A: {
      usd: r6(pinnedA),
      model: `${policy.models.strong.provider}/${policy.models.strong.id}`,
      method:
        "ESTIMATE: the same token counts and the same cached/uncached split, priced at the strong model's list prices. " +
        "A real A run makes different calls, so this is not a measured saving; the held-out A runs are the measurement.",
    },
    unpriced_models: [...unpriced],
    prices_version: prices.version,
  };
}

// The printed receipt: a few plain lines.
export function renderReceipt(r: Receipt): string {
  const money = (x: number) => `$${x.toFixed(4)}`;
  const mix = Object.entries(r.by_model)
    .map(([m, l]) => `${m.split("/").pop()}: ${l.calls} calls, ${l.uncached_input + l.cached_input} in (${l.cached_input} cached), ${l.output} out, ${money(l.usd_list)}`)
    .join("\n    ");
  return [
    `receipt: ${r.calls.total} LLM calls (${r.calls.level1} main, ${r.calls.level2} in ${r.delegations} delegated sub-task${r.delegations === 1 ? "" : "s"}); ${r.switches.model} model switches, ${r.switches.effort_only} effort-only changes`,
    `  model mix:\n    ${mix || "(no calls)"}`,
    `  list-price cost ${money(r.cost_usd_list.total)} (uncached in ${money(r.cost_usd_list.uncached_input)}, cached in ${money(r.cost_usd_list.cached_input)}, out ${money(r.cost_usd_list.output)}); paid $0 (free tiers)`,
    `  cache hit rate ${r.cache_hit_rate === null ? "n/a" : `${Math.round(r.cache_hit_rate * 100)}%`}`,
    `  ESTIMATED cost if pinned to ${r.estimated_if_pinned_A.model} (config A): ${money(r.estimated_if_pinned_A.usd)} (same tokens at its prices; an estimate, not a measurement)`,
    ...(r.unpriced_models.length ? [`  not priced (no entry in prices.yaml): ${r.unpriced_models.join(", ")}`] : []),
  ].join("\n");
}
