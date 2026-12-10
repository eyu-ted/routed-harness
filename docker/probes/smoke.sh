#!/usr/bin/env bash
# Phase 0.4 smoke probe: one real Pi run on a tiny coding task, then print what each LLM call reported.
# Runs INSIDE the dev container:  docker run --rm --env-file .env -v "$PWD:/work" pi-route-dev \
#                                    bash docker/probes/smoke.sh <provider> <model> [thinking]
# Output: one line per assistant message (provider, model, usage), plus the raw session JSONL copied to
# /work/docs/probes/<label>.session.jsonl so the numbers can be checked later.
set -euo pipefail
PROVIDER="$1"; MODEL="$2"; THINKING="${3:-}"
LABEL="smoke-$(echo "$PROVIDER-$MODEL" | tr '/:' '__')"

# A tiny repo with one bug and one test, so the task needs real tool calls (read, edit, bash).
REPO=$(mktemp -d); cd "$REPO"; git init -q
cat > calc.py <<'EOF'
def add(a, b):
    return a - b
EOF
cat > test_calc.py <<'EOF'
from calc import add
assert add(2, 3) == 5, "add is broken"
print("OK")
EOF

ARGS=(--print --mode json --session-dir "$REPO/.sessions" --provider "$PROVIDER" --model "$MODEL")
[ -n "$THINKING" ] && ARGS+=(--thinking "$THINKING")

START=$(date +%s)
set +e
echo "Fix the bug in calc.py so that 'python3 test_calc.py' prints OK. Run the test to confirm." \
  | timeout 600 pi "${ARGS[@]}" > "$REPO/pi.out.jsonl" 2> "$REPO/pi.err"
RC=$?
set -e
echo "pi exit code: $RC   wall: $(( $(date +%s) - START ))s"
echo "--- test after the run:"; python3 test_calc.py 2>&1 | tail -1 || true
echo "--- stderr (last 5 lines):"; tail -5 "$REPO/pi.err" || true

SESSION=$(ls "$REPO"/.sessions/*.jsonl 2>/dev/null | head -1 || true)
if [ -z "$SESSION" ]; then echo "no session file"; exit 0; fi
mkdir -p /work/docs/probes && cp "$SESSION" "/work/docs/probes/$LABEL.session.jsonl"
echo "--- per-call usage (from the session JSONL):"
jq -c 'select(.type=="message" and .message.role=="assistant") | .message
       | {provider, model, thinkingLevel, stop: .stopReason, err: .errorMessage,
          input: .usage.input, cacheRead: .usage.cacheRead, cacheWrite: .usage.cacheWrite,
          output: .usage.output, tools: [.content[]? | select(.type=="toolCall") | .name]}' "$SESSION"
