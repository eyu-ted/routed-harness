// The decision pipeline, end to end through routeRequest (signals -> engine -> policy -> pricer -> model).
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeJudgeEngine } from "../src/engines/judge.ts";
import { rulesEngine } from "../src/engines/rules.ts";
import type { Advice, Engine } from "../src/engines/types.ts";
import type { RouterState } from "../src/policy.ts";
import { routeRequest, type RouteRequestLike } from "../src/router.ts";
import { Convo, GEMINI, NEMO, bash, edit, loaded, read } from "./helpers.ts";

const L = loaded();
const fixed = (tier: 1 | 2 | 3 | 4, confidence = 1): Engine => ({
  name: `fixed-${tier}`,
  async suggest(): Promise<Advice> {
    return { tier, confidence, reason: `always tier ${tier}` };
  },
});

async function route(messages: RouteRequestLike["messages"], state: RouterState | undefined, engine: Engine = rulesEngine, extra: Partial<RouteRequestLike> = {}, latency: number | null = null) {
  const lastTs = [...messages].reverse().find((m) => m.role === "assistant")?.timestamp ?? 0;
  return routeRequest(
    { reason: "continuation", messages, state, ...extra },
    { loaded: L, engine, now: () => lastTs + 5_000, compactedSinceLastCall: () => false, lastLatencyMs: () => latency },
  );
}
const build = (tier: 1 | 2 | 3 | 4, last_switch_call = 0): RouterState => ({ phase: "build", tier, last_switch_call });

test("ST-1: a new task starts on the strong model (tier 3) to plan", async () => {
  const r = await route(new Convo().user().messages, undefined);
  assert.equal(r.tier, 3);
  assert.equal(r.modelId, "gemini-3.5-flash-lite");
  assert.equal(r.effort, "medium");
  assert.deepEqual(r.decision!.rules_fired, ["ST-1"]);
  assert.equal(r.record!.event, "route_decision");
});

test("DN-1: after the strong model's first successful edit, hand over to the cheap model, priced", async () => {
  const c = new Convo().user().call(GEMINI, [read("a.py")], { input: 30_000 }).call(GEMINI, [edit("a.py")], { input: 2_000, cacheRead: 30_000 });
  const r = await route(c.messages, { phase: "plan", tier: 3, last_switch_call: 0 });
  assert.equal(r.tier, 1);
  assert.equal(r.provider, "nvidia");
  assert.deepEqual(r.decision!.rules_fired, ["DN-1"]);
  assert.equal(r.decision!.phase, "build");
  assert.equal(r.switched, true);
  const est = r.decision!.estimate!;
  assert.equal(est.kind, "cache_lost");
  assert.ok(est.payback_calls !== null && est.payback_calls <= 4, `pays back quickly (got ${est.payback_calls})`);
  assert.ok((r.record!.loses as string[]).some((s) => /google prompt cache/.test(s)));
});

test("DN-1 also fires after max_plan_calls planning calls without an edit", async () => {
  const c = new Convo().user();
  for (let i = 0; i < 8; i++) c.call(GEMINI, [read(`f${i}.py`)]);
  const r = await route(c.messages, { phase: "plan", tier: 3, last_switch_call: 0 });
  assert.deepEqual(r.decision!.rules_fired, ["DN-1"]);
});

test("FLOOR HOLDS: an engine that always says tier 1 cannot take a payments/ task below tier 3", async () => {
  // Plan phase on Gemini, a payments/ file read: DN-1 wants the cheap model, the floor keeps the strong one.
  const c = new Convo().user().call(GEMINI, [read("src/payments/charge.py")]).call(GEMINI, [edit("src/payments/charge.py")]);
  const r = await route(c.messages, { phase: "plan", tier: 3, last_switch_call: 0 }, fixed(1));
  assert.equal(r.decision!.tier, 3);
  assert.equal(r.tier, 3);
  assert.equal(r.provider, "google");
  assert.equal(r.decision!.rules_fired.at(-1), "FL-1", "floors are applied last");
  // Build phase, engine says tier 1 with full confidence: the decision is still tier 3.
  const b = await route(c.messages, build(3), fixed(1, 1));
  assert.equal(b.decision!.tier, 3);
});

test("floor the platform cannot serve (XP-1): decision stays at the floor, served cheap, delegation flagged", async () => {
  // The cheap model already made tool calls in this turn, then touched auth/: Gemini cannot take over (HTTP 400).
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [bash("pytest")]).call(NEMO, [read("src/auth/token.py")]);
  const r = await route(c.messages, build(1, 2), fixed(1));
  assert.equal(r.decision!.tier, 3, "the policy's decision keeps the floor");
  assert.equal(r.decision!.served_tier, 2, "best tier the platform can serve");
  assert.equal(r.provider, "nvidia");
  assert.equal(r.decision!.needs_delegate, true);
  assert.equal(r.decision!.served_limited_by, "XP-1");
  assert.equal(r.decision!.rules_fired.at(-1), "FL-1");
});

test("SWAPPING ENGINES needs no policy change: same policy object, rules vs judge, both valid decisions", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [bash("ls")]).call(NEMO, [bash("ls")]);
  const judge = makeJudgeEngine(async () => '{"tier": 2, "confidence": 0.9, "reason": "looks fine"}', 1000);
  const a = await route(c.messages, build(1, 0), rulesEngine);
  const b = await route(c.messages, build(1, 0), judge);
  assert.equal(a.record!.engine, "rules");
  assert.equal(b.record!.engine, "judge");
  assert.equal(a.record!.policy_version, b.record!.policy_version);
  assert.equal(a.tier, 1);
  assert.equal(b.tier, 2, "the judge's advice is used (confidence 0.9 >= 0.5)");
});

test("a failed judge (bad JSON, timeout) is ignored: confidence 0, the policy keeps the current tier", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [bash("ls")]);
  const bad = makeJudgeEngine(async () => "Sure! I think tier 4.", 1000);
  const slow = makeJudgeEngine(() => new Promise((res) => setTimeout(() => res('{"tier":4,"confidence":1,"reason":"x"}'), 500)), 20);
  for (const e of [bad, slow]) {
    const r = await route(c.messages, build(1, 0), e);
    assert.equal(r.tier, 1);
    assert.equal((r.record!.engine_output as any).confidence, 0);
    assert.match((r.record!.engine_output as any).reason, /judge failed/);
  }
});

test("UP-1: two failed commands in the last 3 calls step up one tier (cheap low -> cheap high, cache kept)", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [bash("make", false)]).call(NEMO, [bash("make", false)]);
  const r = await route(c.messages, build(1, 1), fixed(1));
  assert.equal(r.tier, 2);
  assert.ok(r.decision!.rules_fired.includes("UP-1"));
  assert.equal(r.decision!.estimate!.kind, "effort_keeps_cache");
});

test("UP from tier 2 wants the strong model: XP-1 keeps tier 2 and flags delegation", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [edit("b.py")]).call(NEMO, [bash("pytest", false, "2 failed")]).call(NEMO, [bash("pytest", false, "2 failed")]);
  const r = await route(c.messages, build(2, 1), fixed(2));
  assert.equal(r.tier, 2);
  assert.ok(r.decision!.rules_fired.includes("UP-2"));
  assert.ok(r.decision!.rules_fired.includes("XP-1"));
  assert.equal(r.decision!.needs_delegate, true);
});

test("DN-2: a clean streak steps down one tier", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]);
  for (let i = 0; i < 5; i++) c.call(NEMO, [read(`f${i}.py`)]);
  const r = await route(c.messages, build(2, 1), fixed(2, 0.1));
  assert.equal(r.tier, 1);
  assert.deepEqual(r.decision!.rules_fired, ["DN-2"]);
});

test("NS-1: no switch within 2 calls of the last one", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [bash("make", false)]).call(NEMO, [bash("make", false)]);
  const r = await route(c.messages, build(1, 2), fixed(1)); // last switch at call 2, now call 3 -> 1 call since
  assert.equal(r.tier, 1);
  assert.deepEqual(r.decision!.held_by, ["NS-1"]);
  assert.equal(r.switched, false);
});

test("NS-2: a handover that cannot pay back within 4 calls is held (tiny outputs, huge warm prefix)", async () => {
  // Price-equal models would never pay back; use a policy whose cheap model is the strong one's twin.
  const twin = loaded().policy;
  const c = new Convo().user().call(GEMINI, [edit("a.py")], { input: 500, cacheRead: 200_000, output: 1 });
  const L2 = { ...L, policy: { ...twin, no_switch: { ...twin.no_switch, max_payback_calls: 0 } } };
  const r = await routeRequest(
    { reason: "continuation", messages: c.messages, state: { phase: "plan", tier: 3, last_switch_call: 0 } },
    { loaded: L2, engine: rulesEngine, now: () => c.messages.at(-1)!.timestamp! + 5_000, compactedSinceLastCall: () => false, lastLatencyMs: () => null },
  );
  // With max_payback_calls 0 any switch that costs more now than staying is held.
  assert.deepEqual(r.decision!.held_by, ["NS-2"]);
  assert.equal(r.tier, 3);
  assert.equal(r.decision!.phase, "plan", "the handover is retried later");
});

test("CE-1: over the cost ceiling, cap at tier 2 (floors still win)", async () => {
  const c = new Convo().user().call(GEMINI, [read("a.py")], { input: 450_000, output: 5_000 }).call(GEMINI, [read("b.py")], { input: 450_000, output: 5_000 }); // ~$0.30 list
  const r = await route(c.messages, { phase: "build", tier: 3, last_switch_call: 0 }, fixed(4));
  assert.ok(r.decision!.rules_fired.includes("CE-1"));
  assert.equal(r.tier, 2);
});

test("LT-1: a slow last call lowers the effort on the same model", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [read("b.py")]).call(NEMO, [read("c.py")]);
  const r = await route(c.messages, build(2, 1), fixed(2), {}, 45_000);
  assert.equal(r.tier, 1);
  assert.ok(r.decision!.rules_fired.includes("LT-1"));
});

test("FB-1: the first strong-model failure is retried on Gemini; the second in a row goes to the cheap model", async () => {
  const c = new Convo().user().call(GEMINI, [read("a.py")]);
  const retry = { reason: "retry" as const, failed: { model: { provider: "google", id: "gemini-3.5-flash-lite" }, thinkingLevel: "medium", message: { errorMessage: "503 UNAVAILABLE" } } };
  const first = await route(c.messages, { phase: "plan", tier: 3, last_switch_call: 0 }, rulesEngine, retry);
  assert.equal(first.provider, "google");
  assert.deepEqual(first.decision!.rules_fired, []);
  assert.equal(first.state!.strong_failures, 1);
  const second = await route(c.messages, first.state, rulesEngine, retry);
  assert.equal(second.provider, "nvidia");
  assert.deepEqual(second.decision!.rules_fired, ["FB-1"]);
  assert.equal(second.state!.strong_failures, undefined, "the count resets after the fallback");
  assert.match(String((second.record!.failed as any).error), /503/);
  const ok = await route(c.messages, first.state, rulesEngine);
  assert.equal(ok.state!.strong_failures, undefined, "a normal call clears the count");
});

test("direct requests (compaction summaries) go to tier 1 and leave the state alone", async () => {
  const r = await route(new Convo().user().messages, build(2), rulesEngine, { reason: "direct" });
  assert.equal(r.tier, 1);
  assert.equal(r.state, undefined);
  assert.equal(r.record, null);
});

test("NS-3: a step down waits until the current tier has served 5 calls (practice: 13 effort switches -> 7)", async () => {
  // Stepped up to tier 2 at call 2; calls 3-4 are clean, the engine says tier 1 -> held.
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [bash("make", false)]).call(NEMO, [read("b.py")]).call(NEMO, [read("c.py")]);
  const r = await route(c.messages, build(2, 2), fixed(1)); // stepped up at call 2; 2 calls at tier 2 so far
  assert.equal(r.tier, 2);
  assert.deepEqual(r.decision!.held_by, ["NS-3"]);
  // Five calls after the step up the same advice is followed.
  for (let i = 0; i < 4; i++) c.call(NEMO, [edit(`d${i}.py`)]); // edits = progress, so UP-4 stays quiet
  const r2 = await route(c.messages, build(2, 2), fixed(1));
  assert.equal(r2.tier, 1);
  assert.deepEqual(r2.decision!.held_by, []);
  // Going UP is never held by NS-3.
  const up = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [bash("make", false)]).call(NEMO, [bash("make", false)]).call(NEMO, [read("x.py")]);
  const r3 = await route(up.messages, build(1, 2), fixed(1));
  assert.equal(r3.tier, 2);
});

test("NS-3 does not hold the cost cap (CE-1)", async () => {
  const c = new Convo().user().call(GEMINI, [read("a.py")], { input: 450_000, output: 5_000 }).call(GEMINI, [read("b.py")], { input: 450_000, output: 5_000 })
    .call(GEMINI, [read("c.py")]).call(GEMINI, [read("d.py")]);
  const r = await route(c.messages, { phase: "build", tier: 3, last_switch_call: 2 }, fixed(4)); // 2 calls since the last switch
  assert.ok(r.decision!.rules_fired.includes("CE-1"));
  assert.deepEqual(r.decision!.held_by, []);
  assert.equal(r.tier, 2);
});

test("route_decision records identical_calls for LP-1", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]);
  for (let i = 0; i < 5; i++) c.call(NEMO, [{ name: "finish", args: {}, isError: true, text: "Tool finish not found" }]);
  const r = await route(c.messages, build(1, 1), fixed(1));
  assert.equal((r.record!.engine_input as any).identical_calls, 5);
  assert.equal(r.features!.identical_calls, 5);
});

test("NS-3 does not hold LT-1: a slow call lowers the effort at once", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [read("b.py")]).call(NEMO, [read("c.py")]).call(NEMO, [read("d.py")]);
  const r = await route(c.messages, build(2, 2), fixed(2), {}, 60_000);
  assert.ok(r.decision!.rules_fired.includes("LT-1"));
  assert.equal(r.tier, 1);
});

test("HB-1 mechanism: a user message (the hand-back note) ends the turn, so XP-1 no longer keeps the strong model out", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [edit("b.py")]).call(NEMO, [bash("pytest", false, "2 failed")]).call(NEMO, [bash("pytest", false, "2 failed")]);
  const before = await route(c.messages, build(2, 1), fixed(3));
  assert.equal(before.tier, 2, "XP-1: still the cheap model inside this turn");
  assert.equal(before.decision!.needs_delegate, true);
  // Pi passes the steer note to route() as a user message (docs/probes/phase5: other_provider_tool_calls_this_turn
  // became [] at the next call, and Gemini accepted that request).
  c.user("[pi-route HB-1] Routing note, not a new instruction: ...");
  const after = await route(c.messages, build(2, 1), fixed(3));
  assert.equal(after.tier, 3);
  assert.equal(after.provider, "google");
  assert.equal(after.decision!.needs_delegate, false);
  assert.ok(!after.decision!.rules_fired.includes("XP-1"));
  assert.equal(after.decision!.estimate!.kind, "cache_lost", "priced like any model switch");
});

test("HB-1 commits: after the note the next call goes to the strong model even if the signals are quiet; NS-1 does not undo it", async () => {
  const c = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [edit("b.py")]).call(NEMO, [read("c.py")]);
  c.user("[pi-route HB-1] Routing note, not a new instruction: ...");
  const lastTs = c.messages.at(-1)!.timestamp!;
  const deps = { loaded: L, engine: fixed(1), now: () => lastTs + 5_000, compactedSinceLastCall: () => false, lastLatencyMs: () => null };
  const state = build(1, 2); // a switch 1 call ago: NS-1 would hold any other move
  const without = await routeRequest({ reason: "continuation", messages: c.messages, state }, deps);
  assert.equal(without.tier, 1, "quiet signals alone: stay cheap");
  const r = await routeRequest({ reason: "continuation", messages: c.messages, state }, { ...deps, handbackPending: () => true });
  assert.equal(r.tier, 3);
  assert.equal(r.provider, "google");
  assert.ok(r.decision!.rules_fired.includes("HB-1"));
  assert.deepEqual(r.decision!.held_by, []);
  // Still inside the cheap model's turn (note not delivered yet): XP-1 wins, nothing is forced.
  const d = new Convo().user().call(GEMINI, [edit("a.py")]).call(NEMO, [edit("b.py")]);
  const blocked = await routeRequest({ reason: "continuation", messages: d.messages, state }, { ...deps, handbackPending: () => true });
  assert.equal(blocked.provider, "nvidia");
  assert.ok(!blocked.decision!.rules_fired.includes("HB-1"));
});
