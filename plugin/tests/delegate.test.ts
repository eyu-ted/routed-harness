import assert from "node:assert/strict";
import { test } from "node:test";
import { decideDelegate, renderSpec, reportForParent, runChild, type Spec } from "../src/delegate.ts";
import type { Tier } from "../src/policy-loader.ts";
import { loaded } from "./helpers.ts";

const L = loaded();
const priceOf = (t: Tier) => L.prices.models[L.policy.models[L.policy.tiers[t].model].id];
const spec = (files: string[] = ["calc.py"]): Spec => ({
  goal: "Make add() return a + b",
  files: files.map((path) => ({ path, why: "has the bug" })),
  known_facts: ["test_add fails: 2 + 3 gave -1"],
  constraints: ["do not change the tests"],
  done_when: "python3 run_tests.py prints all passed",
  return: "the diff and the test output",
});

test("the child sees only the spec: every field, nothing else", () => {
  const text = renderSpec(spec());
  for (const s of ["Make add() return a + b", "calc.py: has the bug", "2 + 3 gave -1", "do not change the tests", "prints all passed", "the diff and the test output"]) {
    assert.ok(text.includes(s), s);
  }
  assert.match(text, /You start fresh/);
});

test("DL-1: the child gets tier 3 (strong); a cold start is priced from the spec size", () => {
  const d = decideDelegate(L.policy, spec(), 1, priceOf, 0.0001);
  assert.equal(d.ok, true);
  assert.equal(d.tier, 3);
  assert.deepEqual(d.rules_fired, ["DL-1"]);
  assert.ok(d.estimate.child_prompt_tokens_est > 1300);
  assert.equal(d.estimate.child_first_call_usd, Math.round(((d.estimate.child_prompt_tokens_est * 0.3) / 1e6) * 1e8) / 1e8);
  assert.equal(d.estimate.parent_next_call_usd, 0.0001);
});

test("a floor path in the spec is recorded and keeps the child at least at the floor tier", () => {
  const d = decideDelegate(L.policy, spec(["payments/fee.py"]), 2, priceOf, null);
  assert.equal(d.tier, 3);
  assert.deepEqual(d.rules_fired, ["DL-1", "FL-1"]);
  assert.deepEqual(d.floors, [{ id: "FL-1", path: "payments/fee.py" }]);
});

test("refused when the parent already runs on the strong model (refuse_from_tier 3)", () => {
  const d = decideDelegate(L.policy, spec(), 3, priceOf, null);
  assert.equal(d.ok, false);
  assert.equal(d.refused_by, "DL-1");
  assert.equal(decideDelegate(L.policy, spec(), null, priceOf, null).ok, true, "routing off: allowed");
});

// A fake child: prints Pi-style JSON events, like `pi --mode json -p` does.
const fake = (body: string) => ({ command: process.execPath, args: ["-e", body], cwd: process.cwd(), env: process.env });
const assistant = (text: string, stop = "stop", extra = "") =>
  `console.log(JSON.stringify({type:"message_end",message:{role:"assistant",provider:"google",model:"gemini-3.5-flash-lite",thinkingLevel:"medium",stopReason:"${stop}"${extra},usage:{input:1500,output:80,cacheRead:0,cacheWrite:0},content:[{type:"text",text:${JSON.stringify(text)}}]}}));`;

test("runChild: reads message_end events, adds usage, keeps the final text", async () => {
  const r = await runChild({ ...fake(`console.log("not json"); ${assistant("looking", "toolUse")} ${assistant("Fixed add(); all passed.")}`), timeoutMs: 10_000 });
  assert.equal(r.status, "completed");
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[0].usage.input, 1500);
  assert.equal(r.finalText, "Fixed add(); all passed.");
  assert.match(reportForParent(r, "google/gemini-3.5-flash-lite"), /completed on google\/gemini-3.5-flash-lite \(2 calls/);
});

test("runChild: a provider error, a non-zero exit, and a timeout are failures, never 'completed'", async () => {
  const err = await runChild({ ...fake(assistant("", "error", ',errorMessage:"503 UNAVAILABLE"')), timeoutMs: 10_000 });
  assert.equal(err.status, "failed");
  assert.match(String(err.errorMessage), /503/);
  const exit = await runChild({ ...fake(`${assistant("half done")} process.exit(3)`), timeoutMs: 10_000 });
  assert.equal(exit.status, "failed");
  assert.match(String(exit.errorMessage), /code 3/);
  const slow = await runChild({ ...fake("setTimeout(() => {}, 60_000)"), timeoutMs: 300 });
  assert.equal(slow.status, "timeout");
  assert.match(reportForParent(slow, "x"), /did NOT complete \(timeout/);
});
