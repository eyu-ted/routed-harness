// Recorder: writes one JSON line per event to the session's trace file, and shows short one-line notices.
// Pure Node (no Pi imports), so it can be unit-tested with `node --test`.
import { appendFileSync, mkdirSync } from "node:fs";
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

// Events that are routing decisions (shown by /route). Phase 2 adds "route_decision".
export const DECISION_EVENTS = new Set(["route_decision", "route_off", "route_on"]);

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
  now?: () => Date;
  stderr?: (text: string) => void;
}

export class Recorder {
  readonly file: string;
  private readonly sessionId: string;
  private readonly taskId: string | null;
  private readonly now: () => Date;
  private readonly stderr: (text: string) => void;
  private readonly decisions: WrittenRecord[] = [];

  constructor(opts: RecorderOptions) {
    mkdirSync(opts.dir, { recursive: true });
    this.file = join(opts.dir, `${opts.sessionId}.jsonl`);
    this.sessionId = opts.sessionId;
    this.taskId = opts.taskId ?? null;
    this.now = opts.now ?? (() => new Date());
    this.stderr = opts.stderr ?? ((text) => process.stderr.write(text));
  }

  // Appends one record. Synchronous on purpose: a crash right after a decision must not lose its record.
  write(record: TraceRecord): WrittenRecord {
    const written: WrittenRecord = {
      ts: this.now().toISOString(),
      session_id: this.sessionId,
      task_id: this.taskId,
      ...record,
    };
    appendFileSync(this.file, JSON.stringify(written) + "\n");
    if (DECISION_EVENTS.has(record.event)) this.decisions.push(written);
    return written;
  }

  // One short line for the engineer: on stderr always (print/json mode has no UI), and in Pi's UI when there is one.
  notice(text: string, ctx?: NoticeUI, type: "info" | "warning" | "error" = "info"): void {
    this.stderr(`[pi-route] ${text}\n`);
    if (ctx?.hasUI) ctx.ui?.notify(`pi-route: ${text}`, type);
  }

  // The latest decisions, newest last.
  lastDecisions(n: number): WrittenRecord[] {
    return this.decisions.slice(-n);
  }
}
