#!/usr/bin/env bash
# Phase 5 check, INSIDE the dev container:  bash docker/probes/phase5.sh
# Two live checks of policy 1.3.0 that unit tests cannot make:
#   LP-1  ctx.abort() from route() really stops a print-mode run that repeats one call with the same output.
#   HB-1  pi.sendMessage(..., {deliverAs: "steer"}) from route() reaches the model as a visible note (a user message:
#         a new turn), and the next call can go to the strong model. A test copy of the policy sends the note at the
#         FIRST call where XP-1 keeps the strong model out (after_calls: 1), using the Phase 3 repo (payments/ floor).
#         (First version of this check, as "DL-2", a note about delegate: docs/probes/phase5-first/. That is where we
#          saw Gemini accept the request right after the note.)
# Evidence: docs/probes/phase5/ (traces, Pi session files, stderr notices).
set -uo pipefail
OUT=/work/docs/probes/phase5; mkdir -p "$OUT"
if [ "${1:-}" = "lp1" ]; then rm -rf "$OUT/lp1" "$OUT"/lp1.*; else rm -rf "$OUT"/*; fi
export PI_ROUTE_TASK_ID="phase5-check"

echo "== install pi-route + the Nemotron effort override"
pi install /work/plugin 2>&1 | tail -1
mkdir -p ~/.pi/agent && cp /work/plugin/models.json ~/.pi/agent/models.json

summary() { # $1 = trace dir
  for f in "$1"/*.jsonl; do
    [ -f "$f" ] || continue
    echo "-- $(basename "$f"): $(head -1 "$f" | jq -c '{level, policy_version, plugin_version}')"
    jq -c 'select(.event=="route_decision" and (.switched or .from==null or (.rules_fired|length)>0 or (.held_by|length)>0 or .needs_delegate)) | {call: .call_index, rules: .rules_fired, held: .held_by, to: "\(.to.model|split("/")|last) (\(.to.effort))", delegate: .needs_delegate, same: .engine_input.identical_calls}' "$f"
    jq -c 'select(.event|test("loop_stop|handback_note|floor_block|delegate_start|delegate_end")) | del(.ts, .session_id, .task_id, .spec, .stderr_tail, .child_calls)' "$f"
  done
}
who() { # $1 = session dir
  for s in "$1"/*.jsonl; do
    [ -f "$s" ] || continue; echo "-- $(basename "$s")"
    jq -c 'select(.type=="message") | .message | if .role=="assistant" then {model: "\(.provider)/\(.model)", effort: .thinkingLevel, stop: .stopReason, tools: [.content[]? | select(.type=="toolCall") | .name]} else empty end' "$s"
    jq -c 'select(.type=="custom_message") | {note: .customType, text: (.content|tostring|.[0:140])}' "$s"
  done
}

echo "== LP-1: the same command, the same output, again and again"
# Test copy of the policy that starts on the cheap model, so this check spends no Gemini quota.
# (A first version asked for a tool that does not exist: both models ran `finish; echo "exit code: $?"` in bash
#  instead, ~20 times, which never fails. That is why LP-1 counts identical calls with identical output.)
sed 's/^start: { id: ST-1, tier: 3 }/start: { id: ST-1, tier: 1 }/' /work/plugin/policy.yaml > /tmp/policy-cheapstart.yaml
grep '^start:' /tmp/policy-cheapstart.yaml
W=$(mktemp -d); cd "$W"; git init -q
export PI_ROUTE_POLICY=/tmp/policy-cheapstart.yaml PI_ROUTE_TRACE_DIR="$OUT/lp1/traces"
t0=$(date +%s)
timeout 600 pi --print --mode json --provider pi-route --model auto --session-dir "$OUT/lp1/sessions" \
  "This is a test of a loop guard. Use the bash tool to run exactly this command: echo checking. Then run exactly the same command again, one tool call at a time, 10 times in total. Do not change the command and do not do anything else." \
  > "$OUT/lp1.stdout.jsonl" 2> "$OUT/lp1.stderr.txt"
echo "  pi exit $?  wall $(( $(date +%s) - t0 ))s"
grep '^\[pi-route\]' "$OUT/lp1.stderr.txt" | head -20
summary "$OUT/lp1/traces"; who "$OUT/lp1/sessions"
unset PI_ROUTE_POLICY

if [ "${1:-}" = "lp1" ]; then exit 0; fi
echo "== HB-1: the hand-back note (test policy: after_calls 1)"
sed 's/^handback: { id: HB-1, after_calls: 8 }/handback: { id: HB-1, after_calls: 1 }/' /work/plugin/policy.yaml > /tmp/policy-hb.yaml
grep '^handback' /tmp/policy-hb.yaml
export PI_ROUTE_POLICY=/tmp/policy-hb.yaml PI_ROUTE_TRACE_DIR="$OUT/hb1/traces"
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
S=(--print --mode json --provider pi-route --model auto --session-dir "$OUT/hb1/sessions")
t0=$(date +%s)
timeout 1500 pi "${S[@]}" "Fix the bug in add() in calc.py. Only look at and change calc.py; do not run anything." > "$OUT/hb1-turn1.stdout.jsonl" 2> "$OUT/hb1-turn1.stderr.txt"
echo "  turn 1: pi exit $?  wall $(( $(date +%s) - t0 ))s"
t0=$(date +%s)
timeout 1500 pi "${S[@]}" --continue "Now run 'python3 run_tests.py' and fix whatever fails until it prints 'all passed'. Do not change run_tests.py." > "$OUT/hb1-turn2.stdout.jsonl" 2> "$OUT/hb1-turn2.stderr.txt"
echo "  turn 2: pi exit $?  wall $(( $(date +%s) - t0 ))s"
echo "  tests after the run: $(python3 run_tests.py 2>/dev/null | tail -1)"
grep -h '^\[pi-route\]' "$OUT"/hb1-turn*.stderr.txt | head -30
summary "$OUT/hb1/traces"; who "$OUT/hb1/sessions"
