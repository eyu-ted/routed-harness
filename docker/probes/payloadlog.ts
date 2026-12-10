// Probe only (never part of pi-route): log what Pi actually sends to the provider.
// Read-only: the handler returns undefined, so the payload is NOT changed.
import { appendFileSync } from "node:fs";
export default function (pi: any) {
  pi.on("before_provider_request", (event: any) => {
    const p = event.payload ?? {};
    const rec = {
      t: Date.now(),
      model: p.model,
      reasoning_effort: p.reasoning_effort ?? null,
      reasoning: p.reasoning ?? null,
      thinking: p.thinking ?? null,
      chat_template_kwargs: p.chat_template_kwargs ?? null,
      max_tokens: p.max_tokens ?? p.max_completion_tokens ?? null,
      other_keys: Object.keys(p).filter((k) => !["messages", "tools", "model"].includes(k)),
    };
    appendFileSync(process.env.PAYLOAD_LOG ?? "/tmp/payload.jsonl", JSON.stringify(rec) + "\n");
  });
}
