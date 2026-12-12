# pi-route: architecture (working plan, not a graded file)

This is our own working document. The graded design goes in `DESIGN.md` (at most two pages), which we
write in Phase 5 from this file and from what Phase 0 proves. Anything marked **[verify in Phase 0]** is
an assumption until we test it; it must not appear in `DESIGN.md` or `CLAIMS.md` before then.

Sources: the Week 1 brief ("brief"), the Final rubric ("rubric"), the Interim ("interim").

---

## 1. What we are building, in one paragraph

A Pi plugin called **pi-route**. Pi is the coding agent; it does the actual work. Before each LLM call, and
whenever work is handed to a sub-task, pi-route decides **which model** (Gemini 3.5 Flash Lite = strong,
Nemotron 3.5 Lightning on NVIDIA = cheap) and **how much reasoning effort** to use. It writes down every decision and
why, it can be switched off with one command, and it tells the engineer what it did. Then we run it on the
shared held-out SWE-rebench tasks next to two pinned baselines (A = always Gemini, B = always nemotron) to
show, with real run files, what it saved and what it cost.

## 2. The big picture

```
  Your PC (Windows)                          keys live only in .env, read by Harbor
  ─────────────────
  Harbor (pinned version) ── reads configs/A.yaml | B.yaml | best.yaml
     │  for each task id: start a clean Docker container, run the agent, then the repo's own tests
     ▼
 ┌──────────────────────── Task container (Linux) ─────────────────────────┐
 │  Pi coding agent  @earendil-works/pi-coding-agent  (pinned version)     │
 │   └── pi-route plugin                                                   │
 │                                                                         │
 │     Pi events ──► (1) Signals ──► (2) Engine ──► (3) Policy ──► decision │
 │                        │             "advice"     rules, then           │
 │                        │                          FLOORS LAST           │
 │                        ▼                              │                 │
 │                  (4) Pricer: stay vs. switch ◄────────┘                 │
 │                        │                                                │
 │                        ▼                                                │
 │                  (5) Switcher: pi.setModel + effort  (level 1)          │
 │                  (6) Delegate: child Pi with a spec  (level 2)          │
 │                  (7) Recorder: traces/*.jsonl, /route, receipt          │
 └─────────────────────────────────────────────────────────────────────────┘
        │ LLM calls                                 │ LLM calls
        ▼                                           ▼
  Google: Gemini 3.5 Flash Lite (strong)        NVIDIA: Nemotron 3.5 Lightning (cheap)
```

**Safety rule (brief, "Rules and tools"):** Pi only ever runs inside a container: Harbor's task
containers for runs, and a dev container for our own tests. Never on the Windows host.

## 3. The seven parts of the plugin

### (1) Signals: what the session is telling us

Collected from Pi's events (tool results, edits, turns, compaction). Never parsed out of the task text, so
injected sentences cannot fake them.

| Signal | How we detect it | Used for |
|---|---|---|
| `failed_command` | a bash tool result with exit code ≠ 0 | step up |
| `failing_tests` | test-runner output with failures (pytest `N failed`, `FAILED`, `Error`) | step up |
| `repeat_edit` | the same file (and nearby lines) edited 3+ times | step up |
| `no_progress` | N turns with no file changed and no new test result | step up |
| `sensitive_path` | a read or edit under a path listed in the policy (`payments/`, `auth/`, …) | floor |
| `clean_streak` | K turns in a row with no failures | step down |
| cache facts | prefix tokens (from the last reported usage), ms since the last call, compaction happened? | pricer |

The brief asks for at least 2 step-up signals plus an explicit step-down rule (requirement 6). We have 4 + 1.

### (2) Engines: advice only

One shared interface. Every engine implements exactly this and nothing else:

```ts
interface Engine {
  name: string;
  suggest(f: Features): Promise<{ model: ModelId; effort: Effort; confidence: number; reason: string }>;
}
```

| Engine | Uses an LLM? | How it decides | Role |
|---|---|---|---|
| `rules` | **No** | a weighted score over the signals → tier → model + effort | our **Best** engine |
| `judge` | Yes (Nemotron 3.5 Lightning, strict JSON) | asked "how hard is the next step?" from a short feature summary, *not* the raw task text | the second engine (Jev is not available to us; the brief allows this "if you say so") |

- Which engine runs is one line in `policy.yaml` (`engine: rules`). Changing it touches no policy rule.
  This is rubric row "Policy and engines".
- Why `rules` is Best: it is free, fast and deterministic, and text in the task cannot move it.
  TwinRouterBench in the brief found session features beat an LLM judge. Phase 4 practice runs can still
  change this choice, and we will say so if they do.
- If `judge` fails (timeout, bad JSON, 429), it returns `confidence: 0`, and the policy falls back to its
  default. A broken engine can never crash the session.

### (3) Policy: the boss

One file, `plugin/policy.yaml`, with `version:`. `POLICY.md` explains it for a non-engineer. Every rule
has an id, so a trace can say which rule fired.

```yaml
version: 1.0.0
engine: rules                      # or: judge
models:
  strong: { id: gemini-3.5-flash-lite, provider: google }
  cheap:  { id: nvidia/nemotron-3.5-lightning-30b-a3b, provider: nvidia }
tiers:                             # tier → model + effort
  1: { model: cheap,  effort: low }
  2: { model: cheap,  effort: high }
  3: { model: strong, effort: medium }
  4: { model: strong, effort: high }
default_tier: 2
cost_ceiling_per_task_usd: 0.50    # list-price estimate; above it, cap at tier 2 (except floors)
latency_target_ms_per_call: 20000
floors:                            # FL-*: applied LAST, after engine and rules
  - { id: FL-1, when: "path under payments/ or auth/", min_tier: 3 }
step_up:                           # UP-*
  - { id: UP-1, when: "2 failed commands in the last 3 turns", to: "+1 tier" }
  - { id: UP-2, when: "failing tests after an edit",          to: "+1 tier" }
  - { id: UP-3, when: "same region edited 3 times",           to: "tier 4" }
  - { id: UP-4, when: "4 turns without progress",             to: "+1 tier" }
step_down:                         # DN-*
  - { id: DN-1, when: "5 clean turns in a row",               to: "-1 tier" }
no_switch:                         # NS-*
  - { id: NS-1, when: "fewer than 2 calls since the last switch" }
  - { id: NS-2, when: "switch estimate > stay estimate x payback_factor and cache is warm" }
  - { id: NS-3, when: "routing is off (/route off)" }
```

(These numbers are starting values. Phase 5 tunes them on practice tasks only, and each change bumps
`version`.)

**Decision order, fixed in code** (rubric: "floors applied after the engine's answer, in the code"):

```
advice   = engine.suggest(features)          # may be anything, even nonsense
proposal = applyRules(advice, signals)        # UP-*, DN-*, ceiling, latency
proposal = applyNoSwitch(proposal, pricer)    # NS-*: may keep the current model
decision = applyFloors(proposal, signals)     # FL-*: can only RAISE the tier. Always last.
```

A unit test injects an engine that always answers "tier 1" while a `payments/` file is open, and checks
the decision is still at least tier 3. This answers the brief's question "Can text in the task move your
router?": it can move the advice, but never below a floor. What an attacker can still gain is that they
can **raise** the cost (push to tier 4); the cost ceiling limits that.

### (4) Pricer: is a switch worth it? (requirement 3, rubric "Switch economics" 15%)

Before **every** model change we compute and log:

```
prefix   = input tokens of the last call (cached + uncached, as the provider reported)
warm     = (now - last_call_time) < cache_ttl[current_provider]  and no compaction since

stay     = prefix × (warm ? price_cached[cur] : price_input[cur])
switch   = prefix × price_input[new] × (1 + cache_write_premium[new])   # new model's cache is cold
         + output estimate (same for both, so left out of the comparison)
payback  = how many later calls the cheaper model needs to earn the switch back
```

- Prices, cache lifetimes and write premiums live in `plugin/prices.yaml`, each with the source and the
  date it was opened.
- After the call, the trace gets the **reported** `cached_tokens` and `uncached_tokens`, so every
  estimate can be checked against reality. `scripts/analyze.py` prints the drift (estimate vs. actual).
- Cheap moments to switch, which the pricer naturally favours: after a compaction, after an idle gap
  longer than the TTL, and at the start of a sub-task.
- **Tested in Phase 0** (`docs/platform-notes.md`, T9–T18):
  - Both providers report cached tokens through Pi's `usage.cacheRead`. Gemini caches only prompts of 4,096+
    tokens and gives no guaranteed TTL ("best-effort"); NVIDIA cached from ~2K tokens. Neither reports a write
    charge (`cacheWrite` 0), so `cache_write_premium` is 0 for both; the brief's 1.25× write premium does not apply
    to our pool, and DESIGN.md must say so.
  - **Changing effort keeps the cache on NVIDIA but loses it on Gemini** (Gemini tested twice, T16/T18; NVIDIA T20).
    Pi only sends effort to Nemotron when `models.json` sets `compat.supportsReasoningEffort: true` (T19), so the
    install includes that override. The pricer treats an effort change on Gemini like a model switch (cold prefix)
    and on NVIDIA as free.
  - Gemini's free-tier 250K tokens-per-minute limit counts cached tokens too (inferred from a 429).

### (5) Switcher: level 1 routing, between LLM calls

- **Updated after Phase 0 reading:** pi-route registers a **virtual model**, `pi-route/auto`, with
  `pi.registerVirtualModel`.
  - Pi calls its `route(request, ctx)` **before every request** and sends the request to the physical
    model and thinking level it returns.
  - Each assistant message records which physical model answered.
  - `request.reason` (`user` / `continuation` / `retry` / `direct`) and `request.previous` tell us whether
    staying keeps the cache.
  - Router `state` (signals so far, last switch) is stored by Pi on the session and survives compaction.
  - Pi's own `examples/extensions/jev-router.ts` is a reference for this pattern.
- `/route off` = `pi.setModel(<pinned physical model>)`; `/route on` = select `pi-route/auto` again.
- **Tested in Phase 0 (requirement 9):** a model change made during an agent run takes effect at the **next**
  LLM call, with `pi.setModel` (from `tool_call` and from `turn_end`) and with a virtual model's `route()`.
  Method: `docker/probes/nextcall.ts`; evidence: `docs/probes/nextcall-*.session.jsonl` (the assistant message's
  `provider`/`model`). With a virtual model the session has no `model_change` entry at a switch, so switches are
  counted from assistant messages.
- **Hard constraint found in Phase 0: Nemotron → Gemini cannot happen inside one user turn.** After Nemotron has
  made a tool call, Gemini rejects the history with HTTP 400 "Function call is missing a thought_signature"
  (Pi correctly strips another model's signatures, and Gemini 3.x requires one on every function call of the
  current turn). Gemini → Nemotron works. At a new user message it works both ways
  (`docs/probes/turnboundary-nvidia-to-google.session.jsonl`). A Harbor task is **one** user turn, so:
  - level 1 can step **down** (Gemini → Nemotron) and change effort, but cannot step **up** to Gemini mid-task
    once Nemotron has used tools;
  - stepping **up** to the strong model must go through **level 2** (a delegated sub-task on Gemini with a fresh
    spec, which has no foreign tool calls) or the task must **start** on Gemini;
  - `route()` must never send a Nemotron-tool-call history to Gemini; if it ever does, the 400 comes back as a
    `retry` and the router falls back to the previous model and logs it.
  - Injecting a dummy signature through `before_provider_request` would fix it but rewrites the request
    (rubric "Context integrity"), so we do not. Decision on the exact step-up path: **Phase 2, with the user.**
  - **Decided 10 Dec: "plan strong, build cheap"** (the same shape as Pi's `examples/extensions/jev-router.ts`).
    ST-1 starts every task on Gemini (tier 3); DN-1 hands over once to Nemotron after Gemini's first successful edit
    (or 8 planning calls), priced like any switch. After that, level 1 only moves between tiers 1 and 2 (Nemotron
    effort, cache kept). When a rule or a floor needs the strong model, the decision records it (`needs_delegate`,
    `served_limited_by: "XP-1"`) and a floor-path edit is blocked by the `tool_call` gate; Phase 3's delegate tool
    gives that work to a Gemini child with a fresh spec.
  - **Phase 5 (11 Dec, decided with the user): HB-1 "hand back".** A steer message from `pi.sendMessage` reaches the
    model as a user message and so ends the turn; Gemini then accepts the history (4 of 4 live runs,
    `docs/platform-notes.md` 0.5c). Once per task, after 8 routed calls in which the rules wanted the strong model
    but XP-1 kept it out, pi-route appends one visible note and the next call may go to Gemini (priced, cache cold).
  - Built in Phase 2: `plugin/src/{signals,policy,pricer,router,policy-loader}.ts`, `engines/{rules,judge}.ts`.
    Engines return a **tier** (1–4) with confidence and reason, not a model name: the policy maps tiers to models.
- Context the work receives: Pi's normal full conversation, unchanged. What a switch loses:
  - the old provider's prompt cache;
  - the other model's thinking blocks, which Pi drops after a switch (brief requirement 5);
  - provider-specific formatting of tools and reasoning.

  Each switch's trace record lists these under `loses`.

### (6) Delegate: level 2 routing, for sub-tasks with a fresh context

- A `delegate` tool, started from Pi's sub-agent extension example (credited in the README, with our
  parts marked).
- The parent writes a **spec**, and a child Pi process starts with **only** the spec, not the history.
  The spec has:
  - `goal`
  - `files` (paths + why each matters)
  - `known_facts` (what the parent already learned)
  - `constraints`
  - `done_when` (e.g. "test X passes")
  - `return` (what to report back)
- The child's cache is cold anyway, so the policy can pick its model with no switch penalty. The child's
  decision and usage go into the same trace with `level: 2` and a `parent_id`.
- **This is the only place pi-route assembles context.** We never rewrite requests in
  `before_provider_request`. Rubric "Context integrity": rewriting the request outside sub-tasks scores 1.
- Compaction: we do not change Pi's compaction. When it happens, we mark the cache **cold** (a reset) and
  log a `compaction` record.

### (7) Recorder: what the engineer sees, and the evidence (requirements 7 and 8)

- **Trace:** `traces/<config>/<task_id>.jsonl`, one JSON line per decision:

```json
{"ts":"…","task_id":"…","level":1,"call_index":14,"policy_version":"1.0.0","engine":"rules",
 "engine_input":{"failed_command":2,"failing_tests":true,"repeat_edit":0,"no_progress":1,
                 "sensitive_path":false,"prefix_tokens":41230,"cache_warm":true},
 "engine_output":{"model":"strong","effort":"medium","confidence":0.72,"reason":"tests failing twice"},
 "rule_fired":"UP-2","from":{"model":"Nemotron 3.5 Lightning","effort":"high"},"to":{"model":"gemini-3.5-flash-lite","effort":"medium"},
 "estimate":{"stay_usd":0.0012,"switch_usd":0.0051,"warm":true,"payback_calls":4},
 "loses":["nvidia prompt cache","nemotron thinking blocks"],
 "usage_reported":{"cached":0,"uncached":41890,"output":812,"latency_ms":6400},
 "outcome":null}
```

  - `outcome` is filled after Harbor grades the task, by `scripts/attach_outcomes.py`.
  - The first line of every trace is `{"event":"plugin_loaded", "pi_version":…, "policy_version":…}`.
    This proves the plugin was loaded in a Harbor run (requirement 9).
- **One-line notice** per decision, in Pi's UI or log:
  `route: nemotron → gemini (medium), rule UP-2 "tests failing", switch est $0.0051 vs stay $0.0012`.
- **`/route`** explains the last 5 decisions in plain words.
- **`/route off`** turns routing off and pins Pi to one model (default: the strong model, config A).
  `/route on` turns it back on.
- **Receipt** at the end of the task, written to `runs/best/<task>/receipt.json` and printed:
  - the model mix (calls and tokens per model);
  - the cost at list price;
  - the cache hit rate;
  - "**Estimated** cost if pinned to gemini-3.5-flash-lite (config A): $…", always labelled as an estimate.

## 4. The test setup: how we prove it

```
harbor/
  agent/            our adapter: Harbor's built-in Pi agent + "install pi-route into the container"
  configs/A.yaml    Pi pinned to Gemini 3.5 Flash Lite, default effort, no plugin
  configs/B.yaml    Pi pinned to Nemotron 3.5 Lightning, no plugin
  configs/best.yaml Pi + pi-route, engine = rules
scripts/
  run.sh <config> <ids-file>     one command: runs a configuration through Harbor on a list of ids
  attach_outcomes.py             copies each task's pass/fail into its trace records
  analyze.py                     reads runs/ + traces/ → writes the RESULTS.md table
  brier.py                       PREDICTIONS.md vs FAILURES.md → Brier score
```

**Figures per configuration** (brief, "How you prove it"). All of them are computed by `analyze.py`,
never typed by hand:

- passed / total held-out tasks;
- cost per passed task, split into cached input, uncached input and output;
- cache hit rate = cached ÷ (cached + uncached) input tokens;
- median latency per LLM call;
- wall-clock time per task;
- number of switches.

**Cost honesty.**
- Both models are on free tiers, so the "prices you paid" are $0, and `RESULTS.md` says so.
- Next to that, a list-price equivalent, clearly labelled, from `prices.yaml`. NVIDIA's free tier has no
  price, so for Nemotron 3.5 Lightning we use a public price from another provider, named and dated.
- `prices.yaml` must also show that the strong model costs at least 3× the cheap one per token (a
  model-pool rule). **Tested:** 6.0× input, 15.6× output (`plugin/prices.yaml`).

**Rate limits** (our own interim scenario S2): we run with `-n 1` (one trial at a time) and one Pi
process per key.

## 5. Repository layout (final)

```
README.md        install command, run command, Pi/Harbor versions, adapter, credits
POLICY.md        the policy for a non-engineer          plugin/policy.yaml
DESIGN.md        ≤ 2 pages
HELDOUT.md       the shared ids, unchanged (Friday)
RESULTS.md       generated table + plain words on where Best did worse than A
FAILURES.md      each plugin failure seen, matched to S1/S2/S3 where it fits
CLAIMS.md        claim · confidence · file:lines
KNOWN_GAPS.md    every gap we know of
MEMO.md          one page to Copperline's VP of Engineering
PREDICTIONS.md   interim version, never edited again
plugin/          src/ (signals, engines/rules, engines/judge, policy, pricer, switcher,
                 delegate, recorder, index.ts), policy.yaml, prices.yaml, tests/
harbor/          agent adapter, configs/
scripts/         run.sh, analyze.py, attach_outcomes.py, brier.py
docker/          dev container for local Pi tests
runs/  traces/   held-out outputs only (practice runs go to practice/, kept out of RESULTS.md)
interim/         the interim submission (unchanged)
docs/            these working notes
```

## 6. Requirement → where it lives

| Brief requirement | Where |
|---|---|
| 1. Policy separate from engine; floors can't be pushed down | `policy.ts` (floors last), `policy.yaml`, floor test |
| 2. Two engines, one with no LLM, swappable | `engines/rules.ts`, `engines/judge.ts`, `engine:` key |
| 3. Every switch priced before it happens; usage logged after | `pricer.ts`, `prices.yaml`, trace `estimate` + `usage_reported` |
| 4. Two levels of routing | `switcher.ts` (level 1), `delegate.ts` (level 2) |
| 5. Context integrity, compaction = cache reset | `delegate.ts` spec only; compaction record; no `before_provider_request` rewrite |
| 6. ≥2 signals to step up, explicit step-down | `signals.ts`, UP-1..4, DN-1 |
| 7. Notice, `/route`, receipt, off switch | `recorder.ts`, commands in `index.ts` |
| 8. JSONL traces with outcome | `recorder.ts`, `attach_outcomes.py` |
| 9. Pinned Pi + Harbor, next-call test, loaded-in-Harbor trace | README, DESIGN.md, `plugin_loaded` line |

## 7. Rubric row → the evidence we must leave behind

| Row (weight) | What makes it a 5 | Our evidence |
|---|---|---|
| Switch economics (15%) | estimates hold against reported usage; say with numbers when a switch pays | trace `estimate` vs `usage_reported`; drift report from `analyze.py`; a worked example in DESIGN.md |
| Policy and engines (15%) | every POLICY.md rule has code, floors hold, explained from traces | rule ids in yaml, code and traces; floor test |
| Context integrity (10%) | name what each switch loses, show it in a trace, compaction = reset | `loses` field, `compaction` records, spec files |
| Results integrity (20%) | every figure matches runs; say where Best did worse than A | generated RESULTS.md; a "where Best lost" section |
| Failure prediction (10%) | low Brier, misses explained | `brier.py`, FAILURES.md |
| Calibrated claims (15%) | every claim holds at its confidence, nothing beyond held-out runs | CLAIMS.md with file:lines |
| Explanation (10%) | all 5 drawn decisions explained; memo leads with the recommendation the results support | readable traces, `/route`, receipt, MEMO.md |
| Ownership (5%) | a finding with evidence | e.g. measured cache behaviour of a provider vs. its docs |

## 8. Known risks

1. **Free-tier quotas.**
   - One task may need 50–150 LLM calls, times 3 configurations.
   - Gemini's free daily quota may run out during config A. Phase 0 measures it.
   - If it does not fit, the user decides whether to pay for a key; we do not guess.
2. **NVIDIA may report no cached tokens.** Then the pricer treats it as uncacheable, and we say so.
3. **Time.** 10–30 minutes per task × 3 configurations × N held-out ids. The ids arrive Friday; the
   final is due Saturday 20:00 UTC.
4. **The Pi extension API may differ from what this plan assumes** (hook names, `setModel` timing,
   reading usage). Phase 0 reads the pinned version's docs and source first, and this file is updated.
5. **Windows host.** Harbor and Docker must work under Docker Desktop (WSL2) with at least 4 GB of
   memory and about 30 GB of disk (we have 328 GB free).

## 9. Provider errors: proxy, Pi and pi-route

Every error is logged: proxy waits in `agent/<provider>-proxy.jsonl`, failed calls in Pi's
session, routing reactions in the pi-route trace.

| Error | Proxy | Pi | pi-route (Best only) |
|---|---|---|---|
| 429 per minute | waits (Retry-After or backoff, 2-65 s) and resends, same key | never sees it | - |
| 429 per day | passes it on | ends the session | - |
| 503 overloaded | passes it on | retries with backoff | FB-1: after 2 failures in a row, next call goes to the other provider |
| no answer 120 s / stalled 180 s | cuts it off, resends (or 504) | retries | counts as a failure for FB-1 |
| network error | resends up to 6 times, then 502 | retries | as above |
| 413 too big | passes it on | ends the session | not handled (never seen; KNOWN_GAPS #20) |

There is one key per provider, so the proxy never switches key (KNOWN_GAPS #21). **Spend:** actual spend is $0 (free
tiers). Every call's tokens come from the provider's own usage report in Pi's session; `scripts/analyze.py` prices
them at the dated list prices in `plugin/prices.yaml` and reports that as reference spend, next to the actual $0.
