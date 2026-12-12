# Failures

Every failure we saw this week in pi-route (the plugin) and in the harness around it, matched to the interim
scenarios where it fits, then the interim predictions scored against what happened. Evidence paths are in this
repo.

## The interim scenarios: did they happen?

The conditions are copied from [PREDICTIONS.md](PREDICTIONS.md) (frozen at the interim).

| Scenario | Happened | Evidence |
|---|---|---|
| S1 | no | No run loaded a broken policy: every `plugin_loaded` record in `practice/`, `heldout/` and `docs/probes/` has `policy_error: null` and the policy version it should. The loader refuses unknown and missing keys ([policy-loader.ts](plugin/src/policy-loader.ts), 6 tests in [policy-loader.test.ts](plugin/tests/policy-loader.test.ts)), and no floor call went below its tier in any trace. |
| S2 | no | 536 NVIDIA 429s across 58 NVIDIA sessions (all runs, including the extra B run), **0** while more than one Pi process was using the key ([scripts/s2_check.py](scripts/s2_check.py)). Every Harbor job ran one trial at a time, and delegate children run on Gemini. |
| S3 | no | No 401 or 403 in any session. The Gemini key was replaced on 12 Dec at 05:35 UTC, **before** the Best run started, and the old key still worked (`heldout/NOTES.md`). |

Brier score ([scripts/brier.py](scripts/brier.py)): **0.112** (S1 0.0225, S2 0.3025, S3 0.0100) over 3 scenarios (0 is perfect; always
answering 0.5 scores 0.25).

### Why the predictions missed

- **S2 (0.55, did not happen): right failure, wrong cause.** We predicted 429s from four parallel trials sharing
  one key. The prediction itself named the way out ("we may also drop to `-n 1`... then this cannot happen"), and
  we took it, because Gemini's free tier (15 requests a minute, 500 a day) could not carry four trials. The 429s
  came anyway, from a single process: NVIDIA's free endpoint was congested on 11 Dec (a host test at 17:36 UTC got a
  429 on 2 of 3 single requests). In the first B run they ended three sessions; after we put a proxy in front of
  NVIDIA they cost time instead (three B tasks ran out of their 50 minutes). We modelled our own concurrency and
  not the provider's load, so the scenario's condition was too narrow for the failure it was meant to catch.
- **S1 (0.15, did not happen):** the strict loader was built in Phase 2, as the prediction assumed it would be. The
  policy went through four versions (1.0.0 to 1.3.0) and each loaded cleanly. 0.15 was reasonable while the
  loader was only a plan.
- **S3 (0.10, did not happen):** we changed a key once, between runs. It would only have counted during a run.

## Plugin failures (pi-route)

| # | Where seen | What went wrong | Fixed? | Evidence |
|---|---|---|---|---|
| P1 | Phase 2 live run | The pricer called Gemini's cache warm on prompts below Gemini's 4,096-token caching minimum | yes, tested | `docs/probes/phase2/`, `plugin/tests/pricer.test.ts` |
| P2 | Phase 3 | `/route` and the receipt forgot earlier work after `pi --continue` (state in memory) | yes: read from the trace file | `docs/probes/phase3/` |
| P3 | Phase 3 | `run_tests.py` was not recognised as a test command, so the no-progress rule fired wrongly | yes | `plugin/tests/signals.test.ts` |
| P4 | Phase 3 | FB-1 gave up on Gemini after one 503, although Pi's own retry recovered every single 503 (4 of 21 requests failed) | yes: 2 failures in a row | `docs/probes/phase3/`, policy 1.1.0 |
| P5 | Practice Best | Effort flapped between tiers 1 and 2 (13 changes in two traces) | partly: NS-3 halves it on replay, not on a real rerun (15 in 88 calls); free on NVIDIA | [DESIGN.md](DESIGN.md) "Engine choice" |
| P6 | Practice Best | Nemotron never chose `delegate`, even when the rules flagged the strong model as needed | worked around with HB-1 | KNOWN_GAPS #6 |
| P7 | Practice rerun (policy 1.2.0) | HB-1's note was wasted: the call after it stepped **down** | yes, policy 1.3.0 | `practice/jobs/best-practice-p5-mutmut/` |
| P8 | Phase 5 live check | LP-1's first version (repeated *failing* calls only) missed a loop of `finish; echo exit code`, which never fails | yes: identical calls with identical output | `docs/probes/phase5-first/`, `docs/probes/phase5/lp1/` |

### Seen in the held-out Best run (policy 1.3.0, frozen: none of these were fixed)

| # | Task(s) | What went wrong | Effect | Evidence |
|---|---|---|---|---|
| P9 | all 5 | DN-1 handed over on its 8-call limit (`max_plan_calls`) before Gemini had made any edit. The limit was meant as a fallback; on these tasks it was the only trigger | Gemini never changed code; Nemotron made every edit. Best lost pyinfra and fusesoc, which A passed | `route_decision` records with `DN-1` at call 9 and `strong_edits: 0` in each `heldout/jobs/best-*/*/agent/pi-route/*.jsonl` |
| P10 | copier, pyinfra, fusesoc, ytmusicapi | HB-1 brought Gemini back for about 8 calls; Gemini spent them running tests, made no edit, and the rules then stepped down again (DN-2 / quiet signals) | the step-up happened but changed nothing | `handback_note` at call 20 in the same traces |
| P11 | all 5 | `delegate` was never called (same as P6) | level 2 unused on held-out tasks | `delegations: 0` in every receipt |
| P12 | all 5 | Effort flapped: 27 effort-only changes in 457 calls (11 in fusesoc) | no extra cost on NVIDIA (cache kept), noise in the trace | [RESULTS.md](RESULTS.md) |
| P13 | ytmusicapi | The receipt left out 3 failed Gemini calls that still reported usage ($0.0418) | receipt $0.2152 vs sessions $0.2569 | KNOWN_GAPS #24 |
| P14 | (seen in plain Pi, extra B run on pyinfra) | A loop of two **alternating** calls (`finish {}` 276 times, `echo "Fix complete"` 243 times; longest identical run 3) would get past LP-1, which needs 5 identical calls in a row | 519 of 583 calls wasted in B2-pyinfra; Best would not have been protected | `heldout/jobs/B2-pyinfra-dev__pyinfra-1679/`, KNOWN_GAPS #12b |

LP-1 fired once (ytmusicapi, five identical `echo "Fix complete"` calls) and stopped the run as designed; the task
was already lost by then (the tests could not import a name the task asked for, as in A).

## Harness failures (not the plugin)

| # | Where seen | What went wrong | What we did | Evidence |
|---|---|---|---|---|
| H1 | Practice A | Pi ended sessions on Gemini's per-minute 429 ("quota exceeded") | Gemini proxy waits and resends | `docs/platform-notes.md` |
| H2 | Practice A | The agent ran `env` and printed both API keys into logs (and Google's context) | keys unset in the agent's shell, logs redacted, every job scanned, keys being rotated | KNOWN_GAPS #19 |
| H3 | Held-out A-copier | One Gemini request never answered; the run sat idle about 63 minutes (the task still passed) | 120 s / 180 s time limits in the proxy | `heldout/NOTES.md` |
| H4 | First held-out B run | NVIDIA 429s, a 2 h 45 min hang and a DNS failure ended all 5 tasks | proxy in front of NVIDIA, B rerun | `heldout/jobs/_infra-B-*` |
| H5 | Held-out B-hermes | Our NVIDIA proxy held port 8788, the task's test port, so the verifier could not run the tests | proxies moved to 47187/47188, B-hermes rerun | `heldout/jobs/_portclash-B-*` |
| H6 | B practice sphinx | Plain Pi called a `finish` tool that does not exist 497 times | LP-1 (Best only; A and B can still loop) | KNOWN_GAPS #11 |
