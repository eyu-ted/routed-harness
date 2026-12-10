// pi-route: entry point loaded by Pi (see package.json "pi.extensions").
// Phase 1 skeleton: virtual model, plugin_loaded trace line, /route command, /route off and /route on.
// No routing decisions yet: route() keeps the model that answered last (Phase 2 adds policy and engines).
//
// Context integrity: this plugin never registers `context`, `context_with_system` or `before_provider_request`.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { VERSION as PI_VERSION } from "@earendil-works/pi-coding-agent";
import { DEFAULT_PIN, DEFAULT_TIER, MODELS, PLUGIN_VERSION, VIRTUAL, label } from "./config.ts";
import { Recorder, traceDir } from "./recorder.ts";
import { ROUTE_HELP, describeStatus, parseRouteArgs } from "./route-command.ts";

const isRoutingOn = (model: { provider: string; id: string } | undefined): boolean =>
  model?.provider === VIRTUAL.provider && model?.id === VIRTUAL.id;

export default function piRoute(pi: ExtensionAPI) {
  let recorder: Recorder | undefined;

  // One recorder per session; created at session_start, or lazily if a command runs first.
  const getRecorder = (ctx: any): Recorder => {
    if (!recorder) {
      recorder = new Recorder({
        dir: traceDir(process.env, ctx.sessionManager.getCwd()),
        sessionId: ctx.sessionManager.getSessionId(),
        taskId: process.env.PI_ROUTE_TASK_ID ?? null,
      });
    }
    return recorder;
  };

  // Level 1 routing goes through this virtual model: Pi calls route() before every request made with it.
  pi.registerVirtualModel({
    provider: VIRTUAL.provider,
    id: VIRTUAL.id,
    name: "pi-route (auto)",
    thinkingLevels: ["medium"],
    route(request: any, ctx: any) {
      // Phase 1: no decisions. Stay on the model that answered last; this keeps its prompt cache and, for
      // Gemini, its thought signatures valid (docs/platform-notes.md, 0.5b). A new session starts on DEFAULT_TIER.
      const sticky = request.failed ?? request.previous;
      if (sticky) return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? "medium" };
      const start = MODELS[DEFAULT_TIER];
      const model = ctx.modelRegistry.find(start.provider, start.id);
      if (!model) throw new Error(`pi-route: model ${label(start)} not found or has no API key`);
      return { model, thinkingLevel: "medium" };
    },
  });

  // First line of every trace: proves the plugin was loaded (brief requirement 9, also in Harbor runs).
  pi.on("session_start", async (_event: any, ctx: any) => {
    const rec = getRecorder(ctx);
    const selected = ctx.model ? label({ provider: ctx.model.provider, id: ctx.model.id }) : "none";
    rec.write({
      event: "plugin_loaded",
      pi_version: PI_VERSION,
      plugin_version: PLUGIN_VERSION,
      policy_version: null, // Phase 2: policy.yaml version
      mode: ctx.mode ?? null,
      selected_model: selected,
      routing_on: isRoutingOn(ctx.model),
    });
    rec.notice(`loaded (pi ${PI_VERSION}, pi-route ${PLUGIN_VERSION}); routing ${isRoutingOn(ctx.model) ? "on" : "off"}; trace ${rec.file}`, ctx);
  });

  // Model changes made outside pi-route (e.g. the engineer's /model) are written down too.
  pi.on("model_select", async (event: any, ctx: any) => {
    getRecorder(ctx).write({
      event: "model_select",
      from: event.previousModel ? label({ provider: event.previousModel.provider, id: event.previousModel.id }) : null,
      to: label({ provider: event.model.provider, id: event.model.id }),
      source: event.source ?? null,
    });
  });

  pi.registerCommand("route", {
    description: "Explain pi-route's latest decisions. /route off [strong|cheap] pins one model; /route on resumes routing.",
    handler: async (args: string, ctx: any) => {
      const rec = getRecorder(ctx);
      const action = parseRouteArgs(args ?? "", DEFAULT_PIN);

      if (action.kind === "help") {
        rec.notice(`${action.error ? action.error + "\n" : ""}${ROUTE_HELP}`, ctx, action.error ? "warning" : "info");
        return;
      }

      if (action.kind === "status") {
        const selected = ctx.model ? label({ provider: ctx.model.provider, id: ctx.model.id }) : "none";
        rec.notice(describeStatus({ routingOn: isRoutingOn(ctx.model), selected, decisions: rec.lastDecisions(5), traceFile: rec.file }), ctx);
        return;
      }

      if (action.kind === "off") {
        const target = MODELS[action.pin];
        const model = ctx.modelRegistry.find(target.provider, target.id);
        const ok = model ? await pi.setModel(model) : false;
        rec.write({ event: "route_off", by: "user", pinned: label(target), tier: action.pin, ok });
        rec.notice(ok ? `routing OFF; Pi is pinned to ${label(target)}` : `could not pin ${label(target)} (model not found or no API key)`, ctx, ok ? "info" : "error");
        return;
      }

      // action.kind === "on"
      const virtualModel = ctx.modelRegistry.find(VIRTUAL.provider, VIRTUAL.id);
      const ok = virtualModel ? await pi.setModel(virtualModel) : false;
      rec.write({ event: "route_on", by: "user", selected: label(VIRTUAL), ok });
      rec.notice(ok ? `routing ON (${label(VIRTUAL)})` : `could not select ${label(VIRTUAL)}`, ctx, ok ? "info" : "error");
    },
  });
}
