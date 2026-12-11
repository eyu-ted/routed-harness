"""Copy each task's pass/fail from Harbor into its pi-route trace, and list all outcomes.

    python scripts/attach_outcomes.py <job-dir> [<job-dir> ...]

For every trial folder (<job>/<task>__<id>/) with a finished result.json:
  * appends one record to each level-1 pi-route trace (agent/pi-route/<session>.jsonl):
        {"event": "outcome", "task": ..., "reward": ..., "passed": ..., "source": "harbor result.json", ...}
    so a trace read on its own says whether its task passed. Re-running is safe: a trace that
    already has an outcome record is left alone.
  * writes <job>/outcomes.csv (config, task, trial, reward, passed, harbor exception) for every
    trial, including A and B, which have no pi-route trace.
"""

from __future__ import annotations

import csv
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from analyze import config_label, read_jsonl  # noqa: E402


def outcome_of(result: dict) -> tuple[float | None, bool, str | None]:
    rewards = (result.get("verifier_result") or {}).get("rewards") or {}
    reward = rewards.get("reward", next(iter(rewards.values()), None)) if rewards else None
    passed = reward is not None and float(reward) >= 1.0
    return reward, passed, (result.get("exception_info") or {}).get("exception_type")


def attach(job: Path) -> list[dict]:
    cfg = config_label(json.loads((job / "config.json").read_text(encoding="utf-8")))
    rows = []
    for folder in sorted(p for p in job.iterdir() if p.is_dir()):
        res_path = folder / "result.json"
        if not res_path.exists():
            continue
        result = json.loads(res_path.read_text(encoding="utf-8"))
        reward, passed, exc = outcome_of(result)
        task = result.get("task_name", folder.name).split("/")[-1]
        rows.append({"config": cfg, "task": task, "trial": folder.name, "reward": reward,
                     "passed": passed, "harbor_exception": exc or ""})
        for trace in sorted((folder / "agent" / "pi-route").glob("*.jsonl")):
            records = read_jsonl(trace)
            if any(r.get("event") == "outcome" for r in records):
                continue
            if not any(r.get("event") == "plugin_loaded" and r.get("level", 1) == 1 for r in records):
                continue
            rec = {
                "event": "outcome",
                "ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "task": task,
                "trial": folder.name,
                "reward": reward,
                "passed": passed,
                "harbor_exception": exc,
                "source": "harbor result.json",
            }
            with trace.open("a", encoding="utf-8", newline="\n") as f:
                f.write(json.dumps(rec) + "\n")
    with (job / "outcomes.csv").open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["config", "task", "trial", "reward", "passed", "harbor_exception"])
        w.writeheader()
        w.writerows(rows)
    return rows


def main(argv: list[str]) -> int:
    if not argv:
        print(__doc__)
        return 2
    for job in map(Path, argv):
        rows = attach(job)
        passed = sum(1 for r in rows if r["passed"])
        print(f"{job}: {passed}/{len(rows)} passed -> {job / 'outcomes.csv'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
