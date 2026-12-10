import { test } from "node:test";
import assert from "node:assert/strict";
import { describeStatus, parseRouteArgs } from "../src/route-command.ts";
import type { WrittenRecord } from "../src/recorder.ts";

test("parseRouteArgs: empty and 'status' explain, 'on' resumes", () => {
  assert.deepEqual(parseRouteArgs("", "strong"), { kind: "status" });
  assert.deepEqual(parseRouteArgs("  status ", "strong"), { kind: "status" });
  assert.deepEqual(parseRouteArgs("ON", "strong"), { kind: "on" });
});

test("parseRouteArgs: 'off' pins the default model, 'off cheap|strong' picks one", () => {
  assert.deepEqual(parseRouteArgs("off", "strong"), { kind: "off", pin: "strong" });
  assert.deepEqual(parseRouteArgs("off cheap", "strong"), { kind: "off", pin: "cheap" });
  assert.deepEqual(parseRouteArgs("off strong", "cheap"), { kind: "off", pin: "strong" });
});

test("parseRouteArgs: anything else returns help with an error", () => {
  const a = parseRouteArgs("off gpt-9", "strong");
  assert.equal(a.kind, "help");
  assert.ok(a.kind === "help" && a.error?.includes("off gpt-9"));
  assert.equal(parseRouteArgs("on now", "strong").kind, "help");
  assert.deepEqual(parseRouteArgs("help", "strong"), { kind: "help" });
});

const rec = (event: string, extra: Record<string, unknown>): WrittenRecord => ({
  ts: "2026-12-10T10:31:02.000Z", session_id: "s", task_id: null, event, ...extra,
});

test("describeStatus with no decisions says so plainly", () => {
  const text = describeStatus({ routingOn: true, selected: "pi-route/auto", decisions: [], traceFile: "/t/s.jsonl" });
  assert.match(text, /pi-route is ON/);
  assert.match(text, /No decisions yet\./);
  assert.match(text, /Trace: \/t\/s\.jsonl/);
});

test("describeStatus when off names the pinned model and how to turn it back on", () => {
  const text = describeStatus({
    routingOn: false,
    selected: "google/gemini-3.5-flash-lite",
    decisions: [rec("route_off", { pinned: "google/gemini-3.5-flash-lite", ok: true })],
    traceFile: "/t/s.jsonl",
  });
  assert.match(text, /pi-route is OFF: Pi is pinned to google\/gemini-3\.5-flash-lite/);
  assert.match(text, /\/route on/);
  assert.match(text, /10:31:02 {2}Routing turned off; Pi is pinned to google\/gemini-3\.5-flash-lite\./);
});
