"""Replace API key values with a placeholder in every text file under the given folders.

Usage: python scripts/redact_keys.py <dir>... [--check]

Why: in practice job A-practice (11 Dec 2026) the agent ran `env` in the task container, and the output - with
GEMINI_API_KEY and NVIDIA_API_KEY - went into Pi's session file, pi.txt and trajectory.json. The adapter now
unsets the keys in the agent's shell (Pi setting shellCommandPrefix), and run.sh calls this script after every
job as a second line of defence. The values come from the environment or .env, never from the command line.

--check: report files that still hold a key value (exit 1 if any), change nothing.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
KEY_NAMES = ("GEMINI_API_KEY", "NVIDIA_API_KEY")
# Also catch key-shaped strings whose exact value is not in .env (e.g. an old, rotated key).
PREFIXES = ("nvapi-", "AQ.Ab8", "AIza")


def key_values() -> dict[str, str]:
    found = {n: os.environ[n] for n in KEY_NAMES if os.environ.get(n)}
    env_file = REPO / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            name, _, value = line.partition("=")
            name, value = name.strip(), value.strip().strip('"').strip("'")
            if name in KEY_NAMES and value:
                found.setdefault(name, value)
    return {n: v for n, v in found.items() if len(v) >= 16}


def redact_text(text: str, keys: dict[str, str]) -> tuple[str, int]:
    count = 0
    for name, value in keys.items():
        n = text.count(value)
        if n:
            text = text.replace(value, f"<redacted:{name}>")
            count += n
    return text, count


def leftover_prefixes(text: str) -> list[str]:
    return [p for p in PREFIXES if p in text]


def main(argv: list[str]) -> int:
    check = "--check" in argv
    dirs = [Path(a) for a in argv if not a.startswith("--")]
    if not dirs:
        print(__doc__)
        return 2
    keys = key_values()
    if not keys:
        print("redact_keys: no key values found in the environment or .env", file=sys.stderr)
        return 2
    changed = flagged = 0
    for d in dirs:
        for f in sorted(p for p in d.rglob("*") if p.is_file()):
            try:
                text = f.read_bytes().decode("utf-8")  # bytes: keep line endings exactly
            except (UnicodeDecodeError, OSError):
                continue
            new, n = redact_text(text, keys)
            rest = leftover_prefixes(new)
            if check:
                if n or rest:
                    flagged += 1
                    print(f"KEY FOUND: {f} ({n} exact, prefixes {rest})")
                continue
            if n:
                f.write_bytes(new.encode("utf-8"))
                changed += 1
                print(f"redacted {n} key value(s): {f}")
            if rest:
                flagged += 1
                print(f"WARNING: key-shaped text left (not a current key value) {rest}: {f}")
    if check:
        print(f"redact_keys --check: {flagged} file(s) with keys")
        return 1 if flagged else 0
    print(f"redact_keys: {changed} file(s) changed, {flagged} warning(s)")
    return 1 if flagged else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
