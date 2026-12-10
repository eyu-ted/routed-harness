#!/usr/bin/env bash
# Phase 2 probe: does Pi send reasoning_effort to Nemotron, and does an effort change keep NVIDIA's cache?
# Runs INSIDE the dev container:  bash docker/probes/effort.sh <off|on>
#   off: Pi's built-in catalog entry as shipped (compat.supportsReasoningEffort: false)
#   on : models.json modelOverrides sets compat.supportsReasoningEffort: true
# Calls (same session, ~38K-token prompt):  1 thinking=low  2 thinking=low  3 thinking=high  4 thinking=low
# Evidence: docs/probes/effort-<off|on>.session.jsonl and effort-<off|on>.payload.jsonl
set -euo pipefail
MODE="$1"; MODEL="nvidia/nemotron-3.5-lightning-30b-a3b"
DIR=$(mktemp -d); cd "$DIR"
export PI_CODING_AGENT_DIR="$DIR/agent"; mkdir -p "$PI_CODING_AGENT_DIR"
if [ "$MODE" = on ]; then
  cat > "$PI_CODING_AGENT_DIR/models.json" <<JSON
{ "providers": { "nvidia": { "modelOverrides": {
    "$MODEL": { "compat": { "supportsReasoningEffort": true } } } } } }
JSON
fi
export PAYLOAD_LOG="$DIR/payload.jsonl"
cat /usr/lib/python3*/argparse.py /usr/lib/python3*/textwrap.py /usr/lib/python3*/difflib.py | head -c 165000 > big.py
COMMON=(--print --mode json --session-dir "$DIR/.sessions" --provider nvidia --model "$MODEL" --no-tools -e /work/docker/probes/payloadlog.ts)
run() { local t0=$(date +%s%3N); timeout 600 pi "$@" > /dev/null 2>> "$DIR/pi.err" || echo "pi exit $?"; echo "  took $(( $(date +%s%3N) - t0 )) ms"; }
echo "call 1 low";  run "${COMMON[@]}" --thinking low @big.py "In one sentence: what does this file do?"
echo "call 2 low";  run "${COMMON[@]}" --continue --thinking low "Name the class that parses arguments. One word."
echo "call 3 high"; run "${COMMON[@]}" --continue --thinking high "Name the class that formats help. One word."
echo "call 4 low";  run "${COMMON[@]}" --continue --thinking low "Name the class that compares sequences. One word."
tail -3 "$DIR/pi.err" 2>/dev/null || true
SESSION=$(ls "$DIR"/.sessions/*.jsonl | head -1)
cp "$SESSION" "/work/docs/probes/effort-$MODE.session.jsonl"; cp "$PAYLOAD_LOG" "/work/docs/probes/effort-$MODE.payload.jsonl"
echo "--- sent:"; cat "$PAYLOAD_LOG"
echo "--- answered:"
jq -c 'select(.type=="message" and .message.role=="assistant") | .message
       | {thinkingLevel, stop: .stopReason, err: .errorMessage, input: .usage.input, cacheRead: .usage.cacheRead,
          output: .usage.output, thinkingChars: ([.content[]? | select(.type=="thinking") | .thinking | length] | add)}' "$SESSION"
