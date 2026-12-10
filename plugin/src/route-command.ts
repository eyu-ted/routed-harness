// The /route command: argument parsing and the plain-words explanation. Pure functions, unit-tested.
import type { WrittenRecord } from "./recorder.ts";

export type RouteAction =
  | { kind: "status" }
  | { kind: "off"; pin: "strong" | "cheap" }
  | { kind: "on" }
  | { kind: "help"; error?: string };

export const ROUTE_HELP = [
  "/route              explain pi-route's latest decisions",
  "/route off [strong|cheap]  turn routing off and pin Pi to one model (default: strong, configuration A)",
  "/route on           turn routing back on",
].join("\n");

export function parseRouteArgs(args: string, defaultPin: "strong" | "cheap"): RouteAction {
  const words = args.trim().toLowerCase().split(/\s+/).filter((w) => w !== "");
  if (words.length === 0 || words[0] === "status") return { kind: "status" };
  if (words[0] === "help") return { kind: "help" };
  if (words[0] === "on" && words.length === 1) return { kind: "on" };
  if (words[0] === "off") {
    if (words.length === 1) return { kind: "off", pin: defaultPin };
    if (words.length === 2 && (words[1] === "strong" || words[1] === "cheap")) return { kind: "off", pin: words[1] };
  }
  return { kind: "help", error: `unknown arguments "${args.trim()}"` };
}

// One decision record in plain words, e.g. "10:31:02  You turned routing off; Pi is pinned to google/...".
export function describeDecision(r: WrittenRecord): string {
  const time = r.ts.slice(11, 19);
  switch (r.event) {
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
