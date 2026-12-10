#!/usr/bin/env bash
# Captures tool event payloads during the smoke bug-fix task (Nemotron). Output: docs/probes/toolevents.jsonl
set -uo pipefail
REPO=$(mktemp -d); cd "$REPO"; git init -q
printf 'def add(a, b):\n    return a - b\n' > calc.py
printf 'from calc import add\nassert add(2, 3) == 5, "add is broken"\nprint("OK")\n' > test_calc.py
export TOOLEVENTS_LOG=/work/docs/probes/toolevents.jsonl; : > "$TOOLEVENTS_LOG"
echo "First run 'python3 test_calc.py' to see it fail. Then fix the bug in calc.py, and run the test again to confirm it prints OK." \
 | pi --print --mode json --no-session -e /work/docker/probes/toolevents.ts --provider nvidia --model nvidia/nemotron-3.5-lightning-30b-a3b > /dev/null 2>&1
cat "$TOOLEVENTS_LOG"
