#!/usr/bin/env bash
# Phase 0.6 cache probe (also the tutors' "full first request" check: ~35K-token opening request).
# Runs INSIDE the dev container:  bash docker/probes/cache.sh <provider> <model>
#   call 1: ~35K-token prompt (a large file attached with @), default thinking level   -> cold cache
#   call 2: same session, a short follow-up, same thinking level, ~immediately          -> warm? cacheRead
#   call 3: same session, a short follow-up, thinking level changed to high             -> does effort keep the cache?
# The session JSONL is copied to /work/docs/probes/<label>.session.jsonl as evidence.
set -euo pipefail
PROVIDER="$1"; MODEL="$2"
LABEL="cache-$(echo "$PROVIDER-$MODEL" | tr '/:' '__')"
DIR=$(mktemp -d); cd "$DIR"

# Deterministic ~165 KB of real Python source (~36K tokens): the same bytes on every run.
cat /usr/lib/python3*/argparse.py /usr/lib/python3*/textwrap.py /usr/lib/python3*/difflib.py | head -c 165000 > big.py
wc -c big.py

COMMON=(--print --mode json --session-dir "$DIR/.sessions" --provider "$PROVIDER" --model "$MODEL" --no-tools)
run() { local t0=$(date +%s%3N); timeout 600 pi "$@" > /dev/null 2>> "$DIR/pi.err" || echo "pi exit $?"; echo "  took $(( $(date +%s%3N) - t0 )) ms"; }

echo "call 1 (long prompt, default thinking)";  run "${COMMON[@]}" @big.py "In one sentence: what does this file do?"
echo "call 2 (follow-up, same thinking)";      run "${COMMON[@]}" --continue "Name the class that parses arguments. One word."
echo "call 3 (follow-up, thinking=high)";      run "${COMMON[@]}" --continue --thinking high "Name the class that formats help. One word."
tail -3 "$DIR/pi.err" 2>/dev/null || true

SESSION=$(ls "$DIR"/.sessions/*.jsonl | head -1)
mkdir -p /work/docs/probes && cp "$SESSION" "/work/docs/probes/$LABEL.session.jsonl"
jq -c 'select(.type=="message" and .message.role=="assistant") | .message
       | {model, thinkingLevel, stop: .stopReason, err: .errorMessage,
          input: .usage.input, cacheRead: .usage.cacheRead, cacheWrite: .usage.cacheWrite, output: .usage.output}' "$SESSION"
