# pi-route: design

**Versions:** Pi 1.8.0 (`@earendil-works/pi-coding-agent`), Harbor 0.28.0, pi-route 0.4.0, policy 1.3.0,
prices 0.4.0. **Pool:** strong = Gemini 3.5 Flash Lite (Google), cheap = Nemotron 3.5 Lightning (NVIDIA). At list
price the strong model costs 6× more on input and 15.6× more on output ([plugin/prices.yaml](plugin/prices.yaml)). The
interim named gpt-oss-20b and Gemini 3.8 Flash. NVIDIA retired gpt-oss-20b on 18 Nov (HTTP 410), and Gemini 3.8 Flash
allows 20 free requests a day. Evidence: [docs/platform-notes.md](docs/platform-notes.md).

## Architecture

Pi calls the virtual model `pi-route/auto`'s `route()` before **every** LLM request. pi-route answers with a real
model and an effort level:

```
Pi's messages ─► signals ─► engine (advice) ─► policy (rules, no-switch, XP-1, FLOORS LAST) ─► pricer ─► model + effort
                                                                                                  └─► trace (JSONL)
```

- **Signals** ([signals.ts](plugin/src/signals.ts)) come only from tool calls, tool results and usage, never from the
  task text: failed commands, failing tests after an edit, repeat edits, calls without progress, clean streak,
  identical calls, protected paths.
- **Engines** ([engines/](plugin/src/engines/)) only advise a tier with a confidence. `rules` is a weighted score
  with no LLM; `judge` asks the cheap model. One key, `engine.name`, swaps them and nothing else changes.
- **Policy** ([policy.ts](plugin/src/policy.ts), [policy.yaml](plugin/policy.yaml), [POLICY.md](POLICY.md)) decides,
  in a fixed order. Floors are applied last and can only raise the tier. A unit test with an engine that always says
  "tier 1" checks that a `payments/` file stays at tier 3. The loader is strict: an unknown or missing key means
  routing is refused and recorded, never a silent default (interim scenario S1).
- **Level 2**: the `delegate` tool ([delegate.ts](plugin/src/delegate.ts)) runs a sub-task in a fresh child Pi on the
  strong model. The child sees only a written spec (goal, files, facts, constraints, done_when, return), and its
  trace links back to the parent call.

## What the platform allows (tested, not assumed)

- **Next-call test.** A test extension switched model after call 1 in three ways: `setModel` during a tool call,
  `setModel` between turns, and a virtual model's `route()`. Pi's session file showed call 2 answered by the new
  model every time ([platform-notes 0.5](docs/platform-notes.md)).
- **XP-1.** Gemini rejects a turn that already contains another model's tool calls (HTTP 400, missing
  `thought_signature`; Pi strips another model's signatures). Strong → cheap always works; cheap → strong works only
  after a user message ([0.5b](docs/platform-notes.md)). A Harbor task is a single user message. Hence the shape
  **plan strong, build cheap**: ST-1 starts on Gemini, and DN-1 hands over once, after the first edit.
- **HB-1.** An extension's steer message reaches the model as a user message, so it ends the turn. With it, Gemini
  accepted the next request in 4 of 4 live runs ([0.5c](docs/platform-notes.md)). Policy 1.3.0 uses this once per
  task, when the rules have wanted the strong model for 8 calls in a row, and the call after the note goes to the
  strong model.
- **Effort vs model.** On NVIDIA an effort change keeps the prompt cache. On Gemini it drops the cache, like a model
  change (tested twice each). Pi does not send effort to Nemotron without the override in
  [plugin/models.json](plugin/models.json).

## Switch economics

Before every change, [pricer.ts](plugin/src/pricer.ts) computes:

`stay = cached(prefix) × cache_read + (prefix − cached(prefix)) × input + new × input` (current model, warm cache),
`switch = (prefix + new) × input × (1 + write_premium)` (target model, cold cache), and
`payback = ⌈(switch − stay) / saving per later call⌉`.

A cache counts as warm only within the TTL, after no compaction, and above the provider's minimum (Gemini: 4,096
tokens). `cached()` rounds down to NVIDIA's 2,112-token blocks. An effort change on NVIDIA costs nothing extra.
**NS-2** holds a move down whose payback is more than 4 calls. A step up is a quality decision: it is priced and
recorded, but never held for money.

**Worked example** (practice freezegun, call 9, DN-1): stay on Gemini $0.000339 (6,325-token warm prefix);
switch to Nemotron $0.000341. The switch costs $0.0000018 more now and saves $0.000458 per later call, so it pays
back in 1 call. Reported: 7,008 uncached tokens = $0.000350, 2.6% above the estimate. Across 17 practice switches
([practice/estimates.md](practice/estimates.md)), switches that lost the cache came within 0.6–11% on input cost.
NVIDIA effort changes were up to 40% low; rounding to 2,112-token blocks (prices 0.4.0) predicts NVIDIA's reported
cached tokens exactly in 12 of 13 cases.

## Context integrity

pi-route never registers `context` or `before_provider_request` and never rewrites a message
([tests/integrity.test.ts](plugin/tests/integrity.test.ts)). Each switch record lists what it loses (`loses`): the
old provider's cache, and the old model's thinking blocks and signatures, which Pi drops. Compaction is recorded and
makes the next estimate cold. pi-route adds content in two places only. The delegate child gets the written spec and
nothing else. HB-1 appends one visible note, stored as a `custom_message` in the session and tested to be the only
message the plugin sends.

## Engine choice: `rules`

We use `rules` for Best. It is free and deterministic, and task text cannot move it. The `judge` engine would add one
NVIDIA call per routed call, doubling our requests on the key that interim scenario S2 already predicts will hit
429s, and it has only been tested in unit tests. The practice traces showed **instability** rather than bad
judgment. One failed command lifted the score over the tier-1/2 cut-off, and the next clean call dropped it back.
We added NS-3 to the policy (down moves wait 5 calls), which leaves the engine unchanged. A replay of the two first
Best traces gives 7 effort changes instead of 13. A real rerun on mutmut still made 15 effort changes in 88 calls,
the same rate as before, because real failures keep lifting it again. Raising the engine's cut-off did not help in
any replay. On NVIDIA these changes keep the cache, so the pricer prices them at $0 extra, and we stopped tuning there.

## Changes in policies 1.2.0 and 1.3.0 (from practice runs only, before any held-out id)

| Change | Practice evidence |
|---|---|
| NS-3: down moves wait 5 calls | 13 → 7 effort changes on replay; **no change** on a real rerun (15 in 88 calls) |
| LP-1: stop after 5 identical calls with identical output | B sphinx: `finish {}` 497 times; longest run in every other session: 1. Live: `ctx.abort()` stops the run |
| HB-1: one note, then the strong model takes over | the strong model was wanted for up to 12 calls in a row and Nemotron never delegated. 1.2.0 let the call after the note follow its own quiet signals and step **down** (rerun); 1.3.0 sends that call to the strong model |
| prices 0.4.0: NVIDIA cache blocks | 12/13 exact |

## Running on Harbor

[harbor/pi_route_agent.py](harbor/pi_route_agent.py) extends Harbor's own Pi agent. It installs pinned Pi from a
tarball and, for Best only, installs pi-route and points its trace at the trial's `agent/pi-route/`. The keys are
passed to the `pi` process only, and the agent's shell has them unset: in a practice run the agent printed them with
`env`, and [scripts/redact_keys.py](scripts/redact_keys.py) now checks every job. A small proxy
([harbor/gemini-proxy.mjs](harbor/gemini-proxy.mjs)) paces Gemini at 14 requests per minute and retries per-minute
429s, because Pi ends a session on Gemini's "quota exceeded" text. A second copy of the same proxy sits in front of
NVIDIA (35 requests per minute) since the B rerun. Both are used in all three configurations (A's first three tasks
ran before the time limits were added: KNOWN_GAPS #17). Every trace starts with `plugin_loaded`, which proves the
plugin ran inside Harbor.

**Provider errors.** Every error is logged: proxy waits in `agent/<provider>-proxy.jsonl`, failed calls in Pi's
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
