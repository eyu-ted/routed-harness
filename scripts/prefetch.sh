#!/usr/bin/env bash
# Download task definitions and pull their (large) base images ahead of the timed runs.
#   scripts/prefetch.sh <ids-file>
# Each SWE-rebench task has its own ~1-1.5 GB image; at our ~0.6 MB/s that is ~30 min per task.
# Pulling them before the runs keeps download time out of the agent's wall-clock figures and
# out of the Gemini daily-quota window. Safe to re-run: done pulls are skipped by Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
ids=${1:?usage: scripts/prefetch.sh <ids-file>}
py=.venv/bin/python; [ -x "$py" ] || py=.venv/Scripts/python
cache=${HARBOR_TASK_CACHE:-$HOME/.cache/harbor/tasks/packages/swe-rebench}
failed=0

while IFS= read -r id || [ -n "$id" ]; do
  id=${id%%#*}; id=$(echo "$id" | tr -d '[:space:]'); id=${id#swe-rebench/}
  [ -n "$id" ] || continue
  if [ ! -d "$cache/$id" ]; then
    PYTHONIOENCODING=utf-8 "$py" -c "from harbor.cli.main import app; app()" download "swe-rebench/$id" --cache >/dev/null
  fi
  dockerfile=$(find "$cache/$id" -path '*/environment/Dockerfile' | head -1)
  [ -n "$dockerfile" ] || { echo "$id: no Dockerfile found under $cache/$id" >&2; continue; }
  image=$(awk 'toupper($1)=="FROM"{print $2; exit}' "$dockerfile" | tr -d '\r')
  echo "$(date -u +%H:%M:%S) $id <- $image"
  ok=0
  for attempt in 1 2 3; do   # our link drops long pulls ("unexpected EOF"); finished layers are kept
    if docker pull -q "$image"; then ok=1; break; fi
    echo "$id: pull attempt $attempt failed, retrying" >&2; sleep 10
  done
  [ $ok = 1 ] || { echo "$id: FAILED to pull $image" >&2; failed=$((failed + 1)); }
done < "$ids"
echo "prefetch done (${failed} failed)"
[ "$failed" = 0 ]
