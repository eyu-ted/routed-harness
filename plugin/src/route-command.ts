// The /route command: argument parsing and the plain-words explanation. Pure functions, unit-tested.
import type { WrittenRecord } from "./recorder.ts";

export type RouteAction =
  | { kind: "status" }
  | { kind: "receipt" }
  | { kind: "off"; pin: "strong" | "cheap" }
  | { kind: "on" }
  | { kind: "help"; error?: string };

export const ROUTE_HELP = [
  "/route              explain pi-route's latest decisions",
  "/route off [strong|cheap]  turn routing off and pin Pi to one model (default: strong, configuration A)",
  "/route on           turn routing back on",
  "/route receipt      the receipt so far: model mix, list-price cost, cache hit rate, estimate if pinned to A",
].join("\n");

export function parseRouteArgs(args: string, defaultPin: "strong" | "cheap"): RouteAction {
  const words = args.trim().toLowerCase().split(/\s+/).filter((w) => w !== "");
  if (words.length === 0 || words[0] === "status") return { kind: "status" };
  if (words[0] === "help") return { kind: "help" };
  if (words[0] === "on" && words.length === 1) return { kind: "on" };
  if (words[0] === "receipt" && words.length === 1) return { kind: "receipt" };
  if (words[0] === "off") {
    if (words.length === 1) return { kind: "off", pin: defaultPin };
    if (words.length === 2 && (words[1] === "strong" || words[1] === "cheap")) return { kind: "off", pin: words[1] };
  }
  return { kind: "help", error: `unknown arguments "${args.trim()}"` };
}

// Each rule id in plain words (POLICY.md says the same at more length).
export function ruleWords(id: string): string {
  const words: Record<string, string> = {
    "ST-1": "a new task starts on the strong model to read and plan",
    "DN-1": "the strong model made its first edit (or planned long enough), so the cheap model takes over",
    "DN-2": "several calls in a row went cleanly, so one tier down",
    "UP-1": "commands keep failing",
    "UP-2": "tests fail after an edit",
    "UP-3": "the same file was edited again and again",
    "UP-4": "no progress for several calls",
    "LT-1": "the last call was too slow, so less effort",
    "CE-1": "this task passed its cost ceiling",
    "FB-1": "the strong model's provider failed, so the cheap model retries",
    "XP-1": "the strong model cannot take over in the middle of this turn (Gemini rejects the cheap model's tool calls; HB-1 can end the turn)",
    "NS-1": "too soon after the last switch",
    "NS-2": "the switch would not pay for its lost cache soon enough",
    "NS-3": "a step down waits until the current tier has served a few calls",
    "DL-1": "a sub-task goes to a fresh child Pi that sees only the written spec",
    "HB-1": "the strong model was wanted for a while, so a note started a new turn and the strong model may take over",
    "LP-1": "the same call kept giving the same output, so the run was stopped",
  };
  if (words[id]) return words[id];
  if (id.startsWith("FL-")) return "a file under a protected folder is involved, so at least the floor tier";
  return id;
}

const usd = (x: unknown) => (typeof x === "number" ? `$${x.toFixed(5)}` : "?");
const modelEffort = (side: any) => (side ? `${String(side.model).split("/").pop()} (${side.effort})` : "?");

// One decision record in plain words, e.g. "10:31:02  You turned routing off; Pi is pinned to google/...".
export function describeDecision(r: WrittenRecord): string {
  const time = r.ts.slice(11, 19);
  switch (r.event) {
    case "route_decision": {
      const rules = (r.rules_fired as string[]) ?? [];
      const held = (r.held_by as string[]) ?? [];
      const est = r.estimate as any;
      const why = rules.length ? rules.map((id) => `${id}: ${ruleWords(id)}`).join("; ") : "the engine's advice";
      const price = est ? `; priced: switch ${usd(est.switch_usd)} vs stay ${usd(est.stay_usd)} for this call${est.payback_calls === null ? ", never pays back" : est.payback_calls > 0 ? `, pays back in ${est.payback_calls} calls` : ""}` : "";
      let line: string;
      if (r.from === null) line = `call ${r.call_index}: started on ${modelEffort(r.to)}. Why: ${why}`;
      else if (r.switched) line = `call ${r.call_index}: ${modelEffort(r.from)} -> ${modelEffort(r.to)}. Why: ${why}${price}`;
      else if (held.length) line = `call ${r.call_index}: stayed on ${modelEffort(r.to)}; a change was held (${held.map((h) => `${h}: ${ruleWords(h)}`).join("; ")})`;
      else line = `call ${r.call_index}: stayed on ${modelEffort(r.to)}. ${why}`;
      if (r.needs_delegate) line += ". The strong model is needed but cannot take over here: hand this part to a strong sub-task";
      return `${time}  ${line}.`;
    }
    case "delegate_start": {
      const est = r.estimate as any;
      const to = r.to as any;
      if (r.refused_by) return `${time}  Refused a delegation (${String(r.refused_by)}): the main call already runs on ${modelEffort(to)}, so it should do the work itself.`;
      const rules = ((r.rules_fired as string[]) ?? []).map((id) => `${id}: ${ruleWords(id)}`).join("; ");
      return `${time}  Delegated sub-task ${String(r.delegate_id)} to ${modelEffort(to)}: "${String((r.spec as any)?.goal ?? "").slice(0, 80)}". Why: ${rules}; est. first child call ${usd(est?.child_first_call_usd)} (cold cache, no history), parent's next call ${usd(est?.parent_next_call_usd)}.`;
    }
    case "delegate_end":
      return `${time}  Sub-task ${String(r.delegate_id)} ${String(r.status)}: ${String(r.calls)} calls in ${Math.round(Number(r.duration_ms) / 1000)} s${r.error ? ` (${String(r.error).slice(0, 100)})` : ""}.`;
    case "floor_block":
      return `${time}  ${String(r.rule)}: blocked ${String(r.tool)} of ${String(r.path)} (needs tier ${String(r.min_tier)}, the call ran on tier ${String(r.served_tier)}).`;
    case "route_off":
      return r.ok
        ? `${time}  Routing turned off; Pi is pinned to ${String(r.pinned)}.`
        : `${time}  Tried to turn routing off, but ${String(r.pinned)} could not be selected (no API key?).`;
    case "route_on":
      return r.ok
        ? `${time}  Routing turned back on (${String(r.selected)}).`
        : `${time}  Tried to turn routing on, but the virtual model could not be selected.`;
    default:
      return `${time}  ${r.event}`;
  }
}

export function describeStatus(opts: {
  routingOn: boolean;
  selected: string;
  decisions: WrittenRecord[];
  traceFile: string;
}): string {
  const head = opts.routingOn
    ? `pi-route is ON (Pi's model: ${opts.selected}).`
    : `pi-route is OFF: Pi is pinned to ${opts.selected}. Turn routing back on with /route on.`;
  const body =
    opts.decisions.length === 0
      ? "No decisions yet."
      : `Latest decisions:\n${opts.decisions.map((d) => "  " + describeDecision(d)).join("\n")}`;
  return `${head}\n${body}\nTrace: ${opts.traceFile}`;
}
