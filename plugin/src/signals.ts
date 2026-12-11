// Signals: what the session is telling us, computed ONLY from Pi's message list (tool calls, tool results,
// usage). Never from the task text, so a sentence in an issue cannot fake a signal.
// Pure functions (no Pi imports), unit-tested with synthetic messages.
import type { Policy, Role } from "./policy-loader.ts";

// The parts of Pi's message shapes we read (pi-ai Message; checked against real session files in docs/probes/).
export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}
export interface Msg {
  role: string;
  content?: unknown;
  provider?: string;
  model?: string;
  thinkingLevel?: string;
  usage?: Usage;
  stopReason?: string;
  errorMessage?: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  timestamp?: number;
}

export interface ToolResultInfo {
  name: string;
  isError: boolean;
  text: string;
  path: string | null; // file path for read/edit/write
  command: string | null; // bash command
  key: string | null; // tool name + arguments of the call that produced it (LP-1 compares these)
}

// One successful LLM call (assistant message) and the tool results it led to.
export interface CallInfo {
  index: number; // 1-based over successful calls in the session
  provider: string;
  model: string;
  thinkingLevel: string | null;
  usage: Usage;
  timestamp: number | null;
  inCurrentTurn: boolean; // after the latest user message
  toolCalls: { name: string; path: string | null; command: string | null; key: string }[];
  results: ToolResultInfo[];
}

const EDIT_TOOLS = new Set(["edit", "write"]);
const PATH_TOOLS = new Set(["read", "edit", "write"]);

// A bash command that runs tests. Broad on purpose; false positives only make the router more careful.
const TEST_COMMAND = /\b(pytest|py\.test|unittest|tox|nox|nosetests|go test|cargo test|jest|vitest|mocha|mvn( -\S+)* test|gradle\w* test|make test|npm (run )?test|yarn test|pnpm test|\w*tests?\w*\.py)\b/; // the last part: test_x.py, x_test.py, run_tests.py, tests.py
// Test output that shows failures.
const TEST_FAILED = /(\b\d+ (failed|errors?)\b|\bFAILED\b|^FAIL\b|AssertionError|Traceback \(most recent call last\)|\bERRORS?\b)/m;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: any) => (b && b.type === "text" && typeof b.text === "string" ? b.text : ""))
    .join("\n");
}

// Stable text form of a tool call (object keys sorted), so two identical calls compare equal.
const stable = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(",")}}`
  : JSON.stringify(v) ?? "null";
export const callKey = (name: string, args: unknown) => `${name} ${stable(args ?? {})}`;

const isOk = (m: Msg) => m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted";

// Turn Pi's message list into per-call records.
export function collectCalls(messages: readonly Msg[]): CallInfo[] {
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  const calls: CallInfo[] = [];
  const byToolCallId = new Map<string, { call: CallInfo; name: string; path: string | null; command: string | null; key: string }>();
  messages.forEach((m, i) => {
    if (isOk(m)) {
      const call: CallInfo = {
        index: calls.length + 1,
        provider: m.provider ?? "unknown",
        model: m.model ?? "unknown",
        thinkingLevel: m.thinkingLevel ?? null,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...(m.usage ?? {}) },
        timestamp: m.timestamp ?? null,
        inCurrentTurn: i > lastUser,
        toolCalls: [],
        results: [],
      };
      if (Array.isArray(m.content)) {
        for (const b of m.content as any[]) {
          if (b?.type !== "toolCall") continue;
          const args = b.arguments ?? {};
          const path = PATH_TOOLS.has(b.name) && typeof args.path === "string" ? args.path : null;
          const command = b.name === "bash" && typeof args.command === "string" ? args.command : null;
          const key = callKey(b.name, args);
          call.toolCalls.push({ name: b.name, path, command, key });
          if (typeof b.id === "string") byToolCallId.set(b.id, { call, name: b.name, path, command, key });
        }
      }
      calls.push(call);
    } else if (m.role === "toolResult") {
      const origin = m.toolCallId ? byToolCallId.get(m.toolCallId) : undefined;
      const target = origin?.call ?? calls[calls.length - 1];
      if (!target) return;
      target.results.push({
        name: m.toolName ?? origin?.name ?? "unknown",
        isError: m.isError === true,
        text: textOf(m.content),
        path: origin?.path ?? null,
        command: origin?.command ?? null,
        key: origin?.key ?? null,
      });
    }
  });
  return calls;
}

// True when one folder of the path has one of these names (payments/x.py, /repo/src/auth/t.py).
export function pathHasDir(path: string, dirs: readonly string[]): boolean {
  const parts = path.split(/[\\/]+/).slice(0, -1); // folders only, not the file name
  return parts.some((p) => dirs.includes(p));
}

export interface Features {
  calls: number; // successful LLM calls so far in the session
  calls_this_turn: number;
  // step-up signals (values the policy compares with at_least)
  failed_commands: number; // bash results with an error, in the rule's window
  failing_tests_after_edit: number; // consecutive failing test runs at the end, after the latest edit
  repeat_edits_same_file: number; // most edits of one file, in the rule's window
  calls_without_progress: number; // calls since the last successful edit or test run
  // step-down signal
  clean_streak_calls: number; // latest calls in a row with no failed tool result
  // loop guard (LP-1)
  identical_calls: number; // the latest tool results in a row from the same call (name + arguments) with the same output
  // floors
  sensitive: { floor_id: string; path: string }[];
  // plan/build facts
  strong_calls: number; // calls served by the strong model
  strong_edits: number; // successful edits made by the strong model
  // XP-1: another provider's tool calls in this turn (Gemini rejects them; platform-notes 0.5b)
  other_provider_tool_calls_this_turn: string[];
  // cache facts for the pricer (from the latest call)
  last: { provider: string; model: string; thinkingLevel: string | null; timestamp: number | null; usage: Usage } | null;
  prompt_tokens_last: number; // input + cacheRead + cacheWrite of the latest call (the cacheable prefix)
  new_tokens_est: number; // its output + tool results since (chars/4): not cached yet
  avg_output_tokens: number;
  avg_new_tokens_per_call: number;
}

const windowOf = <T>(arr: T[], n: number | undefined) => (n ? arr.slice(-n) : arr);

export function computeFeatures(messages: readonly Msg[], policy: Policy): Features {
  const calls = collectCalls(messages);
  const strong = policy.models.strong;
  const ruleWindow = (signal: string) => policy.step_up.find((r) => r.signal === signal)?.window_calls;

  const isFailedCommand = (r: ToolResultInfo) => r.name === "bash" && r.isError;
  const failed_commands = windowOf(calls, ruleWindow("failed_commands"))
    .flatMap((c) => c.results)
    .filter(isFailedCommand).length;

  // Test runs and edits in order.
  const events: { kind: "edit" | "test"; failed: boolean; call: number }[] = [];
  for (const c of calls) {
    for (const r of c.results) {
      // A completed delegation changed files on the parent's behalf: progress, like an edit.
      if ((EDIT_TOOLS.has(r.name) || r.name === "delegate") && !r.isError) events.push({ kind: "edit", failed: false, call: c.index });
      if (r.name === "bash" && r.command && TEST_COMMAND.test(r.command)) {
        events.push({ kind: "test", failed: r.isError || TEST_FAILED.test(r.text), call: c.index });
      }
    }
  }
  let failing_tests_after_edit = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.kind === "test" && ev.failed) failing_tests_after_edit++;
    else if (ev.kind === "test") { failing_tests_after_edit = 0; break; }
    else break; // reached the latest edit
  }
  if (!events.some((e) => e.kind === "edit")) failing_tests_after_edit = 0;

  const editCounts = new Map<string, number>();
  for (const c of windowOf(calls, ruleWindow("repeat_edits_same_file"))) {
    for (const t of c.toolCalls) if (EDIT_TOOLS.has(t.name) && t.path) editCounts.set(t.path, (editCounts.get(t.path) ?? 0) + 1);
  }
  const repeat_edits_same_file = Math.max(0, ...editCounts.values());

  const lastProgress = events.length ? events[events.length - 1].call : 0;
  const calls_without_progress = calls.length - lastProgress;

  let clean_streak_calls = 0;
  for (let i = calls.length - 1; i >= 0; i--) {
    if (calls[i].results.some((r) => r.isError)) break;
    clean_streak_calls++;
  }

  // LP-1: the same call giving the same output again and again teaches the model nothing new. Practice B sphinx:
  // `finish {}` -> "Tool finish not found" 488 times in a row; a live check (docs/probes/phase5) looped on
  // `finish; echo "exit code: $?"`, which does not fail. In every other practice session the longest run is 1.
  const results = calls.flatMap((c) => c.results);
  let identical_calls = 0;
  const lastR = results.length ? results[results.length - 1] : null;
  for (let i = results.length - 1; i >= 0 && lastR !== null && lastR.key !== null; i--) {
    const r = results[i];
    if (r.key !== lastR.key || r.text !== lastR.text || r.isError !== lastR.isError) break;
    identical_calls++;
  }

  const sensitive: Features["sensitive"] = [];
  for (const fl of policy.floors) {
    for (const c of calls) {
      for (const t of c.toolCalls) {
        if (t.path && pathHasDir(t.path, fl.path_dirs) && !sensitive.some((s) => s.floor_id === fl.id && s.path === t.path)) {
          sensitive.push({ floor_id: fl.id, path: t.path });
        }
      }
    }
  }

  const isStrong = (c: CallInfo) => c.provider === strong.provider && c.model === strong.id;
  const strong_calls = calls.filter(isStrong).length;
  const strong_edits = calls.filter(isStrong).flatMap((c) => c.results).filter((r) => EDIT_TOOLS.has(r.name) && !r.isError).length;

  const other = new Set<string>();
  for (const c of calls) if (c.inCurrentTurn && c.toolCalls.length && c.provider !== strong.provider) other.add(`${c.provider}/${c.model}`);

  const lastCall = calls[calls.length - 1] ?? null;
  const prompt_tokens_last = lastCall ? lastCall.usage.input + lastCall.usage.cacheRead + lastCall.usage.cacheWrite : 0;
  const resultChars = lastCall ? lastCall.results.reduce((n, r) => n + r.text.length, 0) : 0;
  const new_tokens_est = lastCall ? lastCall.usage.output + Math.ceil(resultChars / 4) : 0;

  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const growth: number[] = [];
  for (let i = 1; i < calls.length; i++) {
    const p = (c: CallInfo) => c.usage.input + c.usage.cacheRead + c.usage.cacheWrite;
    growth.push(Math.max(0, p(calls[i]) - p(calls[i - 1])));
  }

  return {
    calls: calls.length,
    calls_this_turn: calls.filter((c) => c.inCurrentTurn).length,
    failed_commands,
    failing_tests_after_edit,
    repeat_edits_same_file,
    calls_without_progress,
    clean_streak_calls,
    identical_calls,
    sensitive,
    strong_calls,
    strong_edits,
    other_provider_tool_calls_this_turn: [...other],
    last: lastCall
      ? { provider: lastCall.provider, model: lastCall.model, thinkingLevel: lastCall.thinkingLevel, timestamp: lastCall.timestamp, usage: lastCall.usage }
      : null,
    prompt_tokens_last,
    new_tokens_est,
    avg_output_tokens: Math.round(avg(calls.map((c) => c.usage.output))),
    avg_new_tokens_per_call: Math.round(avg(growth)),
  };
}

// Spend so far at list prices (USD), from reported usage. Used by the cost ceiling (CE-1) and the receipt.
export function listSpendUsd(messages: readonly Msg[], priceOf: (modelId: string) => { input: number; output: number; cache_read: number } | undefined): number {
  let usd = 0;
  for (const c of collectCalls(messages)) {
    const p = priceOf(c.model);
    if (!p) continue;
    usd += (c.usage.input * p.input + c.usage.cacheWrite * p.input + c.usage.cacheRead * p.cache_read + c.usage.output * p.output) / 1e6;
  }
  return usd;
}

export const roleOfModel = (policy: Policy, provider: string, model: string): Role | null =>
  provider === policy.models.strong.provider && model === policy.models.strong.id
    ? "strong"
    : provider === policy.models.cheap.provider && model === policy.models.cheap.id
      ? "cheap"
      : null;
