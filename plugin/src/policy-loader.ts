// Strict loader for policy.yaml and prices.yaml.
// Strict on purpose (our interim scenario S1 was "the policy loader silently falls back to defaults"):
// an unknown key, a missing key or a bad value throws PolicyError with the exact path. The plugin then
// refuses to route, pins the strong model and says why. There are no hidden defaults in code.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import type { ModelRef } from "./config.ts";

export type Tier = 1 | 2 | 3 | 4;
export type Role = "strong" | "cheap";
export type Effort = "minimal" | "low" | "medium" | "high";
export type EngineName = "rules" | "judge";

export const STEP_UP_SIGNALS = [
  "failed_commands",
  "failing_tests_after_edit",
  "repeat_edits_same_file",
  "calls_without_progress",
] as const;
export const STEP_DOWN_SIGNALS = ["clean_streak_calls"] as const;
export type StepUpSignal = (typeof STEP_UP_SIGNALS)[number];
export type StepDownSignal = (typeof STEP_DOWN_SIGNALS)[number];

export interface SignalRule<S extends string> {
  id: string;
  signal: S;
  at_least: number;
  window_calls?: number;
}

export interface Policy {
  version: string;
  engine: { name: EngineName; min_confidence: number; judge_timeout_ms: number };
  models: Record<Role, ModelRef>;
  tiers: Record<Tier, { model: Role; effort: Effort }>;
  start: { id: string; tier: Tier };
  handover: { id: string; to_tier: Tier; max_plan_calls: number };
  step_up: SignalRule<StepUpSignal>[];
  step_down: SignalRule<StepDownSignal>[];
  no_switch: { min_calls_between_switches: number; min_calls_before_step_down: number; max_payback_calls: number; assume_cache_ttl_s: number };
  cost_ceiling: { id: string; usd_per_task: number; cap_tier: Tier };
  latency: { id: string; target_ms: number };
  provider_error_fallback: { id: string; to_tier: Tier; after_failures: number };
  floors: { id: string; path_dirs: string[]; min_tier: Tier }[];
  delegate: { id: string; tier: Tier; refuse_from_tier: Tier; timeout_s: number };
  handback: { id: string; after_calls: number };
  loop_guard: { id: string; identical_calls: number };
}

export interface ModelPrice {
  provider: string;
  input: number; // USD per 1M tokens
  output: number;
  cache_read: number;
  cache_write_premium: number; // 0.25 = a cache write costs 1.25x input
  cache_ttl_s: number | null;
  cache_min_tokens: number | null; // prompts shorter than this are never cached (Gemini: 4,096)
  cache_block_tokens: number | null; // the cache counts whole blocks only (NVIDIA: 2,112); null = any length
  effort_change_keeps_cache: boolean;
}

export interface Prices {
  version: string;
  models: Record<string, ModelPrice>; // key: model id
}

export class PolicyError extends Error {}

// ---------- small strict readers ----------
type Obj = Record<string, unknown>;

function obj(v: unknown, path: string): Obj {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new PolicyError(`${path}: expected a mapping`);
  return v as Obj;
}
function keys(o: Obj, path: string, required: string[], optional: string[] = []): void {
  for (const k of required) if (!(k in o)) throw new PolicyError(`${path}.${k}: missing`);
  for (const k of Object.keys(o)) {
    if (!required.includes(k) && !optional.includes(k)) throw new PolicyError(`${path}.${k}: unknown key`);
  }
}
function str(v: unknown, path: string): string {
  if (typeof v !== "string" || v.trim() === "") throw new PolicyError(`${path}: expected a non-empty string`);
  return v;
}
function num(v: unknown, path: string, min = 0, max = Number.POSITIVE_INFINITY): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
    throw new PolicyError(`${path}: expected a number from ${min} to ${max}`);
  }
  return v;
}
function int(v: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = num(v, path, min, max);
  if (!Number.isInteger(n)) throw new PolicyError(`${path}: expected a whole number`);
  return n;
}
function oneOf<T extends string>(v: unknown, path: string, allowed: readonly T[]): T {
  if (typeof v !== "string" || !allowed.includes(v as T)) {
    throw new PolicyError(`${path}: expected one of ${allowed.join(", ")}`);
  }
  return v as T;
}
function tier(v: unknown, path: string): Tier {
  return int(v, path, 1, 4) as Tier;
}
function ruleId(v: unknown, path: string, prefix: string, seen: Set<string>): string {
  const id = str(v, path);
  if (!new RegExp(`^${prefix}-\\d+$`).test(id)) throw new PolicyError(`${path}: id must look like ${prefix}-<n>`);
  if (seen.has(id)) throw new PolicyError(`${path}: duplicate rule id ${id}`);
  seen.add(id);
  return id;
}
function modelRef(v: unknown, path: string): ModelRef {
  const o = obj(v, path);
  keys(o, path, ["provider", "id"]);
  return { provider: str(o.provider, `${path}.provider`), id: str(o.id, `${path}.id`) };
}

// ---------- policy ----------
export function parsePolicy(text: string): Policy {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new PolicyError(`policy.yaml is not valid YAML: ${(e as Error).message}`);
  }
  const p = obj(raw, "policy");
  keys(p, "policy", [
    "version", "engine", "models", "tiers", "start", "handover", "step_up", "step_down",
    "no_switch", "cost_ceiling", "latency", "provider_error_fallback", "floors", "delegate",
    "handback", "loop_guard",
  ]);
  const ids = new Set<string>();

  const version = str(p.version, "version");
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new PolicyError("version: expected MAJOR.MINOR.PATCH");

  const e = obj(p.engine, "engine");
  keys(e, "engine", ["name", "min_confidence", "judge_timeout_ms"]);
  const engine = {
    name: oneOf(e.name, "engine.name", ["rules", "judge"] as const),
    min_confidence: num(e.min_confidence, "engine.min_confidence", 0, 1),
    judge_timeout_ms: int(e.judge_timeout_ms, "engine.judge_timeout_ms", 100, 120000),
  };

  const m = obj(p.models, "models");
  keys(m, "models", ["strong", "cheap"]);
  const models = { strong: modelRef(m.strong, "models.strong"), cheap: modelRef(m.cheap, "models.cheap") };

  const t = obj(p.tiers, "tiers");
  keys(t, "tiers", ["1", "2", "3", "4"]);
  const tiers = {} as Policy["tiers"];
  for (const k of [1, 2, 3, 4] as Tier[]) {
    const row = obj(t[String(k)], `tiers.${k}`);
    keys(row, `tiers.${k}`, ["model", "effort"]);
    tiers[k] = {
      model: oneOf(row.model, `tiers.${k}.model`, ["strong", "cheap"] as const),
      effort: oneOf(row.effort, `tiers.${k}.effort`, ["minimal", "low", "medium", "high"] as const),
    };
  }

  const s = obj(p.start, "start");
  keys(s, "start", ["id", "tier"]);
  const start = { id: ruleId(s.id, "start.id", "ST", ids), tier: tier(s.tier, "start.tier") };

  const h = obj(p.handover, "handover");
  keys(h, "handover", ["id", "to_tier", "max_plan_calls"]);
  const handover = {
    id: ruleId(h.id, "handover.id", "DN", ids),
    to_tier: tier(h.to_tier, "handover.to_tier"),
    max_plan_calls: int(h.max_plan_calls, "handover.max_plan_calls", 1, 1000),
  };

  const signalRules = <S extends string>(v: unknown, path: string, prefix: string, allowed: readonly S[]) => {
    if (!Array.isArray(v)) throw new PolicyError(`${path}: expected a list`);
    return v.map((item, i): SignalRule<S> => {
      const r = obj(item, `${path}[${i}]`);
      keys(r, `${path}[${i}]`, ["id", "signal", "at_least"], ["window_calls"]);
      const rule: SignalRule<S> = {
        id: ruleId(r.id, `${path}[${i}].id`, prefix, ids),
        signal: oneOf(r.signal, `${path}[${i}].signal`, allowed),
        at_least: int(r.at_least, `${path}[${i}].at_least`, 1, 1000),
      };
      if (r.window_calls !== undefined) rule.window_calls = int(r.window_calls, `${path}[${i}].window_calls`, 1, 1000);
      return rule;
    });
  };
  const step_up = signalRules(p.step_up, "step_up", "UP", STEP_UP_SIGNALS);
  const step_down = signalRules(p.step_down, "step_down", "DN", STEP_DOWN_SIGNALS);
  if (step_up.length < 2) throw new PolicyError("step_up: the brief needs at least 2 step-up signals");

  const ns = obj(p.no_switch, "no_switch");
  keys(ns, "no_switch", ["min_calls_between_switches", "min_calls_before_step_down", "max_payback_calls", "assume_cache_ttl_s"]);
  const no_switch = {
    min_calls_between_switches: int(ns.min_calls_between_switches, "no_switch.min_calls_between_switches", 0, 1000),
    min_calls_before_step_down: int(ns.min_calls_before_step_down, "no_switch.min_calls_before_step_down", 0, 1000),
    max_payback_calls: int(ns.max_payback_calls, "no_switch.max_payback_calls", 0, 1000),
    assume_cache_ttl_s: int(ns.assume_cache_ttl_s, "no_switch.assume_cache_ttl_s", 0, 86400),
  };

  const c = obj(p.cost_ceiling, "cost_ceiling");
  keys(c, "cost_ceiling", ["id", "usd_per_task", "cap_tier"]);
  const cost_ceiling = {
    id: ruleId(c.id, "cost_ceiling.id", "CE", ids),
    usd_per_task: num(c.usd_per_task, "cost_ceiling.usd_per_task", 0, 1000),
    cap_tier: tier(c.cap_tier, "cost_ceiling.cap_tier"),
  };

  const l = obj(p.latency, "latency");
  keys(l, "latency", ["id", "target_ms"]);
  const latency = { id: ruleId(l.id, "latency.id", "LT", ids), target_ms: int(l.target_ms, "latency.target_ms", 1) };

  const f = obj(p.provider_error_fallback, "provider_error_fallback");
  keys(f, "provider_error_fallback", ["id", "to_tier", "after_failures"]);
  const provider_error_fallback = {
    id: ruleId(f.id, "provider_error_fallback.id", "FB", ids),
    to_tier: tier(f.to_tier, "provider_error_fallback.to_tier"),
    after_failures: int(f.after_failures, "provider_error_fallback.after_failures", 1, 10),
  };

  if (!Array.isArray(p.floors)) throw new PolicyError("floors: expected a list");
  const floors = p.floors.map((item, i) => {
    const r = obj(item, `floors[${i}]`);
    keys(r, `floors[${i}]`, ["id", "path_dirs", "min_tier"]);
    if (!Array.isArray(r.path_dirs) || r.path_dirs.length === 0) throw new PolicyError(`floors[${i}].path_dirs: expected a non-empty list`);
    return {
      id: ruleId(r.id, `floors[${i}].id`, "FL", ids),
      path_dirs: r.path_dirs.map((d, j) => {
        const dir = str(d, `floors[${i}].path_dirs[${j}]`);
        if (dir.includes("/")) throw new PolicyError(`floors[${i}].path_dirs[${j}]: one folder name, no "/"`);
        return dir;
      }),
      min_tier: tier(r.min_tier, `floors[${i}].min_tier`),
    };
  });

  const dl = obj(p.delegate, "delegate");
  keys(dl, "delegate", ["id", "tier", "refuse_from_tier", "timeout_s"]);
  const delegate = {
    id: ruleId(dl.id, "delegate.id", "DL", ids),
    tier: tier(dl.tier, "delegate.tier"),
    refuse_from_tier: tier(dl.refuse_from_tier, "delegate.refuse_from_tier"),
    timeout_s: int(dl.timeout_s, "delegate.timeout_s", 10, 7200),
  };

  const hb = obj(p.handback, "handback");
  keys(hb, "handback", ["id", "after_calls"]);
  const handback = { id: ruleId(hb.id, "handback.id", "HB", ids), after_calls: int(hb.after_calls, "handback.after_calls", 1, 1000) };

  const lg = obj(p.loop_guard, "loop_guard");
  keys(lg, "loop_guard", ["id", "identical_calls"]);
  const loop_guard = { id: ruleId(lg.id, "loop_guard.id", "LP", ids), identical_calls: int(lg.identical_calls, "loop_guard.identical_calls", 2, 1000) };

  return {
    version, engine, models, tiers, start, handover, step_up, step_down, no_switch,
    cost_ceiling, latency, provider_error_fallback, floors, delegate, handback, loop_guard,
  };
}

// ---------- prices ----------
export function parsePrices(text: string): Prices {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new PolicyError(`prices.yaml is not valid YAML: ${(e as Error).message}`);
  }
  const p = obj(raw, "prices");
  keys(p, "prices", ["version", "models"], ["price_gap_check"]);
  const models: Record<string, ModelPrice> = {};
  for (const [id, v] of Object.entries(obj(p.models, "prices.models"))) {
    const path = `prices.models.${id}`;
    const m = obj(v, path);
    keys(m, path, ["provider", "input", "output", "cache_read", "cache_write_premium", "cache_ttl_s", "effort_change_keeps_cache", "source"], ["cache_min_tokens", "cache_block_tokens", "note"]);
    if (typeof m.effort_change_keeps_cache !== "boolean") throw new PolicyError(`${path}.effort_change_keeps_cache: expected true or false`);
    models[id] = {
      provider: str(m.provider, `${path}.provider`),
      input: num(m.input, `${path}.input`),
      output: num(m.output, `${path}.output`),
      cache_read: num(m.cache_read, `${path}.cache_read`),
      cache_write_premium: num(m.cache_write_premium, `${path}.cache_write_premium`),
      cache_ttl_s: m.cache_ttl_s === null ? null : int(m.cache_ttl_s, `${path}.cache_ttl_s`),
      cache_min_tokens: m.cache_min_tokens === undefined || m.cache_min_tokens === null ? null : int(m.cache_min_tokens, `${path}.cache_min_tokens`),
      cache_block_tokens: m.cache_block_tokens === undefined || m.cache_block_tokens === null ? null : int(m.cache_block_tokens, `${path}.cache_block_tokens`, 1),
      effort_change_keeps_cache: m.effort_change_keeps_cache,
    };
  }
  return { version: str(String(p.version), "prices.version"), models };
}

// Both files must agree: every pool model needs a price.
export function checkPricesCoverPolicy(policy: Policy, prices: Prices): void {
  for (const role of ["strong", "cheap"] as Role[]) {
    const ref = policy.models[role];
    const price = prices.models[ref.id];
    if (!price) throw new PolicyError(`prices.yaml has no entry for models.${role} (${ref.id})`);
    if (price.provider !== ref.provider) throw new PolicyError(`prices.yaml: ${ref.id} provider ${price.provider} != policy ${ref.provider}`);
  }
}

export interface Loaded {
  policy: Policy;
  prices: Prices;
  policyFile: string;
  pricesFile: string;
}

// Reads both files from the plugin folder (or PI_ROUTE_POLICY / PI_ROUTE_PRICES). Throws PolicyError.
export function loadAll(env: Record<string, string | undefined> = process.env): Loaded {
  const policyFile = env.PI_ROUTE_POLICY || new URL("../policy.yaml", import.meta.url).pathname;
  const pricesFile = env.PI_ROUTE_PRICES || new URL("../prices.yaml", import.meta.url).pathname;
  const read = (f: string) => {
    try {
      return readFileSync(f, "utf8");
    } catch (e) {
      throw new PolicyError(`cannot read ${f}: ${(e as Error).message}`);
    }
  };
  const policy = parsePolicy(read(policyFile));
  const prices = parsePrices(read(pricesFile));
  checkPricesCoverPolicy(policy, prices);
  return { policy, prices, policyFile, pricesFile };
}

export const roleOf = (policy: Policy, t: Tier): Role => policy.tiers[t].model;
