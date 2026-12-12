# traces/: decision records of the Best runs

For each held-out task:

- `best-<task>.jsonl`: pi-route's own trace, exactly as written in the run (also in
  `runs/best-<task>/*/agent/pi-route/`), plus the `outcome` record added after grading by
  [scripts/attach_outcomes.py](../scripts/attach_outcomes.py). One `route_decision` record per decision (engine
  input and output, rules fired, stay and switch estimate, what a switch loses), followed by the `usage_reported`
  record of that call (tokens the provider reported).
- `best-<task>.decisions.jsonl`: the same decisions, one record each, with the reported usage and the task outcome
  joined in by [scripts/join_traces.py](../scripts/join_traces.py). Derived; the plugin writes them as separate
  records (KNOWN_GAPS #26).
- `best-<task>.receipt.json`: the receipt printed at the end of the task.
