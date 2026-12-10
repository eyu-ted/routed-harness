// Engine "rules": no LLM. A weighted score over the session signals, mapped to a tier.
// Free, instant and deterministic, and task text cannot move it (it only sees the signals). Our Best engine.
import type { Tier } from "../policy-loader.ts";
import type { Features } from "../signals.ts";
import type { Advice, Engine } from "./types.ts";

// Weights and cut-offs: starting values, tuned in Phase 5 on practice tasks only (each change bumps the plugin version).
export const WEIGHTS = {
  failed_commands: 1.0, // per failed command in the window
  failing_tests_after_edit: 1.5, // per failing test run after the latest edit
  repeat_edits_same_file: 0.75, // per edit of the most-edited file beyond the first
  calls_without_progress: 0.25, // per call since the last edit or test run
  large_context: 1.0, // prompt above 100K tokens: long sessions go wrong more often
} as const;
// score < 1.5 -> tier 1, < 3 -> tier 2, < 4.5 -> tier 3, else tier 4
export const CUTS = [1.5, 3, 4.5] as const;

export function score(f: Features): { score: number; parts: Record<string, number> } {
  const parts: Record<string, number> = {
    failed_commands: WEIGHTS.failed_commands * f.failed_commands,
    failing_tests_after_edit: WEIGHTS.failing_tests_after_edit * f.failing_tests_after_edit,
    repeat_edits_same_file: WEIGHTS.repeat_edits_same_file * Math.max(0, f.repeat_edits_same_file - 1),
    calls_without_progress: WEIGHTS.calls_without_progress * f.calls_without_progress,
    large_context: f.prompt_tokens_last > 100_000 ? WEIGHTS.large_context : 0,
  };
  return { score: Object.values(parts).reduce((a, b) => a + b, 0), parts };
}

export const rulesEngine: Engine = {
  name: "rules",
  async suggest(f: Features): Promise<Advice> {
    const { score: s, parts } = score(f);
    const tier = (s < CUTS[0] ? 1 : s < CUTS[1] ? 2 : s < CUTS[2] ? 3 : 4) as Tier;
    const top = Object.entries(parts).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(2)}`);
    // Confidence grows with the distance from the nearest cut-off: a score right on a border is a guess.
    const distance = Math.min(...CUTS.map((c) => Math.abs(s - c)));
    const confidence = Math.min(1, 0.5 + distance / 3);
    return { tier, confidence: Math.round(confidence * 100) / 100, reason: `score ${s.toFixed(2)}${top.length ? ` (${top.join(", ")})` : " (no trouble signals)"}` };
  },
};
