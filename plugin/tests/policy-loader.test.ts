import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPricesCoverPolicy, parsePolicy, parsePrices, PolicyError } from "../src/policy-loader.ts";
import { POLICY_TEXT, PRICES_TEXT } from "./helpers.ts";

test("the shipped policy.yaml and prices.yaml load and agree", () => {
  const p = parsePolicy(POLICY_TEXT);
  const prices = parsePrices(PRICES_TEXT);
  checkPricesCoverPolicy(p, prices);
  assert.equal(p.version, "1.3.0");
  assert.deepEqual(p.delegate, { id: "DL-1", tier: 3, refuse_from_tier: 3, timeout_s: 900 });
  assert.equal(p.engine.name, "rules");
  assert.deepEqual(p.tiers[1], { model: "cheap", effort: "low" });
  assert.equal(p.start.tier, 3);
  assert.ok(p.step_up.length >= 2, "brief: at least 2 step-up signals");
  assert.equal(p.floors[0].id, "FL-1");
  assert.equal(prices.models["gemini-3.5-flash-lite"].effort_change_keeps_cache, false);
  assert.equal(prices.models["nvidia/nemotron-3.5-lightning-30b-a3b"].effort_change_keeps_cache, true);
});

test("strict: an unknown key is an error, not ignored (interim scenario S1)", () => {
  assert.throws(() => parsePolicy(POLICY_TEXT + "\nfloor_typo: 3\n"), (e: unknown) => e instanceof PolicyError && /floor_typo: unknown key/.test(e.message));
});

test("strict: a missing section is an error, never a silent default", () => {
  const noFloors = POLICY_TEXT.replace(/^floors:[\s\S]*?(?=^# XP-1)/m, "");
  assert.throws(() => parsePolicy(noFloors), /floors: missing/);
});

test("strict: bad values name their exact place", () => {
  assert.throws(() => parsePolicy(POLICY_TEXT.replace("min_tier: 3", "min_tier: 7")), /floors\[0\]\.min_tier/);
  assert.throws(() => parsePolicy(POLICY_TEXT.replace("signal: failed_commands", "signal: vibes")), /step_up\[0\]\.signal: expected one of/);
  assert.throws(() => parsePolicy(POLICY_TEXT.replace("name: rules", "name: oracle")), /engine\.name/);
  assert.throws(() => parsePolicy(POLICY_TEXT.replace("{ id: UP-2,", "{ id: UP-1,")), /duplicate rule id UP-1/);
  assert.throws(() => parsePolicy(POLICY_TEXT.replace("path_dirs: [payments, auth]", "path_dirs: [src/payments]")), /one folder name/);
  assert.throws(() => parsePolicy("version: [unclosed"), /not valid YAML/);
});

test("prices must cover both pool models", () => {
  const p = parsePolicy(POLICY_TEXT.replace("id: gemini-3.5-flash-lite", "id: gemini-9-ultra"));
  assert.throws(() => checkPricesCoverPolicy(p, parsePrices(PRICES_TEXT)), /no entry for models.strong/);
});

test("Phase 5 settings are required too: NS-3, HB-1, LP-1", () => {
  assert.throws(() => parsePolicy(POLICY_TEXT.replace(/^loop_guard:.*$/m, "")), /loop_guard: missing/);
  assert.throws(() => parsePolicy(POLICY_TEXT.replace(/^handback:.*$/m, "")), /handback: missing/);
  assert.throws(() => parsePolicy(POLICY_TEXT.replace(/^  min_calls_before_step_down:.*$/m, "")), /min_calls_before_step_down: missing/);
  assert.throws(() => parsePolicy(POLICY_TEXT.replace("identical_calls: 5", "identical_calls: 1")), /loop_guard.identical_calls/);
  const p = parsePolicy(POLICY_TEXT);
  assert.equal(p.loop_guard.id, "LP-1");
  assert.equal(p.handback.id, "HB-1");
  assert.equal(p.no_switch.min_calls_before_step_down, 5);
});
