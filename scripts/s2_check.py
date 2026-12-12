"""Check interim scenario S2 against every saved Pi session.

    python scripts/s2_check.py [folder ...]      (default: practice heldout docs/probes)

S2 counts as happened if an NVIDIA HTTP 429 arrived while more than one Pi process was using the NVIDIA key.
For every Pi session file it finds the time span in which that session called NVIDIA (first to last NVIDIA
assistant message). For every NVIDIA 429 (a failed Pi call whose error mentions 429, or a 429 the NVIDIA proxy
waited out or passed on) it counts how many NVIDIA spans contain that moment. Prints one line per 429 with more
than one span, then a summary.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def ts(s: str | int | float) -> float:
    if isinstance(s, (int, float)):
        return s / 1000 if s > 1e11 else float(s)
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def sessions(folders: list[Path]):
    for folder in folders:
        for f in folder.rglob("*.jsonl"):
            if "pi-route" in f.parts or f.name.endswith("-proxy.jsonl"):
                continue
            yield f


def nvidia_span(f: Path) -> tuple[float, float, list[float]] | None:
    times: list[float] = []
    errs: list[float] = []
    try:
        lines = f.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return None
    for line in lines:
        try:
            e = json.loads(line)
        except json.JSONDecodeError:
            continue
        m = e.get("message") if isinstance(e, dict) else None
        if not isinstance(m, dict) or m.get("role") != "assistant" or m.get("provider") != "nvidia":
            continue
        t = e.get("timestamp") or m.get("timestamp")
        if t is None:
            continue
        times.append(ts(t))
        if m.get("stopReason") == "error" and "429" in str(m.get("errorMessage", "")):
            errs.append(ts(t))
    if not times:
        return None
    return min(times), max(times), errs


def proxy_429s(folders: list[Path]) -> list[tuple[float, str]]:
    out = []
    for folder in folders:
        for f in folder.rglob("nvidia-proxy.jsonl"):
            for line in f.read_text(encoding="utf-8", errors="replace").splitlines():
                try:
                    e = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if e.get("event") in ("retry_429", "pass_429"):
                    out.append((ts(e["ts"]), str(f.relative_to(ROOT))))
    return out


def main(argv: list[str]) -> int:
    folders = [ROOT / a for a in argv] if argv else [ROOT / "practice", ROOT / "heldout", ROOT / "docs" / "probes"]
    spans: dict[str, tuple[float, float]] = {}
    events: list[tuple[float, str]] = []
    seen: set[tuple[float, float]] = set()
    for f in sessions(folders):
        r = nvidia_span(f)
        if r is None:
            continue
        a, b, errs = r
        if (a, b) in seen:  # the same session saved twice (probe copies)
            continue
        seen.add((a, b))
        rel = str(f.relative_to(ROOT))
        spans[rel] = (a, b)
        events += [(t, rel) for t in errs]
    events += proxy_429s(folders)
    overlapping = 0
    for t, src in sorted(events):
        active = [k for k, (a, b) in spans.items() if a <= t <= b]
        if len(active) > 1:
            overlapping += 1
            when = datetime.utcfromtimestamp(t).strftime("%Y-%m-%d %H:%M:%S")
            print(f"{when} UTC  429 from {src}; NVIDIA sessions active: {len(active)}: {active}")
    print(f"NVIDIA sessions: {len(spans)}; NVIDIA 429s found: {len(events)}; "
          f"429s while more than one NVIDIA session was active: {overlapping}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
