// Recorder: writes one JSON line per event to the session's trace file, and shows short one-line notices.
// Pure Node (no Pi imports), so it can be unit-tested with `node --test`.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface TraceRecord {
  event: string;
  [key: string]: unknown;
}

export interface WrittenRecord extends TraceRecord {
  ts: string;
  session_id: string;
  task_id: string | null;
}

// Events shown by /route. A route_decision is shown only when something happened (a switch, the first call,
// a held switch, a floor, or a needed delegation); "stayed on the same tier" decisions are only in the trace.
export const DECISION_EVENTS = new Set(["route_decision", "route_off", "route_on", "floor_block", "delegate_start", "delegate_end"]);

export function isNotable(r: TraceRecord): boolean {
  if (!DECISION_EVENTS.has(r.event)) return false;
  if (r.event !== "route_decision") return true;
  if (typeof r.notable === "boolean") return r.notable; // set by index.ts: only decisions that changed something
  const held = Array.isArray(r.held_by) ? r.held_by.length : 0;
  const floors = Array.isArray(r.floors) ? r.floors.length : 0;
  return r.switched === true || r.from === null || r.needs_delegate === true || held > 0 || floors > 0;
}

// Where traces go: PI_ROUTE_TRACE_DIR if set (Harbor runs set it), else <cwd>/.pi-route/traces.
export function traceDir(env: Record<string, string | undefined>, cwd: string): string {
  return env.PI_ROUTE_TRACE_DIR && env.PI_ROUTE_TRACE_DIR.trim() !== ""
    ? env.PI_ROUTE_TRACE_DIR
    : join(cwd, ".pi-route", "traces");
}

export interface NoticeUI {
  hasUI: boolean;
  ui?: { notify(message: string, type?: "info" | "warning" | "error"): void };
}

export interface RecorderOptions {
  dir: string;
  sessionId: string;
  taskId?: string | null;
  base?: Record<string, unknown>; // fields copied into every record (e.g. level, parent_id)
  now?: () => Date;
  stderr?: (text: string) => void;
}

export class Recorder {
  readonly file: string;
  private readonly sessionId: string;
  private readonly taskId: string | null;
  private readonly base: Record<string, unknown>;
  private readonly now: () => Date;
  private readonly stderr: (text: string) => void;

  constructor(opts: RecorderOptions) {
    mkdirSync(opts.dir, { recursive: true });
    this.file = join(opts.dir, `${opts.sessionId}.jsonl`);
    this.sessionId = opts.sessionId;
    this.taskId = opts.taskId ?? null;
    this.base = opts.base ?? {};
    this.now = opts.now ?? (() => new Date());
    this.stderr = opts.stderr ?? ((text) => process.stderr.write(text));
  }

  // Appends one record. Synchronous on purpose: a crash right after a decision must not lose its record.
  write(record: TraceRecord): WrittenRecord {
    const written: WrittenRecord = {
      ts: this.now().toISOString(),
      session_id: this.sessionId,
      task_id: this.taskId,
      ...this.base,
      ...record,
    };
    appendFileSync(this.file, JSON.stringify(written) + "\n");
    return written;
  }

  // One short line for the engineer: on stderr always (print/json mode has no UI), and in Pi's UI when there is one.
  notice(text: string, ctx?: NoticeUI, type: "info" | "warning" | "error" = "info"): void {
    this.stderr(`[pi-route] ${text}\n`);
    if (ctx?.hasUI) ctx.ui?.notify(`pi-route: ${text}`, type);
  }

  // All records of this session's trace that match (read from the file, so it works across processes).
  read(match: (r: WrittenRecord) => boolean): WrittenRecord[] {
    if (!existsSync(this.file)) return [];
    const out: WrittenRecord[] = [];
    for (const line of readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as WrittenRecord;
        if (match(r)) out.push(r);
      } catch {
        // a torn last line (crash mid-write) is skipped, not fatal
      }
    }
    return out;
  }

  // The latest notable decisions, newest last. Read from the trace FILE, not memory: `pi --continue` starts a new
  // process for the same session, and /route must still explain what the earlier process decided.
  lastDecisions(n: number): WrittenRecord[] {
    return this.read(isNotable).slice(-n);
  }
}
