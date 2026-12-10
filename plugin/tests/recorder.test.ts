import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Recorder, traceDir } from "../src/recorder.ts";

const fixedNow = () => new Date("2026-12-10T12:00:00.000Z");
const newRecorder = (stderr: string[] = []) =>
  new Recorder({
    dir: join(mkdtempSync(join(tmpdir(), "pi-route-")), "traces"),
    sessionId: "sess-1",
    taskId: "task-1",
    now: fixedNow,
    stderr: (t) => stderr.push(t),
  });

test("write appends one JSON line per record, with ts, session and task ids", () => {
  const rec = newRecorder();
  rec.write({ event: "plugin_loaded", pi_version: "1.8.0" });
  rec.write({ event: "route_off", pinned: "google/gemini-3.5-flash-lite", ok: true });
  const lines = readFileSync(rec.file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], {
    ts: "2026-12-10T12:00:00.000Z",
    session_id: "sess-1",
    task_id: "task-1",
    event: "plugin_loaded",
    pi_version: "1.8.0",
  });
  assert.equal(lines[1].event, "route_off");
});

test("the trace file is named after the session and the directory is created", () => {
  const rec = newRecorder();
  assert.match(rec.file, /traces[\\/]sess-1\.jsonl$/);
});

test("only decision events are kept for /route, newest last, at most n", () => {
  const rec = newRecorder();
  rec.write({ event: "plugin_loaded" });
  rec.write({ event: "model_select" });
  for (let i = 0; i < 7; i++) rec.write({ event: i % 2 ? "route_on" : "route_off", n: i });
  const last = rec.lastDecisions(5);
  assert.equal(last.length, 5);
  assert.deepEqual(last.map((r) => r.n), [2, 3, 4, 5, 6]);
});

test("/route works across processes: a new Recorder on the same session reads earlier decisions from the file", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "pi-route-")), "traces");
  const make = () => new Recorder({ dir, sessionId: "sess-1", now: fixedNow, stderr: () => {} });
  const first = make();
  first.write({ event: "route_decision", switched: true, from: { tier: 3 }, held_by: [], floors: [] });
  first.write({ event: "route_decision", switched: false, from: { tier: 1 }, held_by: [], floors: [] }); // not notable
  const second = make(); // same dir + session id, like `pi --continue`
  const seen = second.lastDecisions(5);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].switched, true);
});

test("notice goes to stderr with a prefix, and to the UI only when there is one", () => {
  const err: string[] = [];
  const shown: string[] = [];
  const rec = newRecorder(err);
  const ui = { notify: (m: string) => shown.push(m) };
  rec.notice("hello", { hasUI: false, ui });
  rec.notice("world", { hasUI: true, ui });
  assert.deepEqual(err, ["[pi-route] hello\n", "[pi-route] world\n"]);
  assert.deepEqual(shown, ["pi-route: world"]);
});

test("traceDir uses PI_ROUTE_TRACE_DIR when set, else <cwd>/.pi-route/traces", () => {
  assert.equal(traceDir({ PI_ROUTE_TRACE_DIR: "/logs/traces" }, "/repo"), "/logs/traces");
  assert.equal(traceDir({ PI_ROUTE_TRACE_DIR: " " }, "/repo"), join("/repo", ".pi-route", "traces"));
  assert.equal(traceDir({}, "/repo"), join("/repo", ".pi-route", "traces"));
});
