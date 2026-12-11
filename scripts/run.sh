#!/usr/bin/env bash
# Run one configuration over a list of SWE-rebench task ids through Harbor.
#   scripts/run.sh <A|B|best> <ids-file> [job-name]
# ids-file: one task name per line (e.g. spulec__freezegun-582); '#' lines are skipped.
# Container build timeout x3 (90 min): a task image is ~1.3 GB and our link does ~0.6 MB/s; run
# scripts/prefetch.sh first so the build itself takes seconds.
# Output: $JOBS_DIR/<job-name>/ (default JOBS_DIR=practice/jobs). One task at a time.
set -euo pipefail
cd "$(dirname "$0")/.."

cfg=${1:?usage: scripts/run.sh <A|B|best> <ids-file> [job-name]}
ids=${2:?usage: scripts/run.sh <A|B|best> <ids-file> [job-name]}
job=${3:-$cfg-$(date -u +%Y%m%dT%H%M%SZ)}
jobs_dir=${JOBS_DIR:-practice/jobs}
[ -f "harbor/configs/$cfg.yaml" ] || { echo "no config harbor/configs/$cfg.yaml" >&2; exit 2; }

task_args=()
while IFS= read -r id || [ -n "$id" ]; do
  id=${id%%#*}; id=$(echo "$id" | tr -d '[:space:]')
  [ -n "$id" ] && task_args+=(-i "swe-rebench/${id#swe-rebench/}")
done < "$ids"
[ ${#task_args[@]} -gt 0 ] || { echo "no task ids in $ids" >&2; exit 2; }

# Keys go into this process only; the agent adapter passes them to `pi --print`.
set -a; . ./.env; set +a

py=.venv/bin/python; [ -x "$py" ] || py=.venv/Scripts/python
# PYTHONUTF8: Harbor reads task files with the platform default encoding (cp1252 on Windows) and
# crashed on a non-ASCII task file (UnicodeDecodeError, practice/B-practice-23.log).
PYTHONUTF8=1 PYTHONPATH=harbor PYTHONIOENCODING=utf-8 "$py" -c "from harbor.cli.main import app; app()" run \
  -c "harbor/configs/$cfg.yaml" \
  -d swe-rebench/swe-rebench-leaderboard "${task_args[@]}" \
  -n 1 -o "$jobs_dir" --job-name "$job" --yes \
  --environment-build-timeout-multiplier 3
rc=$?
# The agent once printed the keys with `env` (practice job A-practice). The adapter now unsets them in the
# agent's shell; this removes any key value that still reached a log file before anything is committed.
"$py" -I scripts/redact_keys.py "$jobs_dir/$job" || echo "WARNING: check $jobs_dir/$job for keys before committing" >&2
echo "job dir: $jobs_dir/$job"
exit $rc
