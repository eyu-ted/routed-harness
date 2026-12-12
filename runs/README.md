# runs/: Harbor output of the held-out runs

One folder per configuration and task (`<config>-<task>/`), each holding Harbor's job output: `result.json` (the
test result), `verifier/` (the task's own test output), `agent/pi/sessions/` (Pi's session file, with the token
usage the provider reported for every call), the proxy logs (`agent/*-proxy.jsonl`) and `outcomes.csv`. For Best,
`agent/pi-route/` holds the plugin's trace and its receipt (`*.receipt.json`).

| Prefix | What it is | In RESULTS.md |
|---|---|---|
| `A-` | Gemini 3.5 Flash Lite pinned | yes (official) |
| `B-` | Nemotron 3.5 Lightning pinned | yes (official) |
| `best-` | pi-route, policy 1.3.0 | yes (official) |
| `B2-` | B run again at Best's hours, decided before seeing its results | yes, labelled as extra, never instead of B |
| `_infra-B-` | first B run, all five tasks lost to NVIDIA 429s, a hang and a DNS failure | no: kept as evidence of the re-run |
| `_portclash-B-` | B-hermes whose verifier could not start (our proxy held the task's test port) | no: kept as evidence of the re-run |

Why each re-run happened, and when: [heldout/NOTES.md](../heldout/NOTES.md). Figures: `python scripts/analyze.py
runs/A-* runs/B-* runs/best-*` (output in [heldout/analysis.md](../heldout/analysis.md)).
