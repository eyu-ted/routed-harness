# Admission results

Results from the Sim Hours Author page (per-scenario **Check**). Project world:
`software/eyoel-copperline-pi-route` **0.3.0** ("Copperline Pi agents on free-tier models", 15 components).
Scenario ids on the server carry the `eyutbet-` prefix.

| Scenario | Caused by | Folder (`interim/world/scenarios/`) | Version | Result | Checked on |
|---|---|---|---|---|---|
| S1: The reviews that got cheaper | our plugin (pi-route reader) | `eyoel-floor-field-renamed/` | 0.4.0 | **admitted** | 9 Dec 2026 |
| S2: Four agents, one key | our plugin (per-process limiter) + our run setup | `eyoel-limiter-per-process/` | 0.3.0 | **admitted** | 9 Dec 2026 |
| S3: The key that changed at one | provider key (NVIDIA), rotated by us | `eyoel-key-rotated/` | 0.3.0 | **admitted** | 9 Dec 2026 |

Server version hashes (from `world_scenarios`, 9 Dec 2026): S1 `sha256:9dd0babf…1268`, S2 `sha256:73cd9dc1…3ee`,
S3 `sha256:507d39da…481a`; all pin world 0.3.0 (`sha256:f55cd8bc…1577`). The server adds the prefix `eyutbet-`
(our account handle) to every scenario id, so `eyoel-key-rotated` is stored as `eyutbet-eyoel-key-rotated`.

Earlier versions S1 0.3.1, S2 0.2.0 and S3 0.2.2 were admitted on 8 Dec 2026; the versions above replace them
after a review (see the change log).

Project checklist: world compiles ✓, in the software domain ✓, has observability ✓ (agent-audit,
agent-telemetry, ops-dashboard), 15 components (6 or more required) ✓, 3 of 3 admitted ✓, every admitted sealed half complete ✓.

## What each scenario is (public half only)

- **S1 (plugin).** At 13:00 the policy service starts writing route-task schema v2, which renames the tier
  `floor` field. pi-route's reader was built against v1, so the field it cannot find gets its default (tier 1,
  minimal effort), and review and plan work silently gets less reasoning than the policy asks for. Spend drops,
  which looks like good news.
- **S2 (plugin + run setup).** This morning the runners moved from one Pi process to four (Harbor's default of
  four trials at once). pi-route's call limiter counts per process and each copy allows the key's 40 a minute,
  so together they can send up to 160. When a backlog arrives, NVIDIA returns 429s and calls are dead-lettered.
- **S3 (provider key).** We rotated the NVIDIA key at 13:00 after it leaked in a CI log and deleted the old one
  at 13:30. The runners read `NVIDIA_API_KEY` once at start, so from 13:30 every cheap-model call is refused
  (401) and dead-lettered until the runners restart.

## Changes made to pass admission

| When | Scenario | Checker said | What we changed |
|---|---|---|---|
| 8 Dec | all | `effect_unknown`, `check_unknown` on composed components | Rebuilt the world on built-in units (worker, queue, external_api, service, stats_board), which have catalog faults, actions and checks |
| 8 Dec | all | project world id mismatch; a v1 id cannot contain `/` | Saved the world as v2 with id `software/eyoel-copperline-pi-route` |
| 8 Dec | project | "The world has observability" ✗ (the spend board did not count) | World 0.3.0: added a telemetry message log → telemetry store → `ops.agent_calls` table → Grafana ops dashboard, and an audit log. Re-pinned all scenarios to 0.3.0 |
| 8 Dec | S1 | `symptom_not_observed`, `symptom_resolves_itself` | The fault (reader pinned) fired at the same moment as the schema release, before a newer version existed, so it did nothing. Moved the fault to 13:01, one minute after the release |
| 8 Dec | S3 | the same two errors | (1) Moved the fault to 12:59 so the old key is cached before the rotation. (2) The fix check `worker_keeps_up` passes even while every call is refused, because refusals are fast. Added the check `store_no_dead` on pi-tasks and an action that redrives dead calls, and made the oracle fix "restart pi-runner, then redrive" |
| 9 Dec | S1 → 0.4.0 | (review) story said "cheaper model" but tier also sets effort; weak decoys | Story now about reasoning effort; added decoy `ev-msg-injection` (a prompt-injection test); close label `pi-route / old-schema-version` |
| 9 Dec | S2 → 0.3.0 | (review) the limiter was blamed on Pi, which has no limiter | Moved the limiter into our plugin and the trigger to "one Pi process → four"; added decoy `ev-msg-vendor`; added check `store_no_dead` and the action `tasks-redrive` |
| 9 Dec | S3 → 0.3.0 | (review) an NVIDIA rotation policy we could not cite | The rotation is now ours (key leaked in a CI log); added decoy `ev-msg-pi-update`; close label `nvidia / credential-revoked` |

## Superseded drafts

The markdown scenarios now in `interim/drafts/` (cold return, compaction, thinking tokens) were the first design,
made before the free-tier pool and before we learned which mechanisms the simulator supports. They are kept as
design notes; they are not the admitted scenarios.
