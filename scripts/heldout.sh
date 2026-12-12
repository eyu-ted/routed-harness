#!/usr/bin/env bash
# Held-out runs, one task per Harbor job, each started as soon as its image is in Docker.
#   scripts/heldout.sh <A|B|best> [ids-file]          (default ids: heldout/ids.txt)
# Jobs: heldout/jobs/<cfg>-<task>/ . A task whose job already has a result.json is skipped, so the script can be
# re-run after a stop (e.g. the next day, after Gemini's daily quota resets).
# Stops (exit 3) when Gemini answered "per day" 429: the remaining tasks would fail on quota, not on their merits.
# Images are pulled by scripts/prefetch.sh (run it first, in the background); this script waits for them.
set -uo pipefail
cd "$(dirname "$0")/.."
cfg=${1:?usage: scripts/heldout.sh <A|B|best> [ids-file]}
ids=${2:-heldout/ids.txt}
py=.venv/bin/python; [ -x "$py" ] || py=.venv/Scripts/python
cache=${HARBOR_TASK_CACHE:-$HOME/.cache/harbor/tasks/packages/swe-rebench}
export JOBS_DIR=heldout/jobs
mkdir -p "$JOBS_DIR" heldout/logs

while IFS= read -r id || [ -n "$id" ]; do
  id=$(echo "${id%%#*}" | tr -d '[:space:]'); [ -n "$id" ] || continue
  job="$cfg${JOB_TAG:-}-${id%%_interface}"   # JOB_TAG: a labelled extra run, e.g. JOB_TAG=2 -> B2-<task>
  if [ -f "$JOBS_DIR/$job/result.json" ]; then echo "$(date -u +%H:%M:%S) $job: done before, skipped"; continue; fi
  rm -rf "${JOBS_DIR:?}/$job"   # a stopped, unfinished job is rerun from the start

  # Wait for the task definition and its base image (prefetch.sh pulls them; up to 3 h).
  for i in $(seq 1 360); do
    dockerfile=$(find "$cache/$id" -path '*/environment/Dockerfile' 2>/dev/null | head -1)
    if [ -n "$dockerfile" ]; then
      image=$(awk 'toupper($1)=="FROM"{print $2; exit}' "$dockerfile" | tr -d '\r')
      docker image inspect "$image" >/dev/null 2>&1 && break
    fi
    [ "$i" = 1 ] && echo "$(date -u +%H:%M:%S) $job: waiting for the image"
    sleep 30
  done

  tmp=$(mktemp); echo "$id" > "$tmp"
  echo "$(date -u +%H:%M:%S) $job: start"
  bash scripts/run.sh "$cfg" "$tmp" "$job" > "heldout/logs/$job.log" 2>&1
  echo "$(date -u +%H:%M:%S) $job: harbor exit $? ($(grep -o '"reward": *[0-9.]*' "$JOBS_DIR/$job"/*/result.json 2>/dev/null | head -1))"
  rm -f "$tmp"

  if grep -rqs '"per_day":true' "$JOBS_DIR/$job"; then
    # This task failed on quota, not on its merits: keep it as evidence, but out of the results, and rerun it later.
    mv "$JOBS_DIR/$job" "$JOBS_DIR/_quota-$job-$(date -u +%H%M%S)"
    echo "$(date -u +%H:%M:%S) STOP: Gemini's daily quota ran out during $job (moved to _quota-*). Re-run this script after 08:00 UTC."
    exit 3
  fi
done < "$ids"
echo "$(date -u +%H:%M:%S) all tasks of $cfg done"
