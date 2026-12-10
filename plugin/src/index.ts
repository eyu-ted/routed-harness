// pi-route: entry point loaded by Pi (see package.json "pi.extensions").
// Phase 2: policy.yaml + strict loader, signals, two engines, decision pipeline with floors last, pricer,
// level-1 switching through the virtual model's route(), and an edit gate that enforces floors the platform
// cannot serve. Phase 3 adds the delegate tool (level 2) and the receipt.
//
// Context integrity: this plugin never registers `context`, `context_with_system` or `before_provider_request`,
// and never rewrites a message. It only picks the model and effort, and may block an edit under a floor path.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { VERSION as PI_VERSION } from "@earendil-works/pi-coding-agent";
import { DEFAULT_PIN, PLUGIN_VERSION, VIRTUAL, label, type ModelRef } from "./config.ts";
import { makeJudgeEngine } from "./engines/judge.ts";
import { rulesEngine } from "./engines/rules.ts";
import type { Engine } from "./engines/types.ts";
import { loadAll, PolicyError, type Loaded, type Tier } from "./policy-loader.ts";
import { Recorder, traceDir } from "./recorder.ts";
import { ROUTE_HELP, describeDecision, describeStatus, parseRouteArgs } from "./route-command.ts";
import { routeRequest } from "./router.ts";
import { pathHasDir } from "./signals.ts";

// Used ONLY to pin a model when policy.yaml cannot be loaded (routing is then refused, never guessed).
const SAFE_PIN: ModelRef = { provider: "google", id: "gemini-3.5-flash-lite" };

const isRoutingOn = (model: { provider: string; id: string } | undefined): boolean =>
  model?.provider === VIRTUAL.provider && model?.id === VIRTUAL.id;

export default function piRoute(pi: ExtensionAPI) {
  let recorder: Recorder | undefined;
  let loaded: Loaded | undefined;
  let loadError: string | undefined;
  try {
    loaded = loadAll(process.env);
  } catch (e) {
    loadError = e instanceof PolicyError ? e.message : `unexpected error loading policy: ${(e as Error).message}`;
  }

  // In-memory facts that Pi's messages do not carry.
  let lastCtx: any;
  let routedAt: number | null = null; // when route() returned, for latency
  let lastLatencyMs: number | null = null;
  let compacted = false;
  let servedTier: Tier | null = null; // tier of the latest routed call (for the edit gate)
  let callIndex = 0;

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

  // The judge asks the cheap model through Pi's registry (keys and providers as configured in Pi).
  const askCheap = async (system: string, user: string, signal: AbortSignal): Promise<string> => {
    if (!loaded || !lastCtx) throw new Error("no session");
    const ref = loaded.policy.models.cheap;
    const model = lastCtx.modelRegistry.find(ref.provider, ref.id);
    if (!model) throw new Error(`judge model ${label(ref)} not found`);
    const msg = await lastCtx.modelRegistry.complete(
      model,
      { systemPrompt: system, messages: [{ role: "user", content: [{ type: "text", text: user }], timestamp: Date.now() }] },
      { signal, maxTokens: 400, reasoningEffort: "low" },
    );
    if (msg.stopReason === "error") throw new Error(msg.errorMessage ?? "judge call failed");
    return (msg.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  };

  const engine: Engine | undefined = loaded
    ? loaded.policy.engine.name === "judge"
      ? makeJudgeEngine(askCheap, loaded.policy.engine.judge_timeout_ms)
      : rulesEngine
    : undefined;

  // Level 1 routing: Pi calls route() before every request made with the virtual model.
  pi.registerVirtualModel({
    provider: VIRTUAL.provider,
    id: VIRTUAL.id,
    name: "pi-route (auto)",
    thinkingLevels: ["medium"],
    async route(request: any, ctx: any) {
      lastCtx = ctx;
      if (!loaded || !engine) {
        // Refuse to route with a broken policy: always the safe pinned model, and say so.
        const model = ctx.modelRegistry.find(SAFE_PIN.provider, SAFE_PIN.id);
        if (!model) throw new Error(`pi-route: policy failed (${loadError}) and ${label(SAFE_PIN)} is not available`);
        return { model, thinkingLevel: "medium" };
      }
      const rec = getRecorder(ctx);
      let routed;
      try {
        routed = await routeRequest(request, {
          loaded,
          engine,
          now: () => Date.now(),
          compactedSinceLastCall: () => compacted,
          lastLatencyMs: () => lastLatencyMs,
        });
      } catch (e) {
        // Fail safe: an error inside pi-route must not end the session. Keep the model that answered last.
        rec.write({ event: "route_error", error: (e as Error).message.slice(0, 500) });
        rec.notice(`routing error, keeping the last model: ${(e as Error).message.slice(0, 120)}`, ctx, "warning");
        const sticky = request.failed ?? request.previous;
        if (sticky) return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? "medium" };
        const start = loaded.policy.tiers[loaded.policy.start.tier];
        const ref = loaded.policy.models[start.model];
        return { model: ctx.modelRegistry.find(ref.provider, ref.id), thinkingLevel: start.effort };
      }

      const model = ctx.modelRegistry.find(routed.provider, routed.modelId);
      if (!model) throw new Error(`pi-route: ${routed.provider}/${routed.modelId} not found or has no API key`);

      if (routed.record) {
        const written = rec.write(routed.record);
        callIndex = routed.record.call_index as number;
        const d = routed.decision!;
        if (routed.switched || d.from_tier === null || d.needs_delegate || d.held_by.length) {
          rec.notice(describeDecision(written), ctx, d.needs_delegate ? "warning" : "info");
        }
        servedTier = routed.tier;
      }
      routedAt = Date.now();
      const same = request.state && routed.state && JSON.stringify(request.state) === JSON.stringify(routed.state);
      return { model, thinkingLevel: routed.effort, state: same ? undefined : routed.state };
    },
  });

  // First line of every trace: proves the plugin was loaded (brief requirement 9, also in Harbor runs).
  pi.on("session_start", async (_event: any, ctx: any) => {
    lastCtx = ctx;
    const rec = getRecorder(ctx);
    const selected = ctx.model ? label({ provider: ctx.model.provider, id: ctx.model.id }) : "none";
    let effortSupported: boolean | null = null;
    if (loaded) {
      const cheap = loaded.policy.models.cheap;
      const m = ctx.modelRegistry.find(cheap.provider, cheap.id);
      effortSupported = m ? m.compat?.supportsReasoningEffort !== false : null;
    }
    rec.write({
      event: "plugin_loaded",
      pi_version: PI_VERSION,
      plugin_version: PLUGIN_VERSION,
      policy_version: loaded?.policy.version ?? null,
      prices_version: loaded?.prices.version ?? null,
      engine: loaded?.policy.engine.name ?? null,
      policy_error: loadError ?? null,
      cheap_effort_supported: effortSupported,
      mode: ctx.mode ?? null,
      selected_model: selected,
      routing_on: isRoutingOn(ctx.model),
    });
    if (loadError) {
      rec.notice(`POLICY ERROR, routing refused, every call goes to ${label(SAFE_PIN)}: ${loadError}`, ctx, "error");
      if (isRoutingOn(ctx.model)) {
        const m = ctx.modelRegistry.find(SAFE_PIN.provider, SAFE_PIN.id);
        if (m) await pi.setModel(m);
      }
      return;
    }
    if (effortSupported === false) {
      rec.notice(`Pi will not send reasoning effort to ${label(loaded!.policy.models.cheap)}: tiers 1 and 2 are the same request. Install plugin/models.json (README).`, ctx, "warning");
    }
    rec.notice(`loaded (pi ${PI_VERSION}, pi-route ${PLUGIN_VERSION}, policy ${loaded!.policy.version}, engine ${loaded!.policy.engine.name}); routing ${isRoutingOn(ctx.model) ? "on" : "off"}; trace ${rec.file}`, ctx);
  });

  // After each LLM call: the usage the provider reported, next to the estimate made before it.
  pi.on("message_end", async (event: any, ctx: any) => {
    const m = event.message;
    if (!m || m.role !== "assistant") return;
    const latency = routedAt !== null ? Date.now() - routedAt : null;
    routedAt = null;
    if (latency !== null && m.stopReason !== "error") lastLatencyMs = latency;
    compacted = false;
    getRecorder(ctx).write({
      event: "usage_reported",
      call_index: callIndex,
      routed: isRoutingOn(ctx.model),
      model: `${m.provider}/${m.model}`,
      effort: m.thinkingLevel ?? null,
      stop: m.stopReason ?? null,
      error: m.errorMessage ? String(m.errorMessage).slice(0, 300) : null,
      usage: m.usage ? { input: m.usage.input, cache_read: m.usage.cacheRead, cache_write: m.usage.cacheWrite, output: m.usage.output } : null,
      latency_ms: latency,
    });
  });

  // Compaction resets the prompt cache: the next estimate treats the prefix as cold.
  pi.on("session_compact", async (event: any, ctx: any) => {
    compacted = true;
    getRecorder(ctx).write({ event: "compaction", reason: event?.reason ?? null, cache: "cold" });
  });

  // Floor enforcement the platform cannot do by switching (XP-1): an edit under a floor path, made while a tier
  // below the floor serves the call, is blocked with a reason the model can read. Nothing else is changed.
  pi.on("tool_call", async (event: any, ctx: any) => {
    if (!loaded || !isRoutingOn(ctx.model)) return;
    if (event.toolName !== "edit" && event.toolName !== "write") return;
    const path = event.input?.path;
    if (typeof path !== "string") return;
    for (const fl of loaded.policy.floors) {
      if (!pathHasDir(path, fl.path_dirs)) continue;
      if (servedTier !== null && servedTier < fl.min_tier) {
        const rec = getRecorder(ctx);
        rec.write({ event: "floor_block", rule: fl.id, path, served_tier: servedTier, min_tier: fl.min_tier, tool: event.toolName });
        rec.notice(`${fl.id}: blocked ${event.toolName} of ${path} (needs tier ${fl.min_tier}, this call ran on tier ${servedTier})`, ctx, "warning");
        return {
          block: true,
          reason: `pi-route policy ${fl.id}: changes under ${fl.path_dirs.map((d) => d + "/").join(" or ")} must be made by the strong model. This call ran on the cheap model, so the edit was not applied. Describe the exact change needed instead; it will be handed to the strong model.`,
        };
      }
    }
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
        const head = loadError ? `POLICY ERROR (routing refused): ${loadError}\n` : "";
        rec.notice(head + describeStatus({ routingOn: isRoutingOn(ctx.model), selected, decisions: rec.lastDecisions(5), traceFile: rec.file }), ctx);
        return;
      }

      if (action.kind === "off") {
        const target = loaded ? loaded.policy.models[action.pin] : SAFE_PIN;
        const model = ctx.modelRegistry.find(target.provider, target.id);
        const ok = model ? await pi.setModel(model) : false;
        rec.write({ event: "route_off", by: "user", pinned: label(target), tier: action.pin, ok });
        rec.notice(ok ? `routing OFF; Pi is pinned to ${label(target)}` : `could not pin ${label(target)} (model not found or no API key)`, ctx, ok ? "info" : "error");
        return;
      }

      // action.kind === "on"
      if (loadError) {
        rec.notice(`cannot turn routing on: ${loadError}`, ctx, "error");
        return;
      }
      const virtualModel = ctx.modelRegistry.find(VIRTUAL.provider, VIRTUAL.id);
      const ok = virtualModel ? await pi.setModel(virtualModel) : false;
      rec.write({ event: "route_on", by: "user", selected: label(VIRTUAL), ok });
      rec.notice(ok ? `routing ON (${label(VIRTUAL)})` : `could not select ${label(VIRTUAL)}`, ctx, ok ? "info" : "error");
    },
  });
}
