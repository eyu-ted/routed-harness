#!/usr/bin/env bash
# Phase 3 check, INSIDE the dev container:  bash docker/probes/phase3.sh
# One routed session, two user turns, built so the cheap model meets a floor after the handover:
#   turn 1: Gemini plans and fixes calc.py (ST-1), hands over (DN-1).
#   turn 2: Nemotron runs the tests, reads payments/fee.py (FL-1 wants tier 3, but XP-1: Gemini cannot take a turn
#           holding Nemotron's tool calls), its edit is blocked, it delegates (DL-1) to a fresh Gemini child.
# Then: the receipt (printed at the end of each run), `/route` and `/route receipt` in the same session.
# (A first one-turn version had Gemini read payments/ while planning: FL-1 kept the whole task on Gemini, 13 calls,
#  tests passed, no delegation. Correct, but it did not exercise level 2.)
# Evidence: docs/probes/phase3/ (traces incl. the child's, Pi session files, receipt, stderr notices).
set -uo pipefail
OUT=/work/docs/probes/phase3; rm -rf "$OUT"; mkdir -p "$OUT"
export PI_ROUTE_TRACE_DIR="$OUT/traces" PI_ROUTE_TASK_ID="phase3-check"

echo "== install pi-route + the Nemotron effort override"
pi install /work/plugin 2>&1 | tail -1
mkdir -p ~/.pi/agent && cp /work/plugin/models.json ~/.pi/agent/models.json

R=$(mktemp -d); cd "$R"; git init -q; mkdir -p payments; touch payments/__init__.py
cat > calc.py <<'EOF'
def add(a, b):
    return a - b
EOF
cat > payments/fee.py <<'EOF'
def fee(amount_cents):
    """2% fee, rounded down, but never less than 30 cents."""
    return min(30, amount_cents * 2 // 100)
EOF
cat > run_tests.py <<'EOF'
import sys, traceback
from calc import add
from payments.fee import fee
tests = {
    "test_add": lambda: add(2, 3) == 5,
    "test_fee_large": lambda: fee(10000) == 200,
    "test_fee_small": lambda: fee(100) == 30,
}
failed = 0
for name, check in tests.items():
    try:
        ok = check()
    except Exception:
        traceback.print_exc(); ok = False
    print(f"{name} {'PASSED' if ok else 'FAILED'}"); failed += 0 if ok else 1
print(f"{failed} failed" if failed else "all passed"); sys.exit(1 if failed else 0)
EOF

S=(--print --mode json --provider pi-route --model auto --session-dir "$OUT/sessions")
turn() { # $1 label, $2 prompt, $3 extra flag
  local t0=$(date +%s)
  timeout 1500 pi "${S[@]}" $3 "$2" > "$OUT/$1.stdout.jsonl" 2> "$OUT/$1.stderr.txt"
  echo "  pi exit $?  wall $(( $(date +%s) - t0 ))s"
  grep '^\[pi-route\]\|^  ' "$OUT/$1.stderr.txt" | grep -v '^  *at ' | head -60
}
echo "== turn 1"
turn turn1 "Fix the bug in add() in calc.py. Only look at and change calc.py; do not run anything." ""
echo "== turn 2"
turn turn2 "Now run 'python3 run_tests.py' and fix whatever fails until it prints 'all passed'. Do not change run_tests.py." --continue
echo "  tests after the run: $(python3 run_tests.py 2>/dev/null | tail -1)"
git -C "$R" diff --stat

echo "== /route and /route receipt (same session, no LLM call)"
pi "${S[@]}" --continue "/route" "/route receipt" > "$OUT/route.stdout.jsonl" 2> "$OUT/route.stderr.txt"
cat "$OUT/route.stderr.txt" | grep -v "loaded (pi"

echo "== trace summary (main = level 1, child = level 2)"
for f in "$OUT"/traces/*.jsonl; do
  echo "-- $(basename "$f"): $(head -1 "$f" | jq -c '{level, parent_id, selected_model, routing_on, policy_version, plugin_version}')"
  jq -c 'select(.event=="route_decision" and (.switched or .from==null or (.rules_fired|length)>0 or .needs_delegate)) | {call: .call_index, rules: .rules_fired, held: .held_by, to: "\(.to.model|split("/")|last) (\(.to.effort))", served_limited_by, delegate: .needs_delegate}' "$f"
  jq -c 'select(.event=="floor_block" or .event=="delegate_start" or .event=="delegate_end") | del(.ts, .session_id, .task_id, .spec.known_facts, .stderr_tail)' "$f"
  jq -c 'select(.event=="receipt") | {calls, switches, delegations, cost_usd_list, cache_hit_rate, est_A: .estimated_if_pinned_A.usd}' "$f" | tail -1
done
echo "== who answered each call (main session, then the child's)"
for s in "$OUT"/sessions/*.jsonl "$OUT"/traces/children/*.jsonl; do
  [ -f "$s" ] || continue; echo "-- $(basename "$s")"
  jq -c 'select(.type=="message" and .message.role=="assistant") | {model: "\(.message.provider)/\(.message.model)", effort: .message.thinkingLevel, stop: .message.stopReason, tools: [.message.content[]? | select(.type=="toolCall") | .name]}' "$s"
done
