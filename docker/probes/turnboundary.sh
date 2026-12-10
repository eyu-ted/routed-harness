#!/usr/bin/env bash
# Phase 0.5b: does NVIDIA -> Gemini work if the switch happens at a NEW USER MESSAGE (a new "turn")?
# Run 1: Nemotron fixes the bug (several tool calls). Run 2: same session (--continue), new user message, Gemini.
set -uo pipefail
REPO=$(mktemp -d); cd "$REPO"; git init -q
printf 'def add(a, b):\n    return a - b\n' > calc.py
printf 'from calc import add\nassert add(2, 3) == 5, "add is broken"\nprint("OK")\n' > test_calc.py
S=(--print --mode json --session-dir "$REPO/.sessions")
echo "Fix the bug in calc.py so that 'python3 test_calc.py' prints OK. Run the test to confirm." \
  | pi "${S[@]}" --provider nvidia --model nvidia/nemotron-3.5-lightning-30b-a3b > /dev/null 2>&1
echo "Run the test once more and tell me the output in one line." \
  | pi "${S[@]}" --continue --provider google --model gemini-3.5-flash-lite > /dev/null 2>&1
SESSION=$(ls "$REPO"/.sessions/*.jsonl | head -1)
cp "$SESSION" /work/docs/probes/turnboundary-nvidia-to-google.session.jsonl
jq -c 'if .type=="message" and .message.role=="assistant" then {assistant: "\(.message.provider)/\(.message.model)", stop: .message.stopReason, err: (.message.errorMessage // "" | .[0:160])}
       elif .type=="message" and .message.role=="user" then {user: (.message.content | tostring | .[0:60])} else empty end' "$SESSION"
