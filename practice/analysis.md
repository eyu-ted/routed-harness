# Practice runs (11 Dec 2026) - NOT held-out results

Three SWE-rebench leaderboard tasks (`practice/ids-3.txt`), one trial each, made by `scripts/analyze.py`.
These only test the pipeline; they stay out of RESULTS.md. Things to know when reading them:

- **B** ran before the Gemini proxy and the key unset were added (B uses NVIDIA only, so the proxy does not
  apply; the key unset would not change its calls).
- **Best** ran before both too; no 429 reached its Gemini calls. Best was not run on sphinx (out of time
  before the 08:00 UTC Gemini reset).
- **A** freezegun and mutmut ran with the first proxy; A sphinx with the fixed proxy (job A-practice-sphinx).
  The failed first attempts are kept as evidence in `practice/jobs/_failed-*`.
- B's sphinx pass includes 497 calls to a `finish` tool that does not exist (see docs/platform-notes.md).

Paid cost is $0 for every configuration (both models on free tiers). The $ columns are a
**list-price equivalent** from `plugin/prices.yaml`, per passed task.

| Config | Passed | List $/passed task (total) | uncached in | cached in | output | Cache hit rate | Median latency/call | Wall-clock/task (median) | Switches (model / effort) | Delegations | Calls (errors) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 1/3 | $0.5853 | $0.2200 | $0.2177 | $0.1476 | 90.8% | 1.9 s | 346 s | 0 / 0 | 0 | 181 (5) |
| B | 2/3 | $0.2678 | $0.0214 | $0.2414 | $0.0050 | 98.3% | 2.4 s | 393 s | 0 / 0 | 0 | 733 (6) |
| Best | 1/2 | $0.0381 | $0.0222 | $0.0112 | $0.0048 | 86.8% | 2.4 s | 471 s | 2 / 15 | 0 | 92 (2) |

Per task:

| Config | Task | Passed | Calls (L1+L2, errors) | List $ | Cache hit | Switches | Delegations | Notes |
|---|---|---|---|---|---|---|---|---|
| A | boxed__mutmut-363 | no | 49+0 (3) | $0.1040 | 86% | 0 / 0 | 0 |  |
| B | boxed__mutmut-363 | no | 85+0 (0) | $0.0221 | 92% | 0 / 0 | 0 |  |
| Best | boxed__mutmut-363 | no | 60+0 (0) | $0.0242 | 89% | 1 / 10 | 0 |  |
| A | spulec__freezegun-582 | yes | 31+0 (1) | $0.0629 | 82% | 0 / 0 | 0 |  |
| B | spulec__freezegun-582 | yes | 33+0 (0) | $0.0056 | 86% | 0 / 0 | 0 |  |
| Best | spulec__freezegun-582 | yes | 32+0 (2) | $0.0140 | 78% | 1 / 5 | 0 |  |
| A | tox-dev__sphinx-autodoc-typehints-607 | no | 101+0 (1) | $0.4183 | 92% | 0 / 0 | 0 |  |
| B | tox-dev__sphinx-autodoc-typehints-607 | yes | 615+0 (6) | $0.5079 | 99% | 0 / 0 | 0 | Harbor: AgentTimeoutError |
