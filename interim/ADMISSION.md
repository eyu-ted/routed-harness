# Admission results

Results from the Sim Hours Author page (per-scenario **Check**). Project world:
`software/eyoel-copperline-pi-route` **0.4.1** ("Copperline Pi agents on free-tier models", 16 components, with a
knowledge base of 7 runbooks and policy docs). Scenario ids on the server carry the `eyutbet-` prefix.

## Attempt 2 (9 Dec 2026)

| Scenario | Caused by | Folder (`interim/world/scenarios/`) | Version | Result | Checked on |
|---|---|---|---|---|---|
| S1: The reviews that got cheaper | our plugin (pi-route reader) | `eyoel-floor-field-renamed/` | 0.5.1 | **admitted** | 9 Dec 2026 |
| S2: Four agents, one key | our plugin (per-process limiter) + our run setup | `eyoel-limiter-per-process/` | 0.4.1 | **admitted** | 9 Dec 2026 |
| S3: The key that changed at one | provider key (NVIDIA), rotated by us | `eyoel-key-rotated/` | 0.4.1 | **admitted** | 9 Dec 2026 |

Uploaded on the project page at 17:20 UTC on 9 Dec 2026: "world: new version → 0.4.1", "new version → 0.5.1 ·
sealed sent", "new version → 0.4.1 · sealed sent" (twice). Server version hashes (from `world_scenarios`):
S1 `sha256:34fa2295…2bd7`, S2 `sha256:10f18572…f1e`, S3 `sha256:289be0ac…c0e2`; all pin world 0.4.1
(`sha256:70e87fb3…0d45`). World 0.4.1 also passed `world_validate` with no issues before upload.

Project checklist: world compiles ✓, in the software domain ✓, has observability ✓ (agent-audit,
agent-telemetry, ops-dashboard), 16 components (6 or more required) ✓, 3 of 3 admitted ✓, every admitted sealed
half complete ✓. The upload package is rebuilt from these folders (`*.zip` is git-ignored because it holds the
sealed halves).

## Attempt 1 (graded 37 / 100)

Attempt 1 used world 0.3.0 with S1 0.4.0, S2 0.3.0 and S3 0.3.0 (all admitted on 9 Dec 2026; server hashes
S1 `sha256:9dd0babf…1268`, S2 `sha256:73cd9dc1…3ee`, S3 `sha256:507d39da…481a`, world `sha256:f55cd8bc…1577`).

| Grader row | Score | What it said | What attempt 2 changes |
|---|---|---|---|
| Realism (58%) | 20 for each scenario | "insufficient data: no evidence from kb, web" | The world now has a knowledge base (`runbooks`) with 7 docs that cite public sources for every mechanism (Protobuf, Avro, RFC 6585, RFC 9110, Pi docs, Harbor, NVIDIA, Gemini pricing and caching). Each scenario cites the docs it rests on as evidence. Components carry owners, prices, cache behaviour, the plugin's engines, decision records and `/route`. Two mechanisms were also observed by us (`SOURCES.md`, O1 and O2) |
| The sealed half (42%) | 60 | trails were single-step or linear; no play signals; in S2 "per-process counter state is only inferable" | Each scenario now has 3 milestones in order, each needing different evidence; decoys that need evidence to clear; a tempting unsafe move offered by a stakeholder (purge the queue, rotate the key again); a containment step before the fix where it fits (S1 pause, S2 pause); in S2 the deployed limiter settings and per-process throughput are direct evidence |

## What each scenario is (public half only)

- **S1 (plugin).** At 13:00 policy-service 2.0 starts writing route-task schema v2, which renames the tier
  `floor` field to `min_tier` and moves it to a new field number. pi-route's reader was built against v1, so the
  field it cannot find reads as its default (tier 1, minimal effort), with no error. Review and plan work still
  goes to Gemini, but with far less reasoning than the floor requires. Call counts and spend look normal.
- **S2 (plugin + run setup).** At 12:59 the runners move from one Pi process to four (Harbor's default of four
  trials at once). pi-route's call limiter counts per process and each copy allows the key's 40 a minute, so
  together they can send up to 160. When the refactor backlog arrives at 13:00, NVIDIA returns 429s and calls are
  dead-lettered.
- **S3 (provider key).** We rotated the NVIDIA key at 13:00 after it leaked in a CI log and deleted the old one
  at 13:30. The runners read `NVIDIA_API_KEY` once at start, so from 13:30 every cheap-model call is refused
  (401) and dead-lettered until the runners restart.

## Changes made to pass admission and to answer the grade

| When | Scenario | Checker or grader said | What we changed |
|---|---|---|---|
| 8 Dec | all | `effect_unknown`, `check_unknown` on composed components | Rebuilt the world on built-in units (worker, queue, external_api, service, stats_board), which have catalog faults, actions and checks |
| 8 Dec | all | project world id mismatch; a v1 id cannot contain `/` | Saved the world as v2 with id `software/eyoel-copperline-pi-route` |
| 8 Dec | project | "The world has observability" ✗ (the spend board did not count) | World 0.3.0: added a telemetry message log → telemetry store → `ops.agent_calls` table → Grafana ops dashboard, and an audit log. Re-pinned all scenarios to 0.3.0 |
| 8 Dec | S1 | `symptom_not_observed`, `symptom_resolves_itself` | The fault fired at the same moment as the schema release, before a newer version existed, so it did nothing. Moved the fault to 13:01, one minute after the release |
| 8 Dec | S3 | the same two errors | (1) Moved the fault to 12:59 so the old key is cached before the rotation. (2) Added the check `store_no_dead` on pi-tasks and an action that redrives dead calls; the oracle fix is "restart pi-runner, then redrive" |
| 9 Dec | S1 → 0.4.0 | (review) story said "cheaper model" but tier also sets effort; weak decoys | Story now about reasoning effort; added decoy `ev-msg-injection`; close label `pi-route / old-schema-version` |
| 9 Dec | S2 → 0.3.0 | (review) the limiter was blamed on Pi, which has no limiter | Moved the limiter into our plugin and the trigger to "one Pi process → four"; added decoy `ev-msg-vendor`; check `store_no_dead`; action `tasks-redrive` |
| 9 Dec | S3 → 0.3.0 | (review) an NVIDIA rotation policy we could not cite | The rotation is now ours (key leaked in a CI log); added decoy `ev-msg-pi-update`; close label `nvidia / credential-revoked` |
| 9 Dec | world → 0.4.0 | attempt 1: realism "no evidence from kb, web" | Added the `runbooks` knowledge base (routing policy, schema versions, key rotation, rate limits, model costs, incident process) |
| 9 Dec | S1 → 0.5.0, S2 → 0.4.0, S3 → 0.4.0 | attempt 1: linear trails, no play signals, S2 state only inferable | 3 ordered milestones each; knowledge-base evidence; a planted policy-service 2.0 changelog (S1) and the deployed limiter settings plus per-process throughput (S2); tempting unsafe moves from stakeholders; containment checks (S1 `fields_read_correctly`, S2 `callers_within_rate_limit`) |
| 9 Dec | S2, S3 | `fact_id_not_opaque`; "sexagesimal" time at line 192 | Renamed fact `f-hana-2` → `f-302`; quoted the time |
| 9 Dec | world → 0.4.1 | (our final review) citation accuracy; brief asks for owners, plugin parts, prices, caches, CI | Protobuf rename wording made exact (a rename is wire-safe; a value moved to a new field number reads as the default), checked by our own run (O1); Pi key wording matches Pi's docs; owners, engines, decision records, `/route`, prices, cache lines and a CI note added; tiers now mean effort on the review path, matching S1 |
| 9 Dec | S1 → 0.5.1, S2 → 0.4.1, S3 → 0.4.1 | (our final review) | Pin world 0.4.1. S1: changelog says `min_tier` moved to field 7; the injection decoy names the judge engine. S2: one timeline (four processes from 12:59) and the limiter named as pi-route's in every place |

## Superseded drafts

The markdown scenarios now in `interim/drafts/` (cold return, compaction, thinking tokens) were the first design,
made before the free-tier pool and before we learned which mechanisms the simulator supports. They are kept as
design notes; they are not the admitted scenarios.
