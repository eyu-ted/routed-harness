// Test helpers: build Pi-shaped messages (same shapes as the real session files in docs/probes/).
import { readFileSync } from "node:fs";
import { parsePolicy, parsePrices, type Loaded } from "../src/policy-loader.ts";
import type { Msg } from "../src/signals.ts";

export const POLICY_TEXT = readFileSync(new URL("../policy.yaml", import.meta.url), "utf8");
export const PRICES_TEXT = readFileSync(new URL("../prices.yaml", import.meta.url), "utf8");

export function loaded(policyText = POLICY_TEXT): Loaded {
  return { policy: parsePolicy(policyText), prices: parsePrices(PRICES_TEXT), policyFile: "policy.yaml", pricesFile: "prices.yaml" };
}

export const GEMINI = { provider: "google", model: "gemini-3.5-flash-lite" };
export const NEMO = { provider: "nvidia", model: "nvidia/nemotron-3.5-lightning-30b-a3b" };

let ids = 0;
let clock = 1_000_000;

export interface ToolSpec {
  name: string;
  args: Record<string, unknown>;
  isError?: boolean;
  text?: string;
}

// A small builder: user(), then call(model, [tools...]) appends an assistant message and its tool results.
export class Convo {
  messages: Msg[] = [];
  user(text = "Fix the bug.") {
    this.messages.push({ role: "user", content: [{ type: "text", text }], timestamp: clock++ });
    return this;
  }
  call(who: { provider: string; model: string }, tools: ToolSpec[] = [], opts: { input?: number; cacheRead?: number; output?: number; effort?: string; error?: boolean } = {}) {
    const calls = tools.map((t) => ({ type: "toolCall", id: `t${++ids}`, name: t.name, arguments: t.args }));
    this.messages.push({
      role: "assistant",
      provider: who.provider,
      model: who.model,
      thinkingLevel: opts.effort ?? "medium",
      stopReason: opts.error ? "error" : calls.length ? "toolUse" : "stop",
      errorMessage: opts.error ? "boom" : undefined,
      usage: { input: opts.input ?? 1000, output: opts.output ?? 100, cacheRead: opts.cacheRead ?? 0, cacheWrite: 0 },
      content: calls,
      timestamp: clock++,
    });
    if (!opts.error) {
      tools.forEach((t, i) => {
        this.messages.push({
          role: "toolResult",
          toolCallId: calls[i].id,
          toolName: t.name,
          isError: t.isError === true,
          content: [{ type: "text", text: t.text ?? "ok" }],
          timestamp: clock++,
        });
      });
    }
    return this;
  }
}

export const bash = (command: string, ok = true, text?: string): ToolSpec => ({
  name: "bash",
  args: { command },
  isError: !ok,
  text: text ?? (ok ? "OK\n" : "Traceback (most recent call last):\nAssertionError\n\nCommand exited with code 1"),
});
export const read = (path: string): ToolSpec => ({ name: "read", args: { path } });
export const edit = (path: string, ok = true): ToolSpec => ({ name: "edit", args: { path, edits: [{ oldText: "a", newText: "b" }] }, isError: !ok, text: ok ? `Successfully replaced 1 block(s) in ${path}.` : "oldText not found" });
