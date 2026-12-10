// Phase 0.5 probe: does a model change made DURING an agent run take effect at the NEXT LLM call?
// Test-only extension (not part of pi-route). It never rewrites requests; it only switches and logs.
//
// Env:
//   NEXTCALL_MODE  setmodel-toolcall | setmodel-turnend | virtual
//   NEXTCALL_A     "provider:modelId" the run starts on       (e.g. nvidia:nvidia/nemotron-3.5-lightning-30b-a3b)
//   NEXTCALL_B     "provider:modelId" we switch to after call 1
//   NEXTCALL_LOG   JSONL file to append events to
//
// Modes:
//   setmodel-toolcall  pi.setModel(B) inside the first tool_call handler, i.e. while call 1's tool is running
//   setmodel-turnend   pi.setModel(B) in turn_end of turn 0, i.e. after call 1's tools, before call 2
//   virtual            a virtual model probe/auto whose route() returns A for request 1 and B afterwards
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync } from "node:fs";

const MODE = process.env.NEXTCALL_MODE ?? "setmodel-toolcall";
const LOG = process.env.NEXTCALL_LOG ?? "/tmp/nextcall.jsonl";
const split = (s: string) => { const i = s.indexOf(":"); return [s.slice(0, i), s.slice(i + 1)] as const; };
const [aProv, aId] = split(process.env.NEXTCALL_A ?? "");
const [bProv, bId] = split(process.env.NEXTCALL_B ?? "");

let seq = 0;
const log = (event: string, data: Record<string, unknown> = {}) =>
  appendFileSync(LOG, JSON.stringify({ seq: seq++, t: Date.now(), mode: MODE, event, ...data }) + "\n");

export default function (pi: ExtensionAPI) {
  let switched = false;
  let routeCount = 0;

  const switchToB = async (where: string, ctx: any) => {
    if (switched) return;
    switched = true;
    const b = ctx.modelRegistry.find(bProv, bId);
    const ok = b ? await pi.setModel(b) : false;
    log("switch_requested", { where, to: `${bProv}/${bId}`, found: !!b, ok, ctxModelAfter: `${ctx.model?.provider}/${ctx.model?.id}` });
  };

  pi.on("session_start", async (_e, ctx) => log("session_start", { ctxModel: `${ctx.model?.provider}/${ctx.model?.id}` }));
  pi.on("turn_start", async (e: any, ctx) => log("turn_start", { turnIndex: e.turnIndex, ctxModel: `${ctx.model?.provider}/${ctx.model?.id}` }));
  pi.on("model_select", async (e: any) => log("model_select", { from: `${e.previousModel?.provider}/${e.previousModel?.id}`, to: `${e.model.provider}/${e.model.id}`, source: e.source }));
  pi.on("message_end", async (e: any) => {
    const m = e.message;
    if (m?.role !== "assistant") return;
    log("assistant", { servedBy: `${m.provider}/${m.model}`, thinkingLevel: m.thinkingLevel, stop: m.stopReason,
      tools: (m.content ?? []).filter((c: any) => c.type === "toolCall").map((c: any) => c.name),
      input: m.usage?.input, cacheRead: m.usage?.cacheRead });
  });

  if (MODE === "setmodel-toolcall") {
    pi.on("tool_call", async (e: any, ctx) => { log("tool_call", { tool: e.toolName }); await switchToB("tool_call (during call 1's tool)", ctx); });
  } else if (MODE === "setmodel-turnend") {
    pi.on("turn_end", async (e: any, ctx) => { if (e.turnIndex === 0) await switchToB("turn_end of turn 0", ctx); });
  } else if (MODE === "virtual") {
    pi.registerVirtualModel({
      provider: "probe",
      id: "auto",
      name: "Next-call probe",
      thinkingLevels: ["medium"],
      route(request: any, ctx: any) {
        const n = routeCount++;
        const [p, id] = n === 0 ? [aProv, aId] : [bProv, bId];
        log("route", { n, reason: request.reason, previous: request.previous ? `${request.previous.model.provider}/${request.previous.model.id}` : null, chose: `${p}/${id}` });
        return { model: ctx.modelRegistry.find(p, id), thinkingLevel: "medium" };
      },
    });
  }
}
