"""Figures per configuration, computed from Harbor job folders (never typed by hand).

    python scripts/analyze.py <job-dir> [<job-dir> ...] [--md OUT.md] [--json OUT.json]

Sources, per trial folder (<job>/<task>__<id>/):
  result.json                       Harbor: task name, verifier reward, timings, exception
  agent/pi/sessions/*.jsonl         Pi's own session (level 1): one assistant message per LLM request
  agent/pi-route/children/*.jsonl   Pi sessions of delegated sub-tasks (level 2), Best only
  agent/pi-route/*.jsonl            pi-route trace (plugin_loaded, decisions, receipt), Best only

Figures per configuration (ARCHITECTURE.md section 4):
  passed / total; list-price cost per passed task split into cached input, uncached input and
  output; cache hit rate; median latency per LLM call; wall-clock per task; switches.
Paid cost is $0 (free tiers); every $ figure here is a LIST-PRICE EQUIVALENT from plugin/prices.yaml.

Counting rules (written down so they can be checked):
  * An LLM call = one assistant message in a Pi session, including ones that ended in a provider
    error (they were requests, and Gemini counts them against the daily quota).
  * Tokens: uncached input = usage.input + usage.cacheWrite; cached input = usage.cacheRead.
  * A switch is counted between consecutive successful level-1 calls: a different provider/model is
    a model switch; the same model with a different thinkingLevel is an effort switch.
  * `pi --print` exits 0 even when its last request failed, so a trial whose last level-1 assistant
    message has stopReason "error" is marked ended_in_error.
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parents[1]
PRICES = ROOT / "plugin" / "prices.yaml"


# ---------------------------------------------------------------- inputs

def load_prices(path: Path = PRICES) -> dict[str, dict[str, float]]:
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    out: dict[str, dict[str, float]] = {}
    for key, p in doc["models"].items():
        out[key] = {
            "input": float(p["input"]),
            "output": float(p["output"]),
            "cache_read": float(p["cache_read"]),
            "cache_write_premium": float(p.get("cache_write_premium", 0)),
        }
    return out


def model_key(provider: str, model: str) -> str:
    # prices.yaml is keyed by Pi's model id (the provider is a field inside each entry).
    # Pi's NVIDIA ids already carry the vendor ("nvidia/nemotron-..."), Gemini ids do not.
    return model


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return rows


@dataclass
class Call:
    level: int
    model: str
    ok: bool
    thinking: str | None
    uncached: int
    cached: int
    output: int
    cache_write: int
    input_only: int
    latency_ms: int | None
    error: str | None


def session_calls(path: Path, level: int) -> list[Call]:
    calls = []
    for r in read_jsonl(path):
        if r.get("type") != "message":
            continue
        m = r.get("message", {})
        if m.get("role") != "assistant":
            continue
        u = m.get("usage") or {}
        ok = m.get("stopReason") != "error"
        calls.append(
            Call(
                level=level,
                model=model_key(m.get("provider", "?"), m.get("model", "?")),
                ok=ok,
                thinking=m.get("thinkingLevel"),
                uncached=int(u.get("input", 0)) + int(u.get("cacheWrite", 0)),
                cached=int(u.get("cacheRead", 0)),
                output=int(u.get("output", 0)),
                cache_write=int(u.get("cacheWrite", 0)),
                input_only=int(u.get("input", 0)),
                latency_ms=m.get("durationMs"),
                error=None if ok else str(m.get("errorMessage", ""))[:300],
            )
        )
    return calls


def list_cost(c: Call, prices: dict[str, dict[str, float]]) -> dict[str, float] | None:
    p = prices.get(c.model)
    if p is None:
        return None
    unc = (c.input_only * p["input"] + c.cache_write * p["input"] * (1 + p["cache_write_premium"])) / 1e6
    cac = c.cached * p["cache_read"] / 1e6
    out = c.output * p["output"] / 1e6
    return {"uncached_input": unc, "cached_input": cac, "output": out, "total": unc + cac + out}


def count_switches(calls: list[Call]) -> dict[str, int]:
    model = effort = 0
    prev: Call | None = None
    for c in calls:
        if c.level != 1 or not c.ok:
            continue
        if prev is not None:
            if c.model != prev.model:
                model += 1
            elif c.thinking != prev.thinking:
                effort += 1
        prev = c
    return {"model": model, "effort_only": effort}


def seconds(t: dict[str, Any] | None) -> float | None:
    if not t or not t.get("started_at") or not t.get("finished_at"):
        return None
    a = datetime.fromisoformat(t["started_at"].replace("Z", "+00:00"))
    b = datetime.fromisoformat(t["finished_at"].replace("Z", "+00:00"))
    return (b - a).total_seconds()


def config_label(job_config: dict[str, Any]) -> str:
    agents = job_config.get("agents") or [{}]
    model = agents[0].get("model_name") or ""
    if model == "pi-route/auto":
        return "Best"
    if model.startswith("google/"):
        return "A"
    if model.startswith("nvidia/"):
        return "B"
    return model or "?"


# ---------------------------------------------------------------- per trial

@dataclass
class Trial:
    config: str
    task: str
    folder: str
    reward: float | None
    passed: bool
    exception: str | None
    agent_seconds: float | None
    calls: list[Call] = field(default_factory=list)
    sessions: int = 0
    child_sessions: int = 0
    plugin_loaded: bool | None = None
    trace_delegations: int | None = None
    receipt: dict[str, Any] | None = None
    ended_in_error: bool = False


def read_trial(folder: Path, config: str) -> Trial | None:
    res_path = folder / "result.json"
    if not res_path.exists():
        return None
    res = json.loads(res_path.read_text(encoding="utf-8"))
    rewards = (res.get("verifier_result") or {}).get("rewards") or {}
    reward = rewards.get("reward", next(iter(rewards.values()), None)) if rewards else None
    exc = (res.get("exception_info") or {}).get("exception_type")
    t = Trial(
        config=config,
        task=res.get("task_name", folder.name).split("/")[-1],
        folder=folder.name,
        reward=reward,
        passed=reward is not None and float(reward) >= 1.0,
        exception=exc,
        agent_seconds=seconds(res.get("agent_execution")),
    )
    agent = folder / "agent"
    for s in sorted((agent / "pi" / "sessions").glob("*.jsonl")):
        t.sessions += 1
        t.calls += session_calls(s, 1)
    level1 = [c for c in t.calls if c.level == 1]
    t.ended_in_error = bool(level1) and not level1[-1].ok
    for s in sorted((agent / "pi-route" / "children").glob("*.jsonl")):
        t.child_sessions += 1
        t.calls += session_calls(s, 2)
    traces = sorted((agent / "pi-route").glob("*.jsonl"))
    if traces or config == "Best":
        records = [r for p in traces for r in read_jsonl(p)]
        t.plugin_loaded = any(r.get("event") == "plugin_loaded" for r in records)
        t.trace_delegations = sum(1 for r in records if r.get("event") == "delegate_end")
        receipts = [r for r in records if r.get("event") == "receipt" and r.get("level", 1) == 1]
        t.receipt = receipts[-1] if receipts else None
    return t


def trial_figures(t: Trial, prices: dict[str, dict[str, float]]) -> dict[str, Any]:
    cost = {"uncached_input": 0.0, "cached_input": 0.0, "output": 0.0, "total": 0.0}
    unpriced = set()
    by_model: dict[str, int] = {}
    for c in t.calls:
        by_model[c.model] = by_model.get(c.model, 0) + 1
        lc = list_cost(c, prices)
        if lc is None:
            unpriced.add(c.model)
            continue
        for k in cost:
            cost[k] += lc[k]
    unc = sum(c.uncached for c in t.calls)
    cac = sum(c.cached for c in t.calls)
    lat = [c.latency_ms for c in t.calls if c.ok and c.latency_ms is not None]
    return {
        "config": t.config,
        "task": t.task,
        "trial": t.folder,
        "passed": t.passed,
        "reward": t.reward,
        "exception": t.exception,
        "ended_in_error": t.ended_in_error,
        "agent_seconds": t.agent_seconds,
        "calls": len(t.calls),
        "calls_level1": sum(1 for c in t.calls if c.level == 1),
        "calls_level2": sum(1 for c in t.calls if c.level == 2),
        "error_calls": sum(1 for c in t.calls if not c.ok),
        "calls_by_model": by_model,
        "tokens": {"uncached_input": unc, "cached_input": cac, "output": sum(c.output for c in t.calls)},
        "cache_hit_rate": round(cac / (unc + cac), 4) if unc + cac else None,
        "list_cost_usd": {k: round(v, 8) for k, v in cost.items()},
        "unpriced_models": sorted(unpriced),
        "median_latency_ms": statistics.median(lat) if lat else None,
        "switches": count_switches(t.calls),
        "delegations": t.child_sessions,
        "sessions": t.sessions,
        "plugin_loaded": t.plugin_loaded,
        "trace_delegations": t.trace_delegations,
        "receipt_check": receipt_check(t, cost, prices),
    }


def receipt_check(t: Trial, cost: dict[str, float], prices: dict[str, dict[str, float]] | None = None) -> dict[str, Any] | None:
    """Plugin's own receipt vs this independent count from Pi's sessions.

    The receipt prices successful calls only. Two kinds of session entries are not in it on purpose:
    a call that failed but still reported usage (a Gemini 503 in the middle of a reply reports its input
    tokens; this script prices them, the receipt does not), and a call LP-1 aborted before sending
    (stopReason "aborted", zero tokens). `match` compares like with like; `failed_call_usd` shows the gap.
    """
    if t.receipt is None:
        return None
    r = t.receipt
    sent_ok = [c for c in t.calls if c.ok and (c.input_only or c.cached or c.output or c.cache_write)]
    failed_with_usage = [c for c in t.calls if not c.ok and (c.input_only or c.cached or c.output)]
    ok_usd = failed_usd = 0.0
    for group, acc in ((sent_ok, "ok"), (failed_with_usage, "failed")):
        for c in group:
            lc = list_cost(c, prices or {}) if prices else None
            if lc:
                if acc == "ok":
                    ok_usd += lc["total"]
                else:
                    failed_usd += lc["total"]
    receipt_calls = (r.get("calls") or {}).get("total")
    receipt_usd = (r.get("cost_usd_list") or {}).get("total")
    return {
        "receipt_calls": receipt_calls,
        "session_calls_ok": len(sent_ok),
        "receipt_usd": receipt_usd,
        "session_usd_ok_calls": round(ok_usd, 8),
        "session_usd_all": round(cost["total"], 8),
        "failed_calls_with_usage": len(failed_with_usage),
        "failed_call_usd": round(failed_usd, 8),
        "receipt_switches": r.get("switches"),
        "session_switches": count_switches(t.calls),
        "match": receipt_calls == len(sent_ok)
        and receipt_usd is not None
        and abs(receipt_usd - ok_usd) < 1e-6
        and r.get("switches") == count_switches(t.calls),
    }


# ---------------------------------------------------------------- per configuration

def config_figures(rows: list[dict[str, Any]], trials: list[Trial]) -> dict[str, Any]:
    n = len(rows)
    passed = sum(1 for r in rows if r["passed"])
    cost = {k: sum(r["list_cost_usd"][k] for r in rows) for k in ("uncached_input", "cached_input", "output", "total")}
    unc = sum(r["tokens"]["uncached_input"] for r in rows)
    cac = sum(r["tokens"]["cached_input"] for r in rows)
    lat = [c.latency_ms for t in trials for c in t.calls if c.ok and c.latency_ms is not None]
    wall = [r["agent_seconds"] for r in rows if r["agent_seconds"] is not None]
    calls_by_model: dict[str, int] = {}
    for r in rows:
        for m, k in r["calls_by_model"].items():
            calls_by_model[m] = calls_by_model.get(m, 0) + k
    per_pass = {k: (round(v / passed, 6) if passed else None) for k, v in cost.items()}
    return {
        "tasks": n,
        "passed": passed,
        "paid_usd": 0.0,
        "list_cost_usd_total": {k: round(v, 6) for k, v in cost.items()},
        "list_cost_usd_per_passed_task": per_pass,
        "cache_hit_rate": round(cac / (unc + cac), 4) if unc + cac else None,
        "median_latency_ms_per_call": statistics.median(lat) if lat else None,
        "wall_clock_s_per_task_median": statistics.median(wall) if wall else None,
        "wall_clock_s_total": round(sum(wall), 1) if wall else None,
        "switches_model": sum(r["switches"]["model"] for r in rows),
        "switches_effort_only": sum(r["switches"]["effort_only"] for r in rows),
        "delegations": sum(r["delegations"] for r in rows),
        "calls": sum(r["calls"] for r in rows),
        "calls_per_task_mean": round(sum(r["calls"] for r in rows) / n, 1) if n else None,
        "error_calls": sum(r["error_calls"] for r in rows),
        "calls_by_model": calls_by_model,
        "trials_ended_in_error": sum(1 for r in rows if r["ended_in_error"]),
        "trials_with_harbor_exception": sum(1 for r in rows if r["exception"]),
        "unpriced_models": sorted({m for r in rows for m in r["unpriced_models"]}),
    }


def money(v: float | None) -> str:
    return "n/a" if v is None else f"${v:.4f}"


def render_md(figs: dict[str, dict[str, Any]], rows: list[dict[str, Any]]) -> str:
    order = [c for c in ("A", "B", "Best") if c in figs] + [c for c in figs if c not in ("A", "B", "Best")]
    out = [
        "**Actual spend is $0** for every configuration (both models on free tiers). The other $ columns are",
        "**reference spend**: the same tokens at the published list prices in `plugin/prices.yaml` (input x input",
        "price + cached input x cached price + output x output price). It is an estimate of what the run would",
        "have cost, not money saved.",
        "",
        "| Config | Passed | Actual $ | Reference $ (all tasks) | Reference $/passed task | uncached in | cached in | output | Cache hit rate | Median latency/call | Wall-clock/task (median) | Switches (model / effort) | Delegations | Calls (errors) |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for c in order:
        f = figs[c]
        pp = f["list_cost_usd_per_passed_task"]
        hit = "n/a" if f["cache_hit_rate"] is None else f"{f['cache_hit_rate']:.1%}"
        lat = "n/a" if f["median_latency_ms_per_call"] is None else f"{f['median_latency_ms_per_call'] / 1000:.1f} s"
        wall = "n/a" if f["wall_clock_s_per_task_median"] is None else f"{f['wall_clock_s_per_task_median']:.0f} s"
        out.append(
            f"| {c} | {f['passed']}/{f['tasks']} | $0 | {money(f['list_cost_usd_total']['total'])} | {money(pp['total'])} | {money(pp['uncached_input'])} | "
            f"{money(pp['cached_input'])} | {money(pp['output'])} | {hit} | {lat} | {wall} | "
            f"{f['switches_model']} / {f['switches_effort_only']} | {f['delegations']} | {f['calls']} ({f['error_calls']}) |"
        )
    out += ["", "Per task:", "",
            "| Config | Task | Passed | Calls (L1+L2, errors) | Reference $ | Cache hit | Switches | Delegations | Notes |",
            "|---|---|---|---|---|---|---|---|---|"]
    for r in sorted(rows, key=lambda r: (r["task"], order.index(r["config"]) if r["config"] in order else 9)):
        notes = []
        if r["exception"]:
            notes.append(f"Harbor: {r['exception']}")
        if r["ended_in_error"]:
            notes.append("last call failed")
        if r["config"] == "Best" and not r["plugin_loaded"]:
            notes.append("NO plugin_loaded")
        rc = r["receipt_check"]
        if rc is not None and not rc["match"]:
            notes.append("receipt differs from sessions")
        if rc is not None and rc["failed_calls_with_usage"]:
            notes.append(f"{rc['failed_calls_with_usage']} failed calls reported usage ({money(rc['failed_call_usd'])}, priced here, not in the receipt)")
        if r["unpriced_models"]:
            notes.append("unpriced: " + ", ".join(r["unpriced_models"]))
        hit = "n/a" if r["cache_hit_rate"] is None else f"{r['cache_hit_rate']:.0%}"
        out.append(
            f"| {r['config']} | {r['task']} | {'yes' if r['passed'] else 'no'} | "
            f"{r['calls_level1']}+{r['calls_level2']} ({r['error_calls']}) | {money(r['list_cost_usd']['total'])} | {hit} | "
            f"{r['switches']['model']} / {r['switches']['effort_only']} | {r['delegations']} | {'; '.join(notes)} |"
        )
    return "\n".join(out) + "\n"


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("jobs", nargs="+", type=Path)
    ap.add_argument("--md", type=Path)
    ap.add_argument("--json", type=Path)
    a = ap.parse_args(argv)
    prices = load_prices()
    trials: list[Trial] = []
    for job in a.jobs:
        cfg = config_label(json.loads((job / "config.json").read_text(encoding="utf-8")))
        for folder in sorted(p for p in job.iterdir() if p.is_dir()):
            t = read_trial(folder, cfg)
            if t is not None:
                trials.append(t)
    if not trials:
        print("no finished trials found", file=sys.stderr)
        return 1
    rows = [trial_figures(t, prices) for t in trials]
    figs = {
        c: config_figures([r for r in rows if r["config"] == c], [t for t in trials if t.config == c])
        for c in dict.fromkeys(r["config"] for r in rows)
    }
    md = render_md(figs, rows)
    print(md)
    if a.md:
        a.md.write_text(md, encoding="utf-8")
    if a.json:
        a.json.write_text(json.dumps({"configs": figs, "trials": rows}, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
