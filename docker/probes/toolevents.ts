// Probe: log the exact payloads of tool_call and tool_result events (for pi-route's signals). Test-only.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync } from "node:fs";
const LOG = process.env.TOOLEVENTS_LOG ?? "/tmp/toolevents.jsonl";
const text = (c: any) => (Array.isArray(c) ? c.filter((p: any) => p.type === "text").map((p: any) => p.text).join("") : String(c ?? ""));
export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (e: any) => appendFileSync(LOG, JSON.stringify({ ev: "tool_call", tool: e.toolName, input: e.input }) + "\n"));
  pi.on("tool_result", async (e: any) => appendFileSync(LOG, JSON.stringify({ ev: "tool_result", tool: e.toolName, input: e.input, isError: e.isError, details: e.details, text: text(e.content).slice(0, 400) }) + "\n"));
  pi.on("tool_execution_end", async (e: any) => appendFileSync(LOG, JSON.stringify({ ev: "tool_execution_end", tool: e.toolName, isError: e.isError, durationMs: e.durationMs }) + "\n"));
}
