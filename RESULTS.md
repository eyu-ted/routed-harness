# Results: held-out runs

Five SWE-rebench tasks ([HELDOUT.md](HELDOUT.md)), each run once per configuration (B twice, see B2 below) on Harbor
0.28.0 with Pi 1.8.0, one trial at a time. Policy frozen at 1.3.0 before the ids arrived.

- **A**: Gemini 3.5 Flash Lite pinned (Google).
- **B**: Nemotron 3.5 Lightning pinned (NVIDIA).
- **Best**: `pi-route/auto`, policy 1.3.0, engine `rules`.

Every figure below comes from Pi's own session files and Harbor's `result.json`, counted by
[scripts/analyze.py](scripts/analyze.py) (full output: [heldout/analysis.md](heldout/analysis.md),
[heldout/analysis.json](heldout/analysis.json)), not from the plugin. Run log, re-runs and their reasons:
[heldout/NOTES.md](heldout/NOTES.md).

**Actual spend is $0** for every configuration (free tiers). **Reference spend** is the same tokens at the published
list prices in [plugin/prices.yaml](plugin/prices.yaml) (checked 10 Dec 2026): Gemini $0.30 in / $0.03 cached /
$2.50 out, Nemotron $0.05 / $0.01 / $0.16 per 1M tokens. It estimates what the runs would have cost; it is not
money saved.

## Headline

| Config | Passed | Actual $ | Reference $ (5 tasks) | Reference $ per passed task | of which uncached input | cached input | output | Cache hit rate | Median latency per LLM call | Median wall-clock per task | Model / effort switches | Delegations | LLM calls (failed) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | **3/5** | $0 | $1.2715 | $0.4238 | $0.2233 | $0.1047 | $0.0958 | 82.4% | 4.4 s | 820 s | 0 / 0 | 0 | 224 (29) |
| B | **1/5** | $0 | $0.2700 | $0.2700 | $0.0347 | $0.2109 | $0.0244 | 96.8% | 6.2 s | 3,000 s | 0 / 0 | 0 | 458 (0) |
| Best | **1/5** | $0 | $0.4822 | $0.4822 | $0.1964 | $0.2198 | $0.0659 | 93.6% | 2.1 s | 574 s | 13 / 27 | 0 | 457 (9) |

"Per passed task" divides each configuration's total by its passed tasks. Wall-clock is Harbor's
`agent_execution` time from each `result.json` (the agent's working time, not image builds or the verifier):

| Task | A | B | Best |
|---|---|---|---|
| copier-2646 | 4,431 s (includes about 63 min waiting on one request) | 3,318 s (timeout) | 574 s |
| hermes-webui-330 | 675 s | 745 s | 212 s |
| fusesoc-776 | 820 s | 362 s | 600 s |
| pyinfra-1679 | 181 s | 3,000 s (timeout) | 177 s |
| ytmusicapi-909 | 2,266 s | 3,722 s (timeout) | 891 s |

**Extra B run at Best's hours (B2, labelled, not the official B result).** Best met no NVIDIA throttling and B a
lot, so we ran B once more on all five tasks right after Best (12 Dec 06:21-08:18 UTC; decided before seeing any B2
result, [heldout/NOTES.md](heldout/NOTES.md)). Full table: [heldout/analysis-B2.md](heldout/analysis-B2.md).

| Config | Passed | Actual $ | Reference $ (5 tasks) | Cache hit rate | Median latency per call | Median wall-clock per task | LLM calls (failed) | NVIDIA 429s waited out |
|---|---|---|---|---|---|---|---|---|
| B (official, 11 Dec evening) | 1/5 | $0 | $0.2700 | 96.8% | 6.2 s | 3,000 s | 458 (0) | 268 |
| B2 (12 Dec morning) | **0/5** | $0 | $0.4486 | 96.7% | 1.9 s | 1,081 s | 911 (0) | 190 (0 on copier) |

B2 met less throttling and only one timeout (pyinfra, a loop), and still passed nothing. So B's low score was not
mainly the throttling: Nemotron alone did not solve these tasks. B passed fusesoc in one run and failed it in the
other, which shows how much a single run per task can move.

## Per task

| Task | A | B | B2 (extra) | Best | Best: calls (Gemini / Nemotron) | Best reference $ | What decided Best |
|---|---|---|---|---|---|---|---|
| copier-2646 | pass | fail (timeout) | fail | **pass** | 16 / 39 | $0.0811 | Nemotron made the 3 edits; Gemini back for calls 21-28 after the HB-1 note |
| hermes-webui-330 | fail | fail | fail | fail | 8 / 37 | $0.0480 | no edit or write call at all; tests ran: 4 passed, 4 failed (A the same) |
| fusesoc-776 | **pass** | **pass** | fail | fail | 16 / 56 | $0.0493 | Nemotron added `_parse_errors`; the test needs `parse_errors` (14 passed, 1 failed) |
| pyinfra-1679 | **pass** | fail (timeout) | fail (timeout, loop) | fail | 15 / 51 | $0.0469 | 11 passed, 2 failed |
| ytmusicapi-909 | fail | fail (timeout) | fail | fail | 34 / 185 | $0.2569 | tests could not import `PlaylistSortOrder` (A the same); LP-1 stopped a loop of `echo "Fix complete"` |

Gemini calls in Best: 89 of 457 (19%), including 9 failed 503s; that is 89 of the new project's 500 daily requests.

## Where Best did worse

- **Than A, on two tasks (pyinfra, fusesoc), and overall: 1 pass against 3.** A passed both tasks with Gemini
  alone. Best never let Gemini change code: in all five tasks the handover rule DN-1 fired on its 8-call limit
  (`max_plan_calls`), before Gemini had made a single edit, and **Nemotron made every edit** (3, 7, 3 and 9 `edit`/`write`
  calls in copier, pyinfra, fusesoc and ytmusicapi; none in hermes). The hand-back rule HB-1 fired in 4 of 5 tasks
  and brought Gemini back for about 8 calls, which Gemini spent running tests; it made no edits there either, and the rules then stepped down again. So
  "plan strong, build cheap" became "explore strong for 8 calls, build cheap", and on these tasks the build is what
  decided the result.
- **Than B, on fusesoc:** B passed it in 26 calls; Best's Nemotron used a private attribute name where the task's
  interface asked for a public one.
- **Per passed task Best was the most expensive** ($0.48 against A's $0.42), because it passed only one task. In
  total it used 38% of A's reference spend ($0.48 against $1.27).

## Where Best did better

- **copier:** Best passed it in 55 calls and 11 minutes. B failed it twice: last night it ran out of its 50 minutes
  under throttling, and this morning (B2, no throttling at all on this task) it finished in 135 calls with 1 of 7
  tests failing. So routing did add something here; the main difference from B is 16 Gemini calls (8 planning,
  8 after HB-1), plus effort changes on Nemotron. One task, so this is a hint, not a result.
- **Speed:** median latency per call 2.1 s (A 4.4 s, B 6.2 s) and the shortest median wall-clock (574 s). Best met
  almost no rate-limit waits this morning (4 Gemini 429 waits and no NVIDIA ones; A waited out 56 Gemini 429s, B 268
  NVIDIA 429s), so part of this is the hour, not the routing. B2, at nearly the same hours, had 1.9 s per call.
- **Cost against A:** 62% less reference spend for the five tasks. The plugin's own receipts estimate $1.28 for
  the same tokens pinned to Gemini (an estimate, not a measurement); the measured A run cost $1.27.

## What limits these numbers

1. **Five tasks, one run each** (B twice). One task moves a pass rate by 20 points, and B's two runs disagreed on
   fusesoc. No difference here is statistically significant.
2. **Different hours, different provider load.** A ran on 11 Dec 11:51-14:26 UTC (17 Gemini 503s on hermes), B on
   11 Dec 17:45-21:10 (the proxy waited out 268 NVIDIA 429s; three tasks timed out), Best on 12 Dec 05:36-06:21
   (0 NVIDIA 429s). Last night's B timeouts were partly NVIDIA's free endpoint that evening, but the labelled extra
   B run at Best's hours (above) passed 0/5 with lighter throttling, so throttling does not explain B's score.
3. **The harness changed during the runs** (the policy did not): proxy time limits from A's fourth task, an NVIDIA
   proxy from the B rerun, proxy ports moved before B-hermes' rerun and Best. Details and which task ran with what:
   [KNOWN_GAPS.md](KNOWN_GAPS.md) #17 and #23.
4. **Two re-runs, both for harness faults,** each kept as evidence: the first B run (all five tasks lost to NVIDIA
   429s, a hang and a DNS failure: `runs/_infra-B-*`) and B-hermes (our proxy held the task's test port:
   `runs/_portclash-B-*`). A-hermes failed on Gemini 503s and was **not** re-run.
5. **A-copier's wall-clock** includes about 63 minutes of waiting for one Gemini request that never answered.
6. **Best used a new Gemini key** (a new Google project, same model and tier); A and B used the old one.
7. **LP-1 is Best-only.** It fired once (ytmusicapi), after the task was already lost. It would not have stopped
   the alternating loop in B2-pyinfra (`finish {}` / `echo`, longest identical run 3; KNOWN_GAPS #12b).

## Plugin checks

- `plugin_loaded` is the first record of all five Best traces (pi-route 0.4.0, policy 1.3.0, prices 0.4.0).
- The plugin's receipts match the session counts exactly in calls, cost and switches on all five tasks, except
  that the receipt leaves out three failed Gemini calls on ytmusicapi that still reported usage ($0.0418; RESULTS
  uses the sessions' figure; KNOWN_GAPS #24).
- No delegations: Nemotron never called `delegate`, and no edit touched a protected path.
- Pass/fail is attached to every Best trace (`event: outcome`, [scripts/attach_outcomes.py](scripts/attach_outcomes.py)).
