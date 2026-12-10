#!/usr/bin/env bash
# Phase 1 check, INSIDE the dev container:  bash docker/probes/phase1.sh
#  1. install pi-route with one command        2. Pi loads it: plugin_loaded is the trace's first line
#  3. /route says "no decisions yet"           4. /route off pins one model; the next call is served by it
#  5. /route on returns to pi-route/auto
# Evidence: docs/probes/phase1/ (trace + Pi session files).
set -uo pipefail
OUT=/work/docs/probes/phase1; rm -rf "$OUT"; mkdir -p "$OUT"
export PI_ROUTE_TRACE_DIR="$OUT/traces" PI_ROUTE_TASK_ID="phase1-check"

echo "== 1. install"; pi install /work/plugin 2>&1 | tail -2; pi list 2>&1 | tail -3

WORK=$(mktemp -d); cd "$WORK"
S=(--print --mode json --session-dir "$OUT/sessions" --provider pi-route --model auto)

echo "== 2+3. routing on: /route, then one prompt"
pi "${S[@]}" "/route" "Reply with the single word pong." > "$OUT/run1.stdout.jsonl" 2> "$OUT/run1.stderr.txt"
cat "$OUT/run1.stderr.txt"

echo "== 4. /route off, then one prompt (same session), then /route"
pi "${S[@]}" --continue "/route off" "Reply with the single word pong." "/route" > "$OUT/run2.stdout.jsonl" 2> "$OUT/run2.stderr.txt"
cat "$OUT/run2.stderr.txt"

echo "== 5. /route on, then one prompt (same session)"
pi "${S[@]}" --continue "/route on" "Reply with the single word pong." > "$OUT/run3.stdout.jsonl" 2> "$OUT/run3.stderr.txt"
cat "$OUT/run3.stderr.txt"

echo "== trace file(s)"; for f in "$OUT"/traces/*.jsonl; do echo "-- $f"; cat "$f"; done
echo "== session: model selections and who answered each call"
jq -c 'if .type=="message" and .message.role=="assistant" then {assistant: "\(.message.provider)/\(.message.model)", stop: .message.stopReason, err: (.message.errorMessage // "" | .[0:120])}
       elif .type=="model_change" then {model_change: "\(.provider)/\(.modelId)"} else empty end' "$OUT"/sessions/*.jsonl
