#!/usr/bin/env bash
# Phase 0.5 next-call test. Runs INSIDE the dev container:
#   bash docker/probes/nextcall.sh <mode> <A provider:model> <B provider:model>
# Same tiny bug-fix task as smoke.sh (needs several calls). The extension switches A -> B after call 1;
# we then read which physical model served each call from the extension log AND from Pi's session JSONL.
set -euo pipefail
MODE="$1"; A="$2"; B="$3"
OUT=/work/docs/probes; mkdir -p "$OUT"
# One file per mode AND direction, so later runs never overwrite earlier evidence.
DIR_LABEL="${A%%:*}-to-${B%%:*}"
LOG="$OUT/nextcall-$MODE.$DIR_LABEL.jsonl"; : > "$LOG"

REPO=$(mktemp -d); cd "$REPO"; git init -q
printf 'def add(a, b):\n    return a - b\n' > calc.py
printf 'from calc import add\nassert add(2, 3) == 5, "add is broken"\nprint("OK")\n' > test_calc.py

if [ "$MODE" = virtual ]; then PM=(--provider probe --model auto); else PM=(--provider "${A%%:*}" --model "${A#*:}"); fi

set +e
echo "Fix the bug in calc.py so that 'python3 test_calc.py' prints OK. Run the test to confirm." \
 | NEXTCALL_MODE="$MODE" NEXTCALL_A="$A" NEXTCALL_B="$B" NEXTCALL_LOG="$LOG" \
   timeout 600 pi --print --mode json --session-dir "$REPO/.sessions" -e /work/docker/probes/nextcall.ts "${PM[@]}" \
   > /dev/null 2> "$REPO/pi.err"
echo "pi exit: $?"; set -e
tail -3 "$REPO/pi.err" || true
echo "--- test: $(python3 test_calc.py 2>&1 | tail -1)"
echo "--- extension log ($LOG):"; cat "$LOG"
SESSION=$(ls "$REPO"/.sessions/*.jsonl | head -1)
cp "$SESSION" "$OUT/nextcall-$MODE.$DIR_LABEL.session.jsonl"
echo "--- session JSONL: model_change entries and the model of each assistant message, in order:"
jq -c 'if .type=="message" and .message.role=="assistant" then {assistant: "\(.message.provider)/\(.message.model)", stop: .message.stopReason}
       elif .type=="model_change" then {model_change: .} else empty end' "$SESSION"
