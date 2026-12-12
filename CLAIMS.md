# Claims

Only what the held-out runs show (five tasks, one run per configuration, 11-12 Dec 2026). Each claim has a
confidence and the file and lines that support it. "High" means the claim is a count we can point to; "medium"
means it is a reading of five tasks; nothing here is statistically significant.

Trace files (pi-route, one per Best task), referred to below by their short names:

| Short name | File |
|---|---|
| T-copier | `heldout/jobs/best-copier-org__copier-2646/copier-org__copier-2646__tpuEPDz/agent/pi-route/01a268c1-0d40-75f1-8a72-eb6654395102.jsonl` |
| T-hermes | `heldout/jobs/best-nesquena__hermes-webui-330/nesquena__hermes-webui-330_inter__roxcNjj/agent/pi-route/01a268e5-ffd9-72e0-a359-40e770527589.jsonl` |
| T-fusesoc | `heldout/jobs/best-olofk__fusesoc-776/olofk__fusesoc-776_interface__ZbNwEjD/agent/pi-route/01a268db-f092-772e-a390-58ea1588b511.jsonl` |
| T-pyinfra | `heldout/jobs/best-pyinfra-dev__pyinfra-1679/pyinfra-dev__pyinfra-1679_interf__CTuGpfK/agent/pi-route/01a268ca-aba8-7764-9d27-e34c54de2712.jsonl` |
| T-ytmusic | `heldout/jobs/best-sigma67__ytmusicapi-909/sigma67__ytmusicapi-909_interfac__T4MFUVM/agent/pi-route/01a268cd-d37d-72f4-8ba5-2154c6882784.jsonl` |

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| C1 | On these five tasks A passed 3, B passed 1, Best passed 1. | high | [heldout/analysis.md](heldout/analysis.md) lines 8-10 (from each trial's `result.json`); `outcomes.csv` in each `heldout/jobs/<config>-<task>/` |
| C2 | Best used 38% of A's reference spend for the five tasks ($0.4822 vs $1.2715); actual spend was $0 for all three. | high | [heldout/analysis.md](heldout/analysis.md) lines 8 and 10; prices: [plugin/prices.yaml](plugin/prices.yaml) |
| C3 | Routing did not buy quality on these tasks: Best passed fewer tasks than A and the same number as B, and lost two tasks A passed (pyinfra, fusesoc). | medium | [RESULTS.md](RESULTS.md) "Per task" and "Where Best did worse" |
| C4 | In every Best task the handover to Nemotron (DN-1) fired at call 9 on its 8-call limit, with no edit by Gemini, and Nemotron made every edit. | high | DN-1 record: line 18 of each of the five traces (`strong_edits: 0`); policy: [plugin/policy.yaml](plugin/policy.yaml) line 29; edit counts: [RESULTS.md](RESULTS.md) "Where Best did worse" |
| C5 | HB-1 stepped up to Gemini mid-task in 4 of 5 tasks, and the next call was served by Gemini (Gemini accepted the history after the note). | high | `handback_note` (at call 20) on line 41 of T-copier, T-fusesoc, T-pyinfra, T-ytmusic; the `usage_reported` record for call 21 in each shows `google/gemini-3.5-flash-lite` (Gemini then served calls 21-27 or 21-28) |
| C6 | pi-route was loaded inside Harbor in every Best trial. | high | line 1 (`plugin_loaded`, pi-route 0.4.0, policy 1.3.0) of each of the five traces |
| C7 | The plugin's receipt matched an independent count from Pi's sessions in calls, cost and switches on all five tasks, apart from 3 failed Gemini calls that reported usage on ytmusicapi ($0.0418). | high | receipts: T-copier line 113, T-hermes line 92, T-fusesoc line 147, T-pyinfra line 135, T-ytmusic line 443; check: [scripts/analyze.py](scripts/analyze.py) `receipt_check`; [KNOWN_GAPS.md](KNOWN_GAPS.md) #24 |
| C8 | LP-1 stopped one looping run (five identical `echo "Fix complete"` calls). | high | T-ytmusic line 441 |
| C9 | The NVIDIA proxy turned rate limiting into waiting: in the official B run Pi saw 0 failed calls in 458 while the proxy waited out 268 NVIDIA 429s. | high | `agent/nvidia-proxy.jsonl` in each `heldout/jobs/B-*/*/`; [heldout/NOTES.md](heldout/NOTES.md) "B rerun with the NVIDIA proxy" |
| C10 | B's three timeouts happened under heavy NVIDIA throttling (66-77 waits per task); Best met none. But throttling does not explain B's score: the labelled extra B run (B2) met less throttling, had one timeout, and passed 0/5. | high (the counts) | same proxy logs; [RESULTS.md](RESULTS.md) "What limits these numbers" item 2 |
| C11 | pi-route never rewrites a request: no source file registers `context` or `before_provider_request`, and the only message it sends is the HB-1 note. | high | [plugin/tests/integrity.test.ts](plugin/tests/integrity.test.ts) lines 13-17 and 36 |
| C12 | Nemotron never chose to delegate on a held-out task. | high | `delegations: 0` in each receipt (lines in C7) |
| C13 | On copier, routing added something over the cheap model: Best passed; B failed it in both of its runs, including B2 with no throttling on that task. | medium (one task) | [heldout/analysis.md](heldout/analysis.md) copier rows; [heldout/analysis-B2.md](heldout/analysis-B2.md); `heldout/jobs/B2-copier-org__copier-2646/*/agent/nvidia-proxy.jsonl` (0 `retry_429`) |
| C14 | One run per task is noisy: B passed fusesoc on 11 Dec and failed it on 12 Dec (B2). | high (the two outcomes) | `outcomes.csv` in `heldout/jobs/B-olofk__fusesoc-776/` and `heldout/jobs/B2-olofk__fusesoc-776/` |

## What we do not claim

- That Best is cheaper **per passed task**: it was not ($0.48 against A's $0.42).
- That Gemini 3.5 Flash Lite or Nemotron 3.5 Lightning is better in general: five tasks, one run each.
- That the savings estimate in the receipts (`estimated_if_pinned_A`) is a measurement: it prices Best's own tokens
  at Gemini's prices. The measured A run happens to be close ($1.27 against the receipts' $1.28).
- Anything about the 4-trial concurrency in our interim scenario S2: we ran one trial at a time.
