"""Brier score of PREDICTIONS.md against FAILURES.md.

    python scripts/brier.py [PREDICTIONS.md] [FAILURES.md]

PREDICTIONS.md (frozen at the interim) has a table whose rows start with
`| S<n>: ... |` and whose third column is the probability, e.g. `**0.15**`.

FAILURES.md must contain an outcome table with this header (any extra columns
after the second are ignored):

    | Scenario | Happened | Evidence |
    |---|---|---|
    | S1 | no | ... |
    | S2 | yes | ... |

Happened is `yes` or `no`. Every predicted scenario needs exactly one row.
Brier score = mean over scenarios of (probability - outcome)^2; 0 is perfect,
0.25 is what always answering 0.5 scores.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PRED_ROW = re.compile(r"^\|\s*(S\d+)\b[^|]*\|[^|]*\|\s*\**\s*([01](?:\.\d+)?)\s*\**\s*\|")
OUTCOME_HEADER = re.compile(r"^\|\s*Scenario\s*\|\s*Happened\s*\|", re.I)
OUTCOME_ROW = re.compile(r"^\|\s*(S\d+)\s*\|\s*(yes|no)\s*\|", re.I)


def read_predictions(text: str) -> dict[str, float]:
    preds: dict[str, float] = {}
    for line in text.splitlines():
        m = PRED_ROW.match(line.strip())
        if m:
            if m.group(1) in preds:
                raise ValueError(f"{m.group(1)} predicted twice")
            preds[m.group(1)] = float(m.group(2))
    if not preds:
        raise ValueError("no prediction rows found (| S<n>: ... | ... | <p> | ...)")
    return preds


def read_outcomes(text: str) -> dict[str, int]:
    outcomes: dict[str, int] = {}
    in_table = False
    for line in text.splitlines():
        s = line.strip()
        if OUTCOME_HEADER.match(s):
            in_table = True
            continue
        if in_table:
            if not s.startswith("|"):
                in_table = False
                continue
            m = OUTCOME_ROW.match(s)
            if m:
                if m.group(1) in outcomes:
                    raise ValueError(f"{m.group(1)} has two outcome rows")
                outcomes[m.group(1)] = 1 if m.group(2).lower() == "yes" else 0
    if not outcomes:
        raise ValueError("no outcome table found (| Scenario | Happened | ... |)")
    return outcomes


def brier(preds: dict[str, float], outcomes: dict[str, int]) -> tuple[float, list[tuple[str, float, int, float]]]:
    missing = sorted(set(preds) - set(outcomes))
    extra = sorted(set(outcomes) - set(preds))
    if missing or extra:
        raise ValueError(f"scenarios without outcome: {missing}; outcomes without prediction: {extra}")
    rows = [(s, preds[s], outcomes[s], (preds[s] - outcomes[s]) ** 2) for s in sorted(preds)]
    return sum(r[3] for r in rows) / len(rows), rows


def main(argv: list[str]) -> int:
    pred_path = Path(argv[1]) if len(argv) > 1 else ROOT / "PREDICTIONS.md"
    fail_path = Path(argv[2]) if len(argv) > 2 else ROOT / "FAILURES.md"
    score, rows = brier(
        read_predictions(pred_path.read_text(encoding="utf-8")),
        read_outcomes(fail_path.read_text(encoding="utf-8")),
    )
    print("| Scenario | Predicted p | Happened | (p - outcome)^2 |")
    print("|---|---|---|---|")
    for s, p, o, sq in rows:
        print(f"| {s} | {p:.2f} | {'yes' if o else 'no'} | {sq:.4f} |")
    print(f"\nBrier score: {score:.4f} over {len(rows)} scenarios (0 = perfect; 0.25 = always saying 0.5)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
