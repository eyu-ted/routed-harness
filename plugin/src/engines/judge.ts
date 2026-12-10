// Engine "judge": asks the cheap model (Nemotron 3.5 Lightning) how hard the next step is, from a short summary
// of the signals. It never sees the raw task text, so a sentence in an issue cannot talk to it directly.
// Fails safe: a timeout, an error, or anything but the strict JSON answer gives confidence 0, and the policy
// then ignores the advice. A broken judge can never crash a session.
import type { Tier } from "../policy-loader.ts";
import type { Features } from "../signals.ts";
import type { Advice, Engine } from "./types.ts";

// The model call, injected so tests need no network: returns the model's raw text answer.
export type AskModel = (system: string, user: string, signal: AbortSignal) => Promise<string>;

export const JUDGE_SYSTEM = [
  "You route a coding agent between four tiers: 1 = cheap model low effort, 2 = cheap model high effort,",
  "3 = strong model medium effort, 4 = strong model high effort. Pick the lowest tier likely to get the next",
  "step right. Answer with ONLY one JSON object, no other text:",
  '{"tier": 1|2|3|4, "confidence": 0.0-1.0, "reason": "<at most 15 words>"}',
].join(" ");

export function summarize(f: Features, currentTier: Tier): string {
  return JSON.stringify({
    current_tier: currentTier,
    calls_so_far: f.calls,
    failed_commands_recently: f.failed_commands,
    failing_test_runs_after_last_edit: f.failing_tests_after_edit,
    most_edits_of_one_file: f.repeat_edits_same_file,
    calls_without_progress: f.calls_without_progress,
    clean_streak_calls: f.clean_streak_calls,
    prompt_tokens: f.prompt_tokens_last,
  });
}

// Strict: exactly the three keys, tier 1-4, confidence 0-1, reason a string. Anything else is a failure.
export function parseAdvice(text: string): Advice | null {
  const trimmed = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  let v: any;
  try {
    v = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const ks = Object.keys(v).sort().join(",");
  if (ks !== "confidence,reason,tier") return null;
  if (![1, 2, 3, 4].includes(v.tier)) return null;
  if (typeof v.confidence !== "number" || v.confidence < 0 || v.confidence > 1) return null;
  if (typeof v.reason !== "string") return null;
  return { tier: v.tier as Tier, confidence: v.confidence, reason: `judge: ${v.reason.slice(0, 120)}` };
}

export function makeJudgeEngine(ask: AskModel, timeoutMs: number): Engine {
  return {
    name: "judge",
    async suggest(f: Features, opts): Promise<Advice> {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error(`judge timed out after ${timeoutMs} ms`));
          }, timeoutMs);
        });
        const text = await Promise.race([ask(JUDGE_SYSTEM, summarize(f, opts.currentTier), controller.signal), timeout]);
        const advice = parseAdvice(text);
        if (!advice) return { tier: opts.currentTier, confidence: 0, reason: `judge failed: not strict JSON (${JSON.stringify(text.slice(0, 80))})` };
        return advice;
      } catch (e) {
        return { tier: opts.currentTier, confidence: 0, reason: `judge failed: ${(e as Error).message.slice(0, 160)}` };
      } finally {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
