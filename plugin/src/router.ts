// Switcher (level 1): turns one Pi route() request into a decision, a physical model + effort, and a trace record.
// Pi-independent apart from the request shape, so the whole path can be tested with fake requests.
import type { Engine } from "./engines/types.ts";
import type { Loaded, Tier } from "./policy-loader.ts";
import { decide, type Decision, type RouterState } from "./policy.ts";
import { estimate, loses, type Side } from "./pricer.ts";
import { computeFeatures, listSpendUsd, roleOfModel, type Features, type Msg } from "./signals.ts";

export interface RouteRequestLike {
  reason: "user" | "continuation" | "retry" | "direct";
  messages: readonly Msg[];
  state?: RouterState;
  previous?: { model: { provider: string; id: string }; thinkingLevel?: string };
  failed?: { model: { provider: string; id: string }; thinkingLevel?: string; message?: { errorMessage?: string; stopReason?: string } };
  signal?: AbortSignal;
}

export interface RouterDeps {
  loaded: Loaded;
  engine: Engine;
  now: () => number;
  compactedSinceLastCall: () => boolean;
  lastLatencyMs: () => number | null;
  handbackPending?: () => boolean; // HB-1 note sent, strong model not served yet
}

export interface Routed {
  tier: Tier;
  provider: string;
  modelId: string;
  effort: string;
  state: RouterState | undefined; // undefined = keep (direct requests)
  decision: Decision | null;
  record: Record<string, unknown> | null; // trace record (null for direct requests)
  switched: boolean;
  features: Features | null; // null for direct requests
}

const effortOf = (l: Loaded, t: Tier) => l.policy.tiers[t].effort;
const refOf = (l: Loaded, t: Tier) => l.policy.models[l.policy.tiers[t].model];

// Which tier produced a physical (model, effort) pair, if any.
export function tierOf(l: Loaded, provider: string, modelId: string, effort: string | undefined | null): Tier | null {
  const role = roleOfModel(l.policy, provider, modelId);
  if (!role) return null;
  const tiers = ([1, 2, 3, 4] as Tier[]).filter((t) => l.policy.tiers[t].model === role);
  return tiers.find((t) => l.policy.tiers[t].effort === effort) ?? tiers[0];
}

export async function routeRequest(req: RouteRequestLike, deps: RouterDeps): Promise<Routed> {
  const l = deps.loaded;
  const p = l.policy;

  // Requests outside the agent loop (compaction summaries, extension calls) go to the cheapest tier, no state.
  if (req.reason === "direct") {
    const ref = refOf(l, 1);
    return { tier: 1, provider: ref.provider, modelId: ref.id, effort: effortOf(l, 1), state: undefined, decision: null, record: null, switched: false, features: null };
  }

  const features: Features = computeFeatures(req.messages, p);
  const state = req.state;
  const currentTier: Tier = state?.tier ?? p.start.tier;

  // The engine is asked only in the build phase (the plan phase is fixed by ST-1/DN-1).
  let advice = null;
  let engineMs: number | null = null;
  if (state && state.phase === "build") {
    const t0 = deps.now();
    advice = await deps.engine.suggest(features, { currentTier, signal: req.signal });
    engineMs = deps.now() - t0;
  }

  const priceOf = (modelId: string) => l.prices.models[modelId];
  const spend = listSpendUsd(req.messages, priceOf);
  const msSince = features.last?.timestamp ? deps.now() - features.last.timestamp : null;
  const compacted = deps.compactedSinceLastCall();
  const side = (t: Tier): Side => {
    const ref = refOf(l, t);
    return { modelId: ref.id, effort: effortOf(l, t), price: l.prices.models[ref.id] };
  };
  const price = (from: Tier, to: Tier) =>
    estimate({
      from: side(from),
      to: side(to),
      prefix_tokens: features.prompt_tokens_last,
      new_tokens: features.new_tokens_est,
      ms_since_last_call: msSince,
      compacted_since_last_call: compacted,
      assume_cache_ttl_s: p.no_switch.assume_cache_ttl_s,
      avg_output_tokens: features.avg_output_tokens,
      avg_new_tokens_per_call: features.avg_new_tokens_per_call,
    });

  const failed = req.reason === "retry" && req.failed
    ? { tier: tierOf(l, req.failed.model.provider, req.failed.model.id, req.failed.thinkingLevel), error: req.failed.message?.errorMessage ?? "unknown error" }
    : null;

  const d = decide({ policy: p, features, state, advice, failed, spend_usd: spend, last_latency_ms: deps.lastLatencyMs(), price, handback: deps.handbackPending?.() ?? false });
  const ref = refOf(l, d.served_tier);
  const switched = d.from_tier !== null && d.served_tier !== d.from_tier;
  const fromRef = d.from_tier ? refOf(l, d.from_tier) : null;

  const record: Record<string, unknown> = {
    event: "route_decision",
    level: 1,
    call_index: features.calls + 1,
    reason: req.reason,
    policy_version: p.version,
    engine: deps.engine.name,
    phase: d.phase,
    engine_input: {
      failed_commands: features.failed_commands,
      failing_tests_after_edit: features.failing_tests_after_edit,
      repeat_edits_same_file: features.repeat_edits_same_file,
      calls_without_progress: features.calls_without_progress,
      clean_streak_calls: features.clean_streak_calls,
      identical_calls: features.identical_calls,
      sensitive_paths: features.sensitive.map((s) => s.path),
      strong_calls: features.strong_calls,
      strong_edits: features.strong_edits,
      other_provider_tool_calls_this_turn: features.other_provider_tool_calls_this_turn,
      prompt_tokens_last: features.prompt_tokens_last,
      new_tokens_est: features.new_tokens_est,
      spend_usd_list: Math.round(spend * 1e6) / 1e6,
      last_latency_ms: deps.lastLatencyMs(),
      cache_warm: d.estimate?.warm ?? null,
      compacted_since_last_call: compacted,
    },
    engine_output: advice ? { ...advice, used: d.advice_used, ms: engineMs } : null,
    rules_fired: d.rules_fired,
    held_by: d.held_by,
    decided_tier: d.tier,
    from: fromRef && d.from_tier ? { tier: d.from_tier, model: `${fromRef.provider}/${fromRef.id}`, effort: effortOf(l, d.from_tier) } : null,
    to: { tier: d.served_tier, model: `${ref.provider}/${ref.id}`, effort: effortOf(l, d.served_tier) },
    switched,
    needs_delegate: d.needs_delegate,
    served_limited_by: d.served_limited_by,
    floors: d.floors,
    estimate: d.estimate,
    loses: switched && d.from_tier && fromRef
      ? loses({ ...side(d.from_tier), provider: fromRef.provider }, { ...side(d.served_tier), provider: ref.provider }, d.estimate?.warm ?? false)
      : [],
    failed: failed ? { tier: failed.tier, error: failed.error.slice(0, 300) } : null,
  };

  return { tier: d.served_tier, provider: ref.provider, modelId: ref.id, effort: effortOf(l, d.served_tier), state: d.state, decision: d, record, switched, features };
}
