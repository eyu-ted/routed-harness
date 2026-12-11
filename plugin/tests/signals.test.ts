import assert from "node:assert/strict";
import { test } from "node:test";
import { computeFeatures, listSpendUsd, pathHasDir } from "../src/signals.ts";
import { Convo, GEMINI, NEMO, bash, edit, loaded, read } from "./helpers.ts";

const policy = loaded().policy;

test("failed commands are counted in the rule's window (UP-1: last 3 calls)", () => {
  const c = new Convo().user();
  c.call(NEMO, [bash("ls", false)]).call(NEMO, [bash("make", false)]).call(NEMO, [bash("ls")]);
  assert.equal(computeFeatures(c.messages, policy).failed_commands, 2);
  c.call(NEMO, [bash("ls")]).call(NEMO, [bash("ls")]);
  assert.equal(computeFeatures(c.messages, policy).failed_commands, 0, "older failures leave the window");
});

test("failing tests after an edit; a passing run resets it", () => {
  const c = new Convo().user();
  c.call(NEMO, [bash("python -m pytest -q", false, "1 failed, 3 passed")]);
  assert.equal(computeFeatures(c.messages, policy).failing_tests_after_edit, 0, "no edit yet");
  c.call(NEMO, [edit("src/a.py")]).call(NEMO, [bash("python -m pytest -q", true, "=== 1 failed, 3 passed ===")]);
  assert.equal(computeFeatures(c.messages, policy).failing_tests_after_edit, 1, "pytest output with failures counts even with exit 0");
  c.call(NEMO, [bash("pytest tests/test_a.py", false)]);
  assert.equal(computeFeatures(c.messages, policy).failing_tests_after_edit, 2);
  c.call(NEMO, [bash("pytest", true, "4 passed")]);
  assert.equal(computeFeatures(c.messages, policy).failing_tests_after_edit, 0);
});

test("test runs are recognised by common names (run_tests.py too); a completed delegation is progress", () => {
  const c = new Convo().user().call(NEMO, [edit("a.py")]).call(NEMO, [bash("python3 run_tests.py", false, "1 failed")]);
  assert.equal(computeFeatures(c.messages, policy).failing_tests_after_edit, 1);
  c.call(NEMO, [read("b.py")]).call(NEMO, [{ name: "delegate", args: { goal: "fix b" }, text: "Delegated sub-task completed" }]);
  assert.equal(computeFeatures(c.messages, policy).calls_without_progress, 0);
});

test("repeat edits, calls without progress, clean streak", () => {
  const c = new Convo().user();
  c.call(NEMO, [edit("a.py")]).call(NEMO, [edit("a.py")]).call(NEMO, [edit("a.py", false)]);
  let f = computeFeatures(c.messages, policy);
  assert.equal(f.repeat_edits_same_file, 3, "failed edit attempts count too");
  assert.equal(f.clean_streak_calls, 0);
  c.call(NEMO, [read("b.py")]).call(NEMO, [bash("ls")]).call(NEMO, [read("c.py")]);
  f = computeFeatures(c.messages, policy);
  assert.equal(f.calls_without_progress, 4, "4 calls since the last successful edit");
  assert.equal(f.clean_streak_calls, 3);
});

test("sensitive paths match a folder name, not a substring or the file name", () => {
  assert.equal(pathHasDir("/repo/src/payments/charge.py", ["payments"]), true);
  assert.equal(pathHasDir("auth/token.py", ["auth"]), true);
  assert.equal(pathHasDir("src/author/x.py", ["auth"]), false);
  assert.equal(pathHasDir("src/auth.py", ["auth"]), false);
  const c = new Convo().user().call(GEMINI, [read("src/payments/charge.py")]);
  assert.deepEqual(computeFeatures(c.messages, policy).sensitive, [{ floor_id: "FL-1", path: "src/payments/charge.py" }]);
});

test("strong-model facts and XP-1: other providers' tool calls in this turn only", () => {
  const c = new Convo().user().call(GEMINI, [read("a.py")]).call(GEMINI, [edit("a.py")]);
  let f = computeFeatures(c.messages, policy);
  assert.equal(f.strong_calls, 2);
  assert.equal(f.strong_edits, 1);
  assert.deepEqual(f.other_provider_tool_calls_this_turn, []);
  c.call(NEMO, [bash("pytest")]);
  f = computeFeatures(c.messages, policy);
  assert.deepEqual(f.other_provider_tool_calls_this_turn, ["nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"]);
  c.user("next question");
  assert.deepEqual(computeFeatures(c.messages, policy).other_provider_tool_calls_this_turn, [], "a new user turn starts clean");
});

test("failed (error) assistant messages are not calls; cache facts come from the latest call", () => {
  const c = new Convo().user().call(NEMO, [bash("ls")], { input: 2000, cacheRead: 30000, output: 120 }).call(NEMO, [], { error: true });
  const f = computeFeatures(c.messages, policy);
  assert.equal(f.calls, 1);
  assert.equal(f.prompt_tokens_last, 32000);
  assert.equal(f.new_tokens_est, 120 + 1, "output + tool result chars/4 ('OK\\n' = 1 token)");
});

test("list spend uses cached and uncached prices", () => {
  const c = new Convo().user().call(GEMINI, [], { input: 10_000, cacheRead: 40_000, output: 1_000 });
  const usd = listSpendUsd(c.messages, (id) => loaded().prices.models[id]);
  // 10K x 0.30 + 40K x 0.03 + 1K x 2.50, per 1M
  assert.equal(Math.round(usd * 1e6), Math.round(10_000 * 0.3 + 40_000 * 0.03 + 1_000 * 2.5));
});

test("LP-1 signal: the same call with the same output repeated (`finish {}` in practice B sphinx) is counted", () => {
  const finish = { name: "finish", args: {}, isError: true, text: "Tool finish not found" };
  const c = new Convo().user().call(NEMO, [bash("pytest")]);
  for (let i = 0; i < 5; i++) c.call(NEMO, [finish]);
  assert.equal(computeFeatures(c.messages, policy).identical_calls, 5);
  // Same tool, other arguments: a different call.
  c.call(NEMO, [{ ...finish, args: { summary: "done" } }]);
  assert.equal(computeFeatures(c.messages, policy).identical_calls, 1);
  // Argument order does not matter.
  const d = new Convo().user()
    .call(NEMO, [{ name: "edit", args: { path: "a.py", x: 1 }, isError: true, text: "no" }])
    .call(NEMO, [{ name: "edit", args: { x: 1, path: "a.py" }, isError: true, text: "no" }]);
  assert.equal(computeFeatures(d.messages, policy).identical_calls, 2);
  // A different result ends the streak.
  d.call(NEMO, [{ name: "edit", args: { path: "a.py", x: 1 }, text: "ok" }]);
  assert.equal(computeFeatures(d.messages, policy).identical_calls, 1);
  // A call that does not fail but always prints the same thing is a loop too (live check, docs/probes/phase5).
  const g = new Convo().user();
  for (let i = 0; i < 5; i++) g.call(NEMO, [bash('finish; echo "exit code: $?"', true, "finish: command not found\nexit code: 127\n")]);
  assert.equal(computeFeatures(g.messages, policy).identical_calls, 5);
  // Same command, new output (tests after an edit): not a loop.
  g.call(NEMO, [bash('finish; echo "exit code: $?"', true, "other output\n")]);
  assert.equal(computeFeatures(g.messages, policy).identical_calls, 1);
  // Failing calls that differ (a model trying different commands) never reach the guard.
  const e = new Convo().user();
  for (let i = 0; i < 6; i++) e.call(NEMO, [bash(`pytest -k t${i}`, false)]);
  assert.equal(computeFeatures(e.messages, policy).identical_calls, 1);
});
