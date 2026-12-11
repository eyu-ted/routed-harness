// The decision pipeline. The order is fixed here, in code, not in the policy file:
//
//   start / fallback (ST-1, FB-1)
//   -> plan->build handover (DN-1) or the engine's advice (build phase)
//   -> step-up / step-down rules (UP-*, DN-2), latency (LT-1), hand-back (HB-1), cost ceiling (CE-1)
//   -> no-switch rules (NS-1 too soon, NS-3 step down too soon, NS-2 does not pay back)
//   -> platform limit (XP-1: no strong model after another provider's tool calls in this turn)
//   -> FLOORS LAST (FL-*): can only raise the tier, whatever came before.
//
// If the platform cannot serve the floor tier, the decision still says the floor tier; the served tier is the
// best one available and edits under the floor's paths are blocked (index.ts tool_call gate) until a
// delegated strong sub-task does them. Pure function: no Pi imports, unit-tested.
import type { Advice } from "./engines/types.ts";
import type { Policy, Tier } from "./policy-loader.ts";
import type { Estimate } from "./pricer.ts";
import type { Features } from "./signals.ts";

export interface RouterState {
  phase: "plan" | "build";
  tier: Tier; // the tier served on the latest routed call
  last_switch_call: number; // features.calls when the served tier last changed
  strong_failures?: number; // failed strong-model requests in a row (FB-1)
}

export interface DecideInput {
  policy: Policy;
  features: Features;
  state: RouterState | undefined;
  advice: Advice | null; // null when the engine was not asked (plan phase, first call)
  failed: { tier: Tier | null; error: string } | null; // set on Pi's automatic retry
  spend_usd: number; // list-price estimate of the task so far
  last_latency_ms: number | null;
  price: (from: Tier, to: Tier) => Estimate; // the pricer, bound to this call's cache facts
  handback?: boolean; // HB-1 sent its note before this call: go to the strong model if the platform allows it
}

export interface Decision {
  phase: "plan" | "build";
  from_tier: Tier | null;
  tier: Tier; // the policy's decision, floors included
  served_tier: Tier; // what Pi is sent to (differs from tier only when the platform cannot serve it)
  rules_fired: string[];
  held_by: string[]; // no-switch rules that kept the current tier
  advice: Advice | null;
  advice_used: boolean;
  floors: { id: string; path: string }[];
  needs_delegate: boolean; // the strong model is needed but cannot be served at level 1
  served_limited_by: "XP-1" | "FB-1" | null; // why served_tier is below tier (a platform/provider limit, not a rule)
  estimate: Estimate | null; // priced before the change (null when nothing changes)
  state: RouterState;
}

const clamp = (t: number): Tier => Math.min(4, Math.max(1, t)) as Tier;

export function decide(i: DecideInput): Decision {
  const { policy: p, features: f } = i;
  const fired: string[] = [];
  const held: string[] = [];
  const role = (t: Tier) => p.tiers[t].model;
  const bestCheapTier = Math.max(...([1, 2, 3, 4] as Tier[]).filter((t) => role(t) === "cheap")) as Tier;

  const current: Tier | null = i.state ? i.state.tier : null;
  let phase: "plan" | "build" = i.state?.phase ?? "plan";
  let tier: Tier;
  let forced = false; // ST-1 and FB-1 are not subject to step or no-switch rules
  let handover = false;
  let adviceUsed = false;
  // XP-1 is a fact about this turn, not a choice: it limits what can be SERVED, whatever the rules decide.
  const xpBlocked = f.other_provider_tool_calls_this_turn.length > 0;
  let fbBlocked = false;

  // 1. Start, or fall back after the strong model's provider failed.
  if (current === null) {
    tier = p.start.tier;
    fired.push(p.start.id);
    forced = true;
  } else {
    tier = current;
  }
  let strongFailures = 0;
  if (i.failed && i.failed.tier !== null && role(i.failed.tier) === "strong") {
    strongFailures = (i.state?.strong_failures ?? 0) + 1;
    forced = true; // a retry changes nothing else
    if (strongFailures >= p.provider_error_fallback.after_failures) {
      tier = p.provider_error_fallback.to_tier;
      fired.push(p.provider_error_fallback.id);
      fbBlocked = true;
      phase = "build";
      strongFailures = 0;
    } else {
      tier = i.failed.tier; // retry the same strong tier once more (Pi's own retry usually recovers)
    }
  }

  if (!forced && current !== null) {
    // 2. Plan phase: hand over once after the strong model's first edit (or too many planning calls).
    if (phase === "plan") {
      if (f.strong_edits >= 1 || f.strong_calls >= p.handover.max_plan_calls) {
        tier = p.handover.to_tier;
        phase = "build";
        handover = true;
        fired.push(p.handover.id);
      }
    } else if (i.advice && i.advice.confidence >= p.engine.min_confidence) {
      // Build phase: the engine's advice is the proposal.
      tier = i.advice.tier;
      adviceUsed = true;
    }

    // 3. Step rules, relative to the current tier. Not on the handover call: DN-1 already moved.
    const ups = handover ? [] : p.step_up.filter((r) => f[r.signal] >= r.at_least);
    if (ups.length) {
      tier = clamp(Math.max(tier, current + 1));
      fired.push(...ups.map((r) => r.id));
    } else if (phase === "build" && !handover) {
      const downs = p.step_down.filter((r) => f[r.signal] >= r.at_least);
      if (downs.length && current > 1) {
        tier = clamp(Math.min(tier, current - 1));
        fired.push(...downs.map((r) => r.id));
      }
    }

    // LT-1: the last call was too slow -> one effort step down on the same model (never against a step-up).
    let slow = false;
    if (!ups.length && i.last_latency_ms !== null && i.last_latency_ms > p.latency.target_ms) {
      const lower = (tier - 1) as Tier;
      if (tier > 1 && role(lower) === role(tier)) {
        tier = lower;
        fired.push(p.latency.id);
        slow = true;
      }
    }

    // HB-1: the note has ended the turn -> the strong model takes over now, even if this one call looks calm.
    // (Practice rerun: the note went in after 8 calls that wanted Gemini; the next call's signals were quiet,
    // the router stepped DOWN, and the one hand-back was wasted.) Not subject to NS-1; NS-3 then holds it 5 calls.
    let handedBack = false;
    if (i.handback && !xpBlocked) {
      const lowestStrong = Math.min(...([1, 2, 3, 4] as Tier[]).filter((t) => role(t) === "strong")) as Tier;
      if (tier < lowestStrong) tier = lowestStrong;
      fired.push(p.handback.id);
      handedBack = true;
    }

    // CE-1: over the cost ceiling -> cap.
    let capped = false;
    if (i.spend_usd >= p.cost_ceiling.usd_per_task && tier > p.cost_ceiling.cap_tier) {
      tier = p.cost_ceiling.cap_tier;
      fired.push(p.cost_ceiling.id);
      capped = true;
    }

    // 4. No-switch rules.
    if (tier !== current) {
      // NS-1 counts from the last real switch; the start (last_switch_call 0) is not one.
      const lastSwitch = i.state?.last_switch_call ?? 0;
      if (handedBack && !capped) {
        // HB-1 is a decision already taken (once per task); the no-switch rules do not undo it.
      } else if (lastSwitch > 0 && f.calls - lastSwitch < p.no_switch.min_calls_between_switches) {
        held.push("NS-1");
      } else if (tier < current && !handover && !capped && !slow && f.calls - lastSwitch < p.no_switch.min_calls_before_step_down) {
        // NS-3: go up fast, come down slowly. Only for the engine's advice and DN-2; not for DN-1 (its own
        // trigger), CE-1 (the cap always applies) or LT-1 (a slow call is a fact, not a noisy score).
        held.push("NS-3");
      } else {
        const est = i.price(current, tier);
        // Only a move to a cheaper model has a payback; a step up is a quality call, priced but not held here.
        if (est.kind === "cache_lost" && est.saving_per_call_usd > 0 && (est.payback_calls === null || est.payback_calls > p.no_switch.max_payback_calls)) {
          held.push("NS-2");
        }
      }
      if (held.length) {
        tier = current;
        if (handover) {
          phase = "plan";
          handover = false;
        }
      }
    }
  }

  // 5. Platform limit XP-1: Gemini rejects a turn holding another provider's tool calls.
  const wantedStrongBeforeFloors = role(tier) === "strong";
  if (wantedStrongBeforeFloors && xpBlocked) {
    fired.push("XP-1");
    tier = bestCheapTier;
  }

  // 6. FLOORS LAST. Only raise.
  const floorsHit: { id: string; path: string }[] = [];
  for (const fl of p.floors) {
    const hits = f.sensitive.filter((s) => s.floor_id === fl.id);
    if (!hits.length) continue;
    floorsHit.push(...hits);
    if (tier < fl.min_tier) {
      tier = fl.min_tier;
      fired.push(fl.id);
    }
  }

  const strongUnavailable = xpBlocked || fbBlocked;
  const served: Tier = role(tier) === "strong" && strongUnavailable ? bestCheapTier : tier;
  const served_limited_by = served !== tier ? (xpBlocked ? "XP-1" : "FB-1") : null;
  if (role(served) === "cheap" && phase === "plan" && current !== null) phase = "build";
  const needs_delegate = served !== tier || (wantedStrongBeforeFloors && xpBlocked);

  const estimate = current !== null && served !== current ? i.price(current, served) : null;
  const state: RouterState = {
    phase,
    tier: served,
    last_switch_call: current === null || served !== current ? f.calls : i.state!.last_switch_call,
    ...(strongFailures > 0 ? { strong_failures: strongFailures } : {}),
  };

  return {
    phase,
    from_tier: current,
    tier,
    served_tier: served,
    rules_fired: fired,
    held_by: held,
    advice: i.advice,
    advice_used: adviceUsed,
    floors: floorsHit,
    needs_delegate,
    served_limited_by,
    estimate,
    state,
  };
}
