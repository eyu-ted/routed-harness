#!/usr/bin/env bash
# Phase 2 check, INSIDE the dev container:  bash docker/probes/phase2.sh
# Two short real sessions through pi-route (routing on), to show real decisions in the trace:
#   run A "two bugs": plan on Gemini (ST-1), first edit, hand over to Nemotron (DN-1, priced), tests, maybe UP-*
#   run B "payments": a bug under payments/ -> the floor FL-1 keeps the strong model; no handover
# Evidence: docs/probes/phase2/ (traces, Pi session files, stderr notices).
set -uo pipefail
OUT=/work/docs/probes/phase2; rm -rf "$OUT"; mkdir -p "$OUT"
export PI_ROUTE_TRACE_DIR="$OUT/traces"

echo "== install pi-route + the Nemotron effort override"
pi install /work/plugin 2>&1 | tail -1
mkdir -p ~/.pi/agent && cp /work/plugin/models.json ~/.pi/agent/models.json

S=(--print --mode json --provider pi-route --model auto)

run() { # $1 label, $2 prompt; runs in the current dir
  local t0=$(date +%s)
  PI_ROUTE_TASK_ID="phase2-$1" timeout 900 pi "${S[@]}" --session-dir "$OUT/sessions-$1" "$2" > "$OUT/$1.stdout.jsonl" 2> "$OUT/$1.stderr.txt"
  echo "  pi exit $?  wall $(( $(date +%s) - t0 ))s"
  grep '^\[pi-route\]' "$OUT/$1.stderr.txt"
}

echo "== run A: two bugs"
A=$(mktemp -d); cd "$A"; git init -q
cat > calc.py <<'EOF'
def add(a, b):
    return a - b


def mul(a, b):
    return a + b
EOF
cat > test_calc.py <<'EOF'
from calc import add, mul

def test_add():
    assert add(2, 3) == 5

def test_mul():
    assert mul(2, 3) == 6
EOF
cat > run_tests.py <<'EOF'
import sys, traceback, test_calc
failed = 0
for name in [n for n in dir(test_calc) if n.startswith("test_")]:
    try:
        getattr(test_calc, name)(); print(f"{name} PASSED")
    except Exception:
        failed += 1; print(f"{name} FAILED"); traceback.print_exc()
print(f"{failed} failed" if failed else "all passed"); sys.exit(1 if failed else 0)
EOF
run A "Fix the bug in add() in calc.py, then run 'python3 run_tests.py' and fix whatever else fails until all tests pass."
echo "  tests after run A: $(python3 run_tests.py 2>/dev/null | tail -1)"

echo "== run B: payments"
B=$(mktemp -d); cd "$B"; git init -q; mkdir -p payments
cat > payments/fee.py <<'EOF'
def fee(amount_cents):
    """2% fee, rounded down, at least 30 cents."""
    return min(30, amount_cents * 2 // 100)
EOF
cat > test_fee.py <<'EOF'
from payments.fee import fee
assert fee(10000) == 200, fee(10000)
assert fee(100) == 30, fee(100)
print("OK")
EOF
touch payments/__init__.py
run B "Fix the bug in payments/fee.py so that 'python3 test_fee.py' prints OK. Run the test to confirm."
echo "  test after run B: $(python3 test_fee.py 2>&1 | tail -1)"

for L in A B; do
  echo "== run $L: decisions (trace)"
  for f in "$OUT"/traces/*.jsonl; do
    grep -q "\"task_id\":\"phase2-$L\"" "$f" || continue
    head -1 "$f" | jq -c '{event, pi_version, plugin_version, policy_version, engine, cheap_effort_supported, policy_error}'
    jq -c 'select(.event=="route_decision") | {call: .call_index, phase, rules: .rules_fired, held: .held_by, to: "\(.to.model | split("/") | last) (\(.to.effort))", switched, est: (if .estimate then {stay: .estimate.stay_usd, switch: .estimate.switch_usd, payback: .estimate.payback_calls, warm: .estimate.warm} else null end), delegate: .needs_delegate}' "$f"
    echo "-- usage reported"
    jq -c 'select(.event=="usage_reported") | {call: .call_index, model: (.model | split("/") | last), effort, stop, in: .usage.input, cached: .usage.cache_read, out: .usage.output, ms: .latency_ms}' "$f"
    jq -c 'select(.event=="floor_block" or .event=="route_error")' "$f"
  done
  echo "== run $L: who answered each call (Pi session)"
  jq -c 'select(.type=="message" and .message.role=="assistant") | {model: "\(.message.provider)/\(.message.model)", effort: .message.thinkingLevel, stop: .message.stopReason, tools: [.message.content[]? | select(.type=="toolCall") | .name], err: (.message.errorMessage // "" | .[0:100])}' "$OUT"/sessions-$L/*.jsonl
done
