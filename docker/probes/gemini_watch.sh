#!/usr/bin/env bash
# Logs Gemini availability: one tiny generateContent call per model every INTERVAL seconds.
# Usage (host, Git Bash):  bash docker/probes/gemini_watch.sh <minutes> [interval_s]
# Appends "UTC time  model  HTTP-status  seconds" lines to docs/probes/gemini-availability.log.
# Reads GEMINI_API_KEY from .env; the key is sent only in a header and never written to the log.
set -u
cd "$(dirname "$0")/../.."
set -a; . ./.env; set +a
MINUTES="${1:-60}"; INTERVAL="${2:-120}"
LOG=docs/probes/gemini-availability.log; mkdir -p docs/probes
END=$(( $(date +%s) + MINUTES * 60 ))
while [ "$(date +%s)" -lt "$END" ]; do
  for m in gemini-3.8-flash gemini-4-hydrogen; do
    r=$(curl -s -o /dev/null -w "%{http_code} %{time_total}" -H "x-goog-api-key: $GEMINI_API_KEY" \
        -H "Content-Type: application/json" \
        "https://generativelanguage.googleapis.com/v1beta/models/$m:generateContent" \
        -d '{"contents":[{"parts":[{"text":"Reply with the word pong."}]}]}')
    echo "$(date -u +%FT%TZ)  $m  $r" >> "$LOG"
  done
  sleep "$INTERVAL"
done
