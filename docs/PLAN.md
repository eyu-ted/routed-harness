# pi-route: work plan (working notes, not a graded file)

The architecture is in [ARCHITECTURE.md](ARCHITECTURE.md).

**Deadlines**
- Interim: **today, Wed 9 Dec 2026, 20:00 UTC** (23:00 in Ethiopia).
- Final: **Sat 12 Dec 2026, 20:00 UTC**.
- The held-out task ids arrive **by Friday**, so the held-out runs and every results file can only start
  then. Everything before that can be done today and tomorrow.

**How we work in every phase**
1. I build, test, and explain what I did in simple words.
2. You check it and say yes.
3. You commit and push yourself (no Co-Authored-By line).
4. Nothing is submitted or saved anywhere without your yes.

---

## Phase I: finish the interim (today, before 20:00 UTC) ← do first

| Step | Who | What |
|---|---|---|
| I.1 | You | Wait for S3's admission; paste me the results for all 3 scenarios |
| I.2 | Me | Fill in the results and checklist line in `interim/ADMISSION.md` |
| I.3 | You | `git add interim/ADMISSION.md interim/SOURCES.md PREDICTIONS.md` → commit → push |
| I.4 | You | `git rev-parse HEAD` → the commit id |
| I.5 | You | Click **Submit the project** on Sim Hours; hand in the repo link + commit id |

Why it matters for the final: `PREDICTIONS.md` is "read as committed at the interim". If it isn't pushed
today, the final's Failure prediction row (10%) has nothing to score.

**Done when:** the project is submitted and the commit id is handed in.

## Phase 0: platform probe (today)

**Status: done 10 Dec 2026.** Results in `docs/platform-notes.md`. Pool changed to Gemini 3.5 Flash Lite (strong) +
Nemotron 3.5 Lightning (cheap). New constraint for Phase 2: Nemotron → Gemini fails inside one user turn after tool
calls (HTTP 400, thought_signature), so step-ups to the strong model need a design decision (ARCHITECTURE.md §5).

Goal: replace every **[verify in Phase 0]** in ARCHITECTURE.md with a tested fact.

| Step | What | Output |
|---|---|---|
| 0.1 | You start Docker Desktop and put your keys in `.env` (I never see them) | `docker info` works |
| 0.2 | Pin the Pi version: read `@earendil-works/pi-coding-agent` on npm, its extension docs and the sub-agent example | Pi version in `docs/platform-notes.md` |
| 0.3 | Install Harbor (pinned version), find its Pi agent adapter, list SWE-rebench tasks | Harbor version, adapter name |
| 0.4 | Build a dev container with Pi inside; run one tiny prompt on each model | proof that both providers work from Pi |
| 0.5 | **Next-call test:** switch model after call 1, check which model served call 2 | method + result for DESIGN.md |
| 0.6 | **Usage test:** send the same long prompt twice to each provider; read the cached/uncached fields | cache behaviour per provider (+ whether changing effort keeps the cache) |
| 0.7 | Note the free-tier limits (requests/minute and per day) from the provider consoles | a run budget: can we afford 3 configs × N tasks? |
| 0.8 | Collect list prices + sources for `prices.yaml`; check the 3× price rule | `prices.yaml` draft |

**Done when:** `docs/platform-notes.md` answers 0.2–0.8 with evidence.
**You push:** `docker/`, `docs/`.
**Decision point:** if 0.7 shows the free tier can't cover the runs, you decide on a paid key or fewer
tasks per config. (The held-out ids are fixed, so in practice it means paying.)

## Phase 1: plugin skeleton (today)

**Status: done 10 Dec 2026.** `pi install ./plugin` works; `plugin_loaded` trace line; `/route`, `/route off [strong|cheap]`,
`/route on`; 10 unit tests (`node --test`, no extra packages). End-to-end evidence: `docs/probes/phase1/` (after `/route off`
the next call was served by `google/gemini-3.5-flash-lite`).

| Step | What |
|---|---|
| 1.1 | `plugin/` TypeScript package, install command (`pi install …` or the equivalent for the pinned version) |
| 1.2 | On load: write the `plugin_loaded` trace line |
| 1.3 | `/route` (shows "no decisions yet"), `/route off` / `/route on` (pins one model) |
| 1.4 | Recorder: JSONL writer + one-line notice |
| 1.5 | Unit-test runner set up (runs in the dev container) |

**Done when:** Pi in the dev container loads the plugin, and `/route off` really pins the model.
**You push:** `plugin/`, README install section.

## Phase 2: policy, engines, pricer, signals (today → tomorrow)

| Step | What |
|---|---|
| 2.1 | `policy.yaml` v1.0.0 + loader + rule ids (FL, UP, DN, NS) |
| 2.2 | `signals.ts`: failed command, failing tests, repeat edit, no progress, sensitive path, clean streak, compaction |
| 2.3 | `engines/rules.ts` (no LLM) and `engines/judge.ts` (Nemotron 3.5 Lightning, strict JSON, fails safe) |
| 2.4 | `policy.ts`: rules → no-switch → **floors last** |
| 2.5 | `pricer.ts` + `prices.yaml`; trace `estimate` before, `usage_reported` after |
| 2.6 | `switcher.ts`: level 1 switch through `pi.setModel` + effort |
| 2.7 | Tests: a floor holds against an engine that says tier 1; swapping engines needs no policy change; pricer matches the brief's 60k-token worked example; no-switch rules fire |

**Done when:** all tests pass and a short dev-container session shows real switch decisions in the trace.
**You push:** plugin code + tests. You read `policy.yaml` and ask me about any rule you can't explain.

**Status: done 10 Dec 2026.** Step-up path chosen with the user: **plan strong, build cheap** (ST-1 start on Gemini,
DN-1 hand over to Nemotron after the first edit). 47 unit tests pass (`plugin/tests/`). `docker/probes/phase2.sh`:
run A planned on Gemini (6 calls), handed over at call 7 (priced), Nemotron finished, tests pass; run B hit a Gemini
503, FB-1 moved the retry to Nemotron, and FL-1 blocked Nemotron's edit of `payments/fee.py`, so the task stopped
unfixed until Phase 3's delegate exists. Evidence: `docs/probes/phase2/`. Found on the way: Pi does not send
effort to Nemotron without `plugin/models.json` (platform-notes T19/T20), and the pricer must treat prompts below
Gemini's 4,096-token cache minimum as cold.

## Phase 3: delegate + receipt (tomorrow)

| Step | What |
|---|---|
| 3.1 | `delegate.ts` from Pi's sub-agent example: spec format, child Pi with the spec only, level-2 trace records with `parent_id` |
| 3.2 | Compaction record → cache marked cold |
| 3.3 | Receipt at task end: model mix, list-price cost, cache hit rate, **estimated** cost if pinned to A |
| 3.4 | `/route` explains the last decisions in plain words |
| 3.5 | Check: no code anywhere rewrites requests through `before_provider_request` |

**Done when:** one dev session shows a delegated sub-task, a receipt, and a readable `/route`.
**You push.**

**Status: done 10 Dec 2026.** 60 unit tests pass (incl. `integrity.test.ts`: no `before_provider_request`/`context`
hook anywhere in `plugin/src`). `docker/probes/phase3.sh`, two user turns:
- Gemini plans and fixes `calc.py`; DN-1 hands over to Nemotron (priced).
- Nemotron's tests fail, so UP-2 raises its effort, and the cache is kept.
- Nemotron reads `payments/fee.py`: FL-1 + XP-1 apply, so the edit is **blocked**.
- Nemotron calls **`delegate`** with a spec; a fresh Gemini child (level-2 trace, `parent_id`) fixes it in 8 calls.
- `all passed`. The receipt printed (19 calls: 13 main + 6 in the child); `/route` and `/route receipt` from a later
  process explain the decisions.

Fixed on the way:
- `/route` and the receipt read the trace file, so they work across `pi --continue` processes.
- Notices only when a decision changes something.
- `run_tests.py` is now recognised as a test run.
- FB-1 waits for 2 failures.

Evidence: `docs/probes/phase3/`.

## Phase 4: Harbor setup + practice runs (tomorrow)

| Step | What |
|---|---|
| 4.1 | Agent adapter: Harbor's Pi agent + install pi-route; keys passed only as env vars |
| 4.2 | `configs/A.yaml`, `B.yaml`, `best.yaml`; `scripts/run.sh <config> <ids-file>` |
| 4.3 | `attach_outcomes.py`, `analyze.py` (all figures), `brier.py` |
| 4.4 | 2–3 **practice** SWE-rebench tasks (not held-out) through A, B and Best → `practice/` |
| 4.5 | Check: `plugin_loaded` appears in a Harbor trace; estimates vs reported usage; figures compute |

**Done when:** one full practice loop works end to end and `analyze.py` produces a table.
**You push** (practice outputs stay out of `RESULTS.md`).

**Status (11 Dec 2026, 07:40 UTC): done.** A, B and Best each ran the 3 practice tasks (Best: 2 of 3, out of
time before the Gemini reset). Table: `practice/analysis.md`; estimates vs reported: `practice/estimates.md`;
findings and fixes: `docs/platform-notes.md` ("Harbor 0.28.0 in Phase 4"). Added on the way: runtime tarball,
`prefetch.sh`, Gemini proxy, key unset + `redact_keys.py`. Carried to Phase 5: `finish`-tool loop guard,
effort flapping (no hold time between tiers 1 and 2), Nemotron never chose `delegate`, NVIDIA 2,112-token
cache blocks in the pricer.

## Phase 5: tune + write the design docs (tomorrow → Friday morning)

| Step | What |
|---|---|
| 5.1 | Adjust `policy.yaml` from practice traces only; bump the version; note why |
| 5.2 | Decide the Best engine (rules vs judge) from practice evidence; write down why |
| 5.3 | Write `DESIGN.md` (≤ 2 pages), `POLICY.md` (for a non-engineer) and the full `README.md` (install, run, versions, adapter, credits with our parts marked) |
| 5.4 | Start `KNOWN_GAPS.md` with everything we already know |

**Done when:** a non-engineer could read POLICY.md, and every POLICY.md rule maps to code.
**You push.** **Freeze the policy here.** No tuning after we see the held-out ids.

**Status (11 Dec 2026, before any held-out id):** policy **1.3.0**, prices 0.4.0, pi-route 0.4.0, 70 unit tests.
- 5.1: NS-3, LP-1, HB-1 and NVIDIA cache blocks, each from the practice runs (DESIGN.md table). Live checks:
  `docker/probes/phase5.sh` (LP-1 stop, HB-1 hand-back). One Harbor rerun of Best on mutmut with policy 1.2.0
  (`practice/jobs/best-practice-p5-mutmut`, failed like every config): it showed HB-1 wasted (stepped down after the
  note), fixed in 1.3.0, and that NS-3 does not reduce effort changes on a real run (recorded, not tuned further).
- 5.2: engine `rules` (DESIGN.md, "Engine choice").
- 5.3: DESIGN.md, POLICY.md (with a rule → code table), README updated.
- 5.4: KNOWN_GAPS.md started (18 items).

## Phase 6: held-out runs (Friday, when the ids arrive)

| Step | What |
|---|---|
| 6.1 | Commit the shared list **unchanged** as `HELDOUT.md` |
| 6.2 | `run.sh A`, `run.sh B`, `run.sh best` on every id, one at a time (`-n 1`) |
| 6.3 | Re-run only infrastructure failures (e.g. Docker crashed). Never re-run because a result looked bad, and write down every re-run |
| 6.4 | `attach_outcomes.py` → traces carry outcomes |

**Done when:** `runs/` has A, B and Best for every id, and `traces/` has every Best decision.
**You start the runs and leave the PC on. You push** the runs and traces as they finish.

## Phase 7: results and writing (Saturday, before 20:00 UTC)

| Step | What |
|---|---|
| 7.1 | `analyze.py` → `RESULTS.md` table; add plain words on where Best did worse than A |
| 7.2 | `FAILURES.md`: every plugin failure seen, matched to S1/S2/S3 where it fits; `brier.py` score + why the misses happened |
| 7.3 | `CLAIMS.md` (each claim · confidence · file:lines, nothing beyond the held-out runs); finish `KNOWN_GAPS.md` |
| 7.4 | `MEMO.md`: recommendation first, saved vs cost, what an engineer sees, how to turn it off. If routing didn't pay, say so |
| 7.5 | Final check: every number traces to a file; every held-out id × A/B/Best is present |
| 7.6 | Interview prep: practise explaining 5 random decision records, one switch worked with numbers, each rule's reason |

**Done when:** the final push is made, and you hand in the link + commit id before **Sat 20:00 UTC**.

---

## Timeline at a glance

| Day | Phases |
|---|---|
| Wed 9 Dec (today) | **I** (by 20:00 UTC), 0, 1, start 2 |
| Thu 10 Dec | finish 2, 3, 4, 5 |
| Fri 11 Dec | 6 (held-out runs, as soon as the ids arrive) |
| Sat 12 Dec | finish 6, then 7; submit by 20:00 UTC |
