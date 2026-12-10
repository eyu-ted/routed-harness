// Delegate (level 2): the parent writes a spec; a child Pi process starts with ONLY that spec (not the parent's
// history), on the tier the policy picks, and reports back. This is the only place pi-route assembles context.
//
// The child-process part (spawn `pi --mode json -p`, read `message_end` events from stdout, add up usage) is
// adapted from Pi's own example, examples/extensions/subagent/index.ts (MIT, @earendil-works/pi-coding-agent
// 1.8.0). Our parts: the spec format, the level-2 decision with floors and price, and the trace records.
// No Pi imports here, so tests can run it against a fake child process.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import type { ModelPrice, Policy, Tier } from "./policy-loader.ts";
import { pathHasDir, type Usage } from "./signals.ts";

export interface Spec {
  goal: string;
  files: { path: string; why: string }[];
  known_facts: string[];
  constraints: string[];
  done_when: string;
  return: string;
}

// The whole of what the child is told. Nothing from the parent's conversation is added.
export function renderSpec(s: Spec): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "- (none)");
  return [
    "You are doing one delegated sub-task for another coding agent. You start fresh: everything you are told is below.",
    "",
    `## Goal\n${s.goal}`,
    "",
    `## Files\n${s.files.length ? s.files.map((f) => `- ${f.path}: ${f.why}`).join("\n") : "- (none given; find them)"}`,
    "",
    `## Known facts\n${list(s.known_facts)}`,
    "",
    `## Constraints\n${list(s.constraints)}`,
    "",
    `## Done when\n${s.done_when}`,
    "",
    `## Report back\n${s.return}`,
    "",
    "Do the work with your tools, check the 'done when' condition yourself, then end with a short report as asked.",
  ].join("\n");
}

// A fresh Pi session's first request in our runs was 1,310-1,314 input tokens (docs/probes/phase2) before the task.
export const FRESH_SESSION_TOKENS = 1300;

export interface DelegateDecision {
  ok: boolean;
  refused_by: string | null; // DL-1 when the parent already runs on a strong tier
  tier: Tier;
  rules_fired: string[];
  floors: { id: string; path: string }[];
  estimate: {
    child_first_call_usd: number; // cold cache: system prompt + spec at the child's input price
    child_prompt_tokens_est: number;
    parent_next_call_usd: number | null; // what the parent's next call costs if it does the work itself
    note: string;
  };
}

export function decideDelegate(
  policy: Policy,
  spec: Spec,
  parentTier: Tier | null,
  priceOf: (t: Tier) => ModelPrice,
  parentNextCallUsd: number | null,
): DelegateDecision {
  const fired = [policy.delegate.id];
  let t: Tier = policy.delegate.tier;
  const floors: { id: string; path: string }[] = [];
  for (const fl of policy.floors) {
    for (const f of spec.files) {
      if (pathHasDir(f.path, fl.path_dirs)) {
        floors.push({ id: fl.id, path: f.path });
        if (t < fl.min_tier) t = fl.min_tier;
        if (!fired.includes(fl.id)) fired.push(fl.id);
      }
    }
  }
  const tokens = FRESH_SESSION_TOKENS + Math.ceil(renderSpec(spec).length / 4);
  const estimate = {
    child_first_call_usd: Math.round(((tokens * priceOf(t).input) / 1e6) * 1e8) / 1e8,
    child_prompt_tokens_est: tokens,
    parent_next_call_usd: parentNextCallUsd,
    note: "child cache is cold anyway (new session): no switch penalty beyond its first call",
  };
  const refused = parentTier !== null && parentTier >= policy.delegate.refuse_from_tier;
  return { ok: !refused, refused_by: refused ? policy.delegate.id : null, tier: t, rules_fired: fired, floors, estimate };
}

// ---------- the child process ----------

export interface ChildCall {
  provider: string;
  model: string;
  thinkingLevel: string | null;
  usage: Usage;
  stopReason: string | null;
  errorMessage: string | null;
}

export interface ChildResult {
  status: "completed" | "failed" | "aborted" | "timeout";
  calls: ChildCall[];
  finalText: string;
  errorMessage: string | null;
  exitCode: number | null;
  durationMs: number;
  stderrTail: string;
}

export interface ChildOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
  signal?: AbortSignal;
  onProgress?: (calls: number, lastText: string) => void;
}

const textOf = (content: unknown): string =>
  Array.isArray(content) ? content.filter((b: any) => b?.type === "text").map((b: any) => b.text).join("") : typeof content === "string" ? content : "";

// How to start Pi again from inside Pi (from the subagent example): the running CLI script under the same runtime.
export function piInvocation(args: string[]): { command: string; args: string[] } {
  const script = process.argv[1];
  if (script && existsSync(script)) {
    return { command: process.execPath, args: [script, ...args] };
  }
  const exec = basename(process.execPath).toLowerCase();
  if (!/^(node|bun)(\.exe)?$/.test(exec)) return { command: process.execPath, args };
  return { command: "pi", args };
}

export function runChild(o: ChildOptions): Promise<ChildResult> {
  const t0 = Date.now();
  const calls: ChildCall[] = [];
  let finalText = "";
  let stderr = "";
  let buffer = "";
  let timedOut = false;
  let aborted = false;

  const onLine = (line: string) => {
    if (!line.trim()) return;
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev?.type !== "message_end" || ev.message?.role !== "assistant") return;
    const m = ev.message;
    calls.push({
      provider: m.provider ?? "unknown",
      model: m.model ?? "unknown",
      thinkingLevel: m.thinkingLevel ?? null,
      usage: { input: m.usage?.input ?? 0, output: m.usage?.output ?? 0, cacheRead: m.usage?.cacheRead ?? 0, cacheWrite: m.usage?.cacheWrite ?? 0 },
      stopReason: m.stopReason ?? null,
      errorMessage: m.errorMessage ?? null,
    });
    const text = textOf(m.content);
    if (text.trim()) finalText = text;
    o.onProgress?.(calls.length, text);
  };

  return new Promise((resolve) => {
    let proc: ReturnType<typeof spawn>;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const kill = () => {
      if (proc.exitCode !== null || proc.signalCode !== null) return;
      proc.kill("SIGTERM");
      killTimer = setTimeout(() => proc.kill("SIGKILL"), 5000);
    };
    const finish = (code: number | null, spawnError?: Error) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      o.signal?.removeEventListener("abort", onAbort);
      if (buffer.trim()) onLine(buffer);
      const last = calls[calls.length - 1];
      const failedLast = last && (last.stopReason === "error" || last.stopReason === "aborted");
      const status: ChildResult["status"] = timedOut ? "timeout" : aborted ? "aborted" : spawnError || code !== 0 || failedLast || calls.length === 0 ? "failed" : "completed";
      const errorMessage = spawnError
        ? `could not start the child: ${spawnError.message}`
        : timedOut
          ? `child stopped after ${o.timeoutMs} ms`
          : aborted
            ? "aborted"
            : failedLast
              ? (last.errorMessage ?? `child ended with ${last.stopReason}`)
              : code !== 0
                ? `child exited with code ${code}`
                : calls.length === 0
                  ? "child made no LLM call"
                  : null;
      resolve({ status, calls, finalText, errorMessage, exitCode: code, durationMs: Date.now() - t0, stderrTail: stderr.slice(-2000) });
    };
    const onAbort = () => {
      aborted = true;
      kill();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, o.timeoutMs);

    try {
      proc = spawn(o.command, o.args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      finish(null, e as Error);
      return;
    }
    proc.stdout?.on("data", (d) => {
      const lines = d.toString().split("\n");
      lines[0] = buffer + lines[0];
      buffer = lines.pop() ?? "";
      for (const l of lines) onLine(l);
    });
    proc.stderr?.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-10000);
    });
    proc.on("error", (e) => finish(null, e));
    proc.on("close", (code) => finish(code));
    if (o.signal) {
      if (o.signal.aborted) onAbort();
      else o.signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

// What the parent model reads back as the tool result.
export function reportForParent(r: ChildResult, model: string): string {
  const n = r.calls.length;
  const head = r.status === "completed"
    ? `Delegated sub-task completed on ${model} (${n} calls, ${Math.round(r.durationMs / 1000)} s). Its report:`
    : `Delegated sub-task did NOT complete (${r.status}: ${r.errorMessage}) after ${n} calls on ${model}. Its last words:`;
  return `${head}\n\n${r.finalText.trim() || "(no text)"}`;
}
