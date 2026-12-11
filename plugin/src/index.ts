// pi-route: entry point loaded by Pi (see package.json "pi.extensions").
// Level 1: the virtual model's route() picks model + effort before every call (policy.yaml, floors last, priced).
// Level 2: the `delegate` tool runs a sub-task in a fresh child Pi that sees only a written spec.
// Also: an edit gate that enforces floors the platform cannot serve, /route, and a receipt at the end of each run.
//
// Context integrity: this plugin never registers `context`, `context_with_system` or `before_provider_request`,
// and never rewrites a message. It picks the model and effort, may block an edit under a floor path, may stop a
// run stuck repeating one call with the same output (LP-1), and may append ONE visible note that hands the task back
// to the strong model (HB-1).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { VERSION as PI_VERSION } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { DEFAULT_PIN, PLUGIN_VERSION, VIRTUAL, label, type ModelRef } from "./config.ts";
import { makeJudgeEngine } from "./engines/judge.ts";
import { rulesEngine } from "./engines/rules.ts";
import type { Engine } from "./engines/types.ts";
import { loadAll, PolicyError, type Loaded, type Tier } from "./policy-loader.ts";
import { Recorder, traceDir } from "./recorder.ts";
import { ROUTE_HELP, describeDecision, describeStatus, parseRouteArgs } from "./route-command.ts";
import { decideDelegate, piInvocation, renderSpec, reportForParent, runChild, type ChildCall, type Spec } from "./delegate.ts";
import { estimate } from "./pricer.ts";
import { buildReceipt, renderReceipt } from "./receipt.ts";
import { routeRequest } from "./router.ts";
import { collectCalls, computeFeatures, pathHasDir, type Msg } from "./signals.ts";

// Level 2 = this Pi is a delegated child (set by the parent's delegate tool). A child gets no delegate tool.
const LEVEL: 1 | 2 = process.env.PI_ROUTE_LEVEL === "2" ? 2 : 1;
const PARENT_ID = process.env.PI_ROUTE_PARENT_ID ?? null;

const DelegateParams = Type.Object({
  goal: Type.String({ description: "What the sub-task must achieve, in one or two sentences" }),
  files: Type.Array(Type.Object({ path: Type.String(), why: Type.String({ description: "Why this file matters" }) }), { description: "Files the sub-task needs, each with why it matters" }),
  known_facts: Type.Array(Type.String(), { description: "What you already learned (errors seen, causes found, what was tried)" }),
  constraints: Type.Array(Type.String(), { description: "Rules the sub-task must keep (e.g. do not change the tests)" }),
  done_when: Type.String({ description: "How to check it is done, e.g. a command whose output proves it" }),
  return: Type.String({ description: "What the sub-task must report back" }),
});

const branchMessages = (ctx: any): Msg[] =>
  (ctx.sessionManager.getBranch?.() ?? []).filter((e: any) => e?.type === "message" && e.message).map((e: any) => e.message);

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
  let lastDecisionKey = ""; // notices and /route show a decision only when it changes something
  let strongWantedStreak = 0; // routed calls in a row where XP-1 kept the wanted strong model out (HB-1)
  let handedBack = false; // HB-1 fires once per process
  let handbackPending = false; // HB-1 note sent; the next call that the platform allows goes to the strong model
  let handbackWaits = 0; // calls since the note while XP-1 still blocked (the note not delivered yet)
  let loopStopped = false; // LP-1 fires once per process

  const getRecorder = (ctx: any): Recorder => {
    if (!recorder) {
      recorder = new Recorder({
        dir: traceDir(process.env, ctx.sessionManager.getCwd()),
        sessionId: ctx.sessionManager.getSessionId(),
        taskId: process.env.PI_ROUTE_TASK_ID ?? null,
        base: { level: LEVEL, parent_id: PARENT_ID },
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
          handbackPending: () => handbackPending,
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
        const d = routed.decision!;
        const key = JSON.stringify([d.rules_fired, d.held_by, d.tier, d.served_tier, d.needs_delegate]);
        const notable = routed.switched || d.from_tier === null || (key !== lastDecisionKey && (d.rules_fired.length > 0 || d.held_by.length > 0 || d.needs_delegate));
        lastDecisionKey = key;
        const written = rec.write({ ...routed.record, notable });
        callIndex = routed.record.call_index as number;
        if (notable) rec.notice(describeDecision(written), ctx, d.needs_delegate ? "warning" : "info");
        servedTier = routed.tier;
        if (handbackPending) {
          // Consumed once the turn has ended (no other provider's tool calls left in it); give up after 3 calls.
          const delivered = (routed.features?.other_provider_tool_calls_this_turn.length ?? 1) === 0;
          if (delivered || ++handbackWaits >= 3) {
            handbackPending = false;
            if (!delivered) rec.write({ event: "handback_not_delivered", rule: loaded.policy.handback.id, call_index: callIndex });
          }
        }

        // LP-1: the run repeats one call with the same output -> stop it. The verifier still checks the work.
        const lg = loaded.policy.loop_guard;
        const same = routed.features?.identical_calls ?? 0;
        if (!loopStopped && same >= lg.identical_calls) {
          loopStopped = true;
          const msgs = request.messages as any[];
          const lastResult = [...msgs].reverse().find((m: any) => m?.role === "toolResult");
          rec.write({ event: "loop_stop", rule: lg.id, call_index: callIndex, identical_calls: same, tool: lastResult?.toolName ?? null, last_output: String((lastResult?.content?.[0]?.text) ?? "").slice(0, 200) });
          rec.notice(`${lg.id}: the last ${same} tool calls were the same call with the same output (${lastResult?.toolName ?? "?"}); stopping the run`, ctx, "warning");
          try {
            ctx.abort();
          } catch (e) {
            rec.write({ event: "loop_stop_failed", error: (e as Error).message.slice(0, 300) });
          }
        }

        // HB-1: the rules have wanted the strong model for a while, but XP-1 kept it out of this turn -> one visible
        // note. Pi sends it as a user message, a new turn starts, and the next route() may serve the strong model.
        strongWantedStreak = d.needs_delegate && d.served_limited_by !== "FB-1" ? strongWantedStreak + 1 : 0;
        const hb = loaded.policy.handback;
        if (LEVEL === 1 && !handedBack && strongWantedStreak >= hb.after_calls) {
          handedBack = true;
          handbackPending = true;
          const rules = [...new Set(d.rules_fired.filter((r) => r !== "XP-1"))].join(", ") || "step-up rules";
          const text =
            `[pi-route ${hb.id}] Routing note, not a new instruction: for the last ${strongWantedStreak} calls the routing ` +
            `policy wanted the stronger model (${rules}), so the next steps run on ${label(loaded.policy.models.strong)}. ` +
            `Continue the same task: review what has been tried so far, then go on.`;
          rec.write({ event: "handback_note", rule: hb.id, call_index: callIndex, strong_wanted_calls: strongWantedStreak, rules });
          rec.notice(`${hb.id}: the strong model was wanted for ${strongWantedStreak} calls; added a note so it can take over`, ctx, "info");
          try {
            pi.sendMessage({ customType: "pi-route", content: text, display: true }, { deliverAs: "steer" });
          } catch (e) {
            rec.write({ event: "handback_note_failed", error: (e as Error).message.slice(0, 300) });
          }
        }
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
      cwd: ctx.sessionManager.getCwd(),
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
          reason: `pi-route policy ${fl.id}: changes under ${fl.path_dirs.map((d) => d + "/").join(" or ")} must be made by the strong model. This call ran on the cheap model, so the edit was NOT applied. Use the delegate tool: write a spec (goal, files, known facts, constraints, done_when, return) and the strong model will make the change in a sub-task.`,
        };
      }
    }
  });

  // Level 2: the delegate tool. Only the parent has it (a child cannot delegate again).
  if (LEVEL === 1 && loaded) {
    const L = loaded;
    pi.registerTool({
      name: "delegate",
      label: "Delegate",
      description:
        "Hand ONE self-contained sub-task to the strong model in a fresh session. The sub-task sees ONLY the spec you " +
        "write, not this conversation, so put everything it needs in the spec. It works in the same directory with the " +
        "same tools and reports back. Required for changes under protected folders (payments/, auth/) when pi-route " +
        "blocks your edit; also useful when the same fix keeps failing.",
      promptSnippet: "Hand a self-contained sub-task, with a written spec, to the strong model in a fresh session",
      promptGuidelines: [
        "Use delegate when pi-route blocked an edit under a protected folder (payments/, auth/): put the goal, the files, what you know, the constraints and a done_when check in the spec.",
        "Use delegate when the same fix has failed several times; do not use delegate for steps you can do yourself.",
      ],
      parameters: DelegateParams,
      async execute(_toolCallId: string, params: any, signal: AbortSignal | undefined, onUpdate: any, ctx: any) {
        lastCtx = ctx;
        const rec = getRecorder(ctx);
        const spec: Spec = {
          goal: String(params.goal ?? ""),
          files: Array.isArray(params.files) ? params.files.map((f: any) => ({ path: String(f.path), why: String(f.why ?? "") })) : [],
          known_facts: Array.isArray(params.known_facts) ? params.known_facts.map(String) : [],
          constraints: Array.isArray(params.constraints) ? params.constraints.map(String) : [],
          done_when: String(params.done_when ?? ""),
          return: String(params.return ?? ""),
        };
        const routingOn = isRoutingOn(ctx.model);
        // The parent's next call if it did the work itself (stay estimate on the tier it runs on now).
        const feats = computeFeatures(branchMessages(ctx), L.policy);
        const parentTier = routingOn ? servedTier : null;
        let parentNext: number | null = null;
        if (parentTier !== null) {
          const ref = L.policy.models[L.policy.tiers[parentTier].model];
          const side = { modelId: ref.id, effort: L.policy.tiers[parentTier].effort, price: L.prices.models[ref.id] };
          parentNext = estimate({
            from: side, to: side, prefix_tokens: feats.prompt_tokens_last, new_tokens: feats.new_tokens_est,
            ms_since_last_call: feats.last?.timestamp ? Date.now() - feats.last.timestamp : null,
            compacted_since_last_call: compacted, assume_cache_ttl_s: L.policy.no_switch.assume_cache_ttl_s,
            avg_output_tokens: feats.avg_output_tokens, avg_new_tokens_per_call: feats.avg_new_tokens_per_call,
          }).stay_usd;
        }
        const d = decideDelegate(L.policy, spec, parentTier, (t) => L.prices.models[L.policy.models[L.policy.tiers[t].model].id], parentNext);
        const ref = L.policy.models[L.policy.tiers[d.tier].model];
        const effort = L.policy.tiers[d.tier].effort;
        const sessionId = ctx.sessionManager.getSessionId();
        const delegate_id = `${sessionId}#d${rec.read((r) => r.event === "delegate_start").length + 1}`;
        const parent_call = `${sessionId}#${callIndex}`;
        const startRec = rec.write({
          event: "delegate_start", level: 2, delegate_id, parent_id: parent_call, rules_fired: d.rules_fired,
          refused_by: d.refused_by, tier: d.tier, to: { tier: d.tier, model: `${ref.provider}/${ref.id}`, effort },
          floors: d.floors, estimate: d.estimate, spec,
        });
        rec.notice(describeDecision(startRec), ctx, d.ok ? "info" : "warning");
        if (!d.ok) {
          throw new Error(`pi-route ${d.refused_by}: you are already running on the strong model (tier ${parentTier}); do this sub-task yourself instead of delegating it.`);
        }

        const childDir = join(traceDir(process.env, ctx.sessionManager.getCwd()), "children");
        const args = ["--mode", "json", "-p", "--provider", ref.provider, "--model", ref.id, "--thinking", effort, "--session-dir", childDir, renderSpec(spec)];
        const inv = piInvocation(args);
        const result = await runChild({
          command: inv.command,
          args: inv.args,
          cwd: ctx.cwd ?? ctx.sessionManager.getCwd(),
          env: { ...process.env, PI_ROUTE_LEVEL: "2", PI_ROUTE_PARENT_ID: delegate_id },
          timeoutMs: L.policy.delegate.timeout_s * 1000,
          signal,
          onProgress: (n) => onUpdate?.({ content: [{ type: "text", text: `sub-task on ${ref.id}: ${n} calls so far` }], details: { delegate_id } }),
        });
        const sum = (k: "input" | "output" | "cacheRead" | "cacheWrite") => result.calls.reduce((n, c) => n + c.usage[k], 0);
        const endRec = rec.write({
          event: "delegate_end", level: 2, delegate_id, parent_id: parent_call, status: result.status, error: result.errorMessage,
          calls: result.calls.length, models: [...new Set(result.calls.map((c) => `${c.provider}/${c.model}`))],
          usage_reported: { input: sum("input"), cache_read: sum("cacheRead"), cache_write: sum("cacheWrite"), output: sum("output") },
          duration_ms: result.durationMs, exit_code: result.exitCode, child_sessions: childDir,
          child_calls: result.calls.map((c) => ({ provider: c.provider, model: c.model, thinkingLevel: c.thinkingLevel, usage: c.usage, stopReason: c.stopReason })),
          stderr_tail: result.status === "completed" ? null : result.stderrTail.slice(-500),
        });
        rec.notice(describeDecision(endRec), ctx, result.status === "completed" ? "info" : "warning");
        const text = reportForParent(result, `${ref.provider}/${ref.id}`);
        if (result.status !== "completed") throw new Error(text);
        return { content: [{ type: "text", text }], details: { delegate_id, status: result.status, calls: result.calls.length } };
      },
    });
  }

  // Receipt: at the end of every run (agent_settled), written next to the trace and printed in a few lines.
  const writeReceipt = (ctx: any, print: boolean) => {
    if (!loaded) return null;
    const rec = getRecorder(ctx);
    // Level-2 usage comes from the trace (delegate_end records), so a later process still counts it.
    const children = rec
      .read((r) => r.event === "delegate_end" && Array.isArray(r.child_calls))
      .map((r) => ({ calls: (r.child_calls as ChildCall[]).filter((c) => c.stopReason !== "error" && c.stopReason !== "aborted").map((c) => ({ level: 2 as const, provider: c.provider, model: c.model, thinkingLevel: c.thinkingLevel, usage: c.usage })) }));
    const receipt = buildReceipt(collectCalls(branchMessages(ctx)), children, loaded.policy, loaded.prices);
    rec.write(receipt as unknown as Record<string, unknown> & { event: string });
    writeFileSync(rec.file.replace(/\.jsonl$/, ".receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
    if (print) rec.notice(renderReceipt(receipt), ctx);
    return receipt;
  };
  pi.on("agent_settled", async (_event: any, ctx: any) => {
    if (LEVEL === 1) writeReceipt(ctx, true);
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

      if (action.kind === "receipt") {
        const r = writeReceipt(ctx, false);
        rec.notice(r ? renderReceipt(r) : `no receipt: ${loadError}`, ctx);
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
