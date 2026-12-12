"""Join pi-route's trace records into one record per routing decision.

    python scripts/join_traces.py traces/best-*.jsonl

pi-route writes a `route_decision` record before each LLM call (engine input and output, the rule that fired,
the stay/switch estimate), then a `usage_reported` record after the call (the tokens the provider reported),
and an `outcome` record once Harbor has graded the task (scripts/attach_outcomes.py). This script copies each
`route_decision` and adds:

  * `reported_usage`: the usage of the call that decision routed (the `usage_reported` records that follow it,
    before the next decision; a call Pi retried after an error has more than one, failed ones first),
  * `outcome`: the task's outcome record.

Output: <trace>.decisions.jsonl next to each input. The input files are not changed.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


def join(path: Path) -> Path:
    records = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    outcome = next((r for r in records if r.get("event") == "outcome"), None)
    out: list[dict] = []
    current: dict | None = None
    for r in records:
        if r.get("event") == "route_decision":
            current = dict(r)
            current["reported_usage"] = []
            current["outcome"] = None if outcome is None else {
                k: outcome.get(k) for k in ("passed", "reward", "source", "task")
            }
            out.append(current)
        elif r.get("event") == "usage_reported" and current is not None:
            current["reported_usage"].append({k: r.get(k) for k in ("call_index", "model", "effort", "stop", "error", "usage", "latency_ms")})
    target = path.with_name(path.stem + ".decisions.jsonl")
    target.write_text("".join(json.dumps(d) + "\n" for d in out), encoding="utf-8")
    return target


def main(argv: list[str]) -> int:
    for a in argv:
        p = Path(a)
        if p.name.endswith(".decisions.jsonl"):
            continue
        t = join(p)
        rows = [json.loads(l) for l in t.read_text(encoding="utf-8").splitlines()]
        missing = sum(1 for d in rows if not d["reported_usage"])
        print(f"{t}: {len(rows)} decisions, {missing} without reported usage, outcome attached: {rows[0]['outcome'] is not None if rows else False}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
