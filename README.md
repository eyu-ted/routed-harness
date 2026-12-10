# routed-harness

A Pi plugin that routes each LLM call and sub-task to a model and reasoning effort
(TRP2 Week 1, "The Routed Harness").

Model pool: Gemini 3.5 Flash Lite (Google, strong) and Nemotron 3.5 Lightning on NVIDIA's developer API (cheap),
both on free tiers.

> **Pool changed after the interim (10 Dec 2026).** The interim world and `PREDICTIONS.md` name Gemini 3.8 Flash and
> gpt-oss-20b. NVIDIA retired gpt-oss-20b on 18 Nov 2026 (HTTP 410), and Gemini 3.8 Flash's free tier allows only
> 20 requests per day. Evidence and tests: `docs/platform-notes.md`. The interim files are left unchanged.

Status (10 Dec 2026): Phase 3 done, **both routing levels, receipt and `/route`**.
- **Level 1:** each task starts on the strong model to read and plan (rule ST-1). After its first edit it hands over
  once to the cheap model (DN-1), and that switch is priced before it happens. Step-up and step-down rules then
  change the cheap model's effort. Floors (FL-1: `payments/`, `auth/`) are applied last.
- **Level 2:** the `delegate` tool runs a sub-task in a fresh child Pi on the strong model. The child sees only the
  written spec. It is how a floor-path edit, blocked for the cheap model, still gets done.
- **Receipt:** printed and saved at the end of each run.
- **Rules:** live in `plugin/policy.yaml`.
- **Not built yet:** the Harbor run command (Phase 4).

## What is here

| Path | What it is |
|---|---|
| `interim/world/` | The Sim Hours world (`world.yaml`, `world.json`), its notes (`world.md`) and the three scenarios as loaded |
| `interim/ADMISSION.md` | Admission results for each scenario and what we changed to pass |
| `interim/SOURCES.md` | Where each assumption in the world and scenarios comes from |
| `interim/drafts/` | First design notes, kept for history; not the admitted scenarios |
| `PREDICTIONS.md` | Our probability that each failure happens to our real plugin, and why (frozen at the interim) |
| `plugin/` | **pi-route**, the Pi plugin (TypeScript, loaded by Pi directly; no build step) |
| `plugin/policy.yaml` | The routing policy: tiers, rules with ids, floors (the boss; engines only advise) |
| `plugin/prices.yaml` | List prices with sources and dates, cache facts per model (used by the pricer) |
| `plugin/models.json` | Pi setting so Pi sends reasoning effort to Nemotron (Pi 1.8.0 does not by default) |
| `docker/` | The dev container (Pi 1.8.0) and the probe scripts we used to test the platform |
| `docs/` | Working notes: `platform-notes.md` (tested facts), `ARCHITECTURE.md`, `PLAN.md`; `docs/probes/` holds the evidence |

## Setup

1. Copy `.env.example` to `.env` and put your own keys in it. `.env` is git-ignored; never commit it.
2. Pi has no permission prompts and its plugins run with full access to the machine, so Pi runs only
   inside a Docker container that receives `.env`, never on a machine where other keys or
   credentials are stored.

## Versions

| What | Version |
|---|---|
| Pi | `@earendil-works/pi-coding-agent@1.8.0` (Node ≥ 22.19; the dev container uses Node 22.24) |
| Harbor | `harbor==0.28.0` (agent adapter: Harbor's built-in `pi` agent, extended in Phase 4) |
| pi-route | 0.2.0 (`plugin/package.json`); policy 1.0.0; one dependency: `yaml@2.9.0` (exact pin, no dependencies of its own) |

## Install pi-route

Inside the dev container (Pi never runs on the host):

```bash
docker build -t pi-route-dev docker/
docker run --rm -it --env-file .env -v "$PWD:/work" -w /work pi-route-dev bash
# in the container:
(cd plugin && npm ci --ignore-scripts)                     # installs yaml@2.9.0 only (plugin/.npmrc skips Pi as a peer)
pi install ./plugin
mkdir -p ~/.pi/agent && cp plugin/models.json ~/.pi/agent/models.json   # lets Pi send effort to Nemotron
```

`pi install ./plugin` registers the local package; Pi loads `plugin/src/index.ts` on its next start. Then select the
routed model with `pi --provider pi-route --model auto` (or `/model` → `pi-route/auto`). Without the `models.json`
step, pi-route still runs, but tiers 1 and 2 send the same request, and the trace's `plugin_loaded` line says so
(`cheap_effort_supported: false`). If `policy.yaml` is invalid, pi-route refuses to route, pins the strong model,
and prints the exact error.

## Using it

| Command | What it does |
|---|---|
| `/route` | Says whether routing is on, which model Pi uses, the latest decisions in plain words (switches, held switches, floors), and where the trace is |
| `/route off` | Turns routing off and pins Pi to configuration A's model (`google/gemini-3.5-flash-lite`) |
| `/route off cheap` | Same, but pins the cheap model (`nvidia/nemotron-3.5-lightning-30b-a3b`) |
| `/route on` | Turns routing back on (`pi-route/auto`) |
| `/route receipt` | The receipt so far: model mix, list-price cost (cached in / uncached in / out), cache hit rate, switches, delegations, and an **estimated** cost had the task been pinned to configuration A |

- **Delegate tool** (level 2): the model calls `delegate` with a spec: `goal`, `files` (path + why), `known_facts`,
  `constraints`, `done_when`, `return`. A child `pi` process runs on the tier the policy picks (DL-1: at least tier 3,
  and at least the floor of any file in the spec), in the same folder, with **only** the spec, and its report comes back
  as the tool result. The child's own trace starts with `plugin_loaded` at `level: 2` and a `parent_id`; its Pi session
  goes to `$PI_ROUTE_TRACE_DIR/children/`. A delegation is refused when the main call already runs on the strong model.
- **Receipt:** at the end of every run, `<session-id>.receipt.json` next to the trace, a `receipt` trace record, and a
  few printed lines. "Paid" is $0 (free tiers); list prices come from `plugin/prices.yaml`.

- **Trace:** one JSON line per event in `$PI_ROUTE_TRACE_DIR/<session-id>.jsonl` (default `.pi-route/traces/` in the
  working directory). The first line of each Pi start is `plugin_loaded` with the Pi and plugin versions.
  `PI_ROUTE_TASK_ID`, if set, is copied into every record.
- **Trace records:** `route_decision` before every routed call (signals, the engine's advice, rules fired, rules
  that held a switch, the stay/switch estimate, what a switch loses), `usage_reported` after it (the provider's token
  counts and latency), `floor_block`, `delegate_start`/`delegate_end` (level 2, with `parent_id`, the spec, the
  estimate and the child's reported usage), `compaction`, `receipt`, `route_off`/`route_on`.
- **Notices:** each switch, and each decision that changes something, prints one line starting `[pi-route]` on stderr
  (and in Pi's UI when there is one). `/route` reads the trace file, so it also explains decisions made by an earlier
  `pi --continue` process of the same session.

## Tests

```bash
docker run --rm -v "$PWD:/work" -w /work/plugin pi-route-dev npm test     # unit tests (node --test)
docker run --rm --env-file .env -v "$PWD:/work" pi-route-dev bash /work/docker/probes/phase1.sh   # /route on/off check
docker run --rm --env-file .env -v "$PWD:/work" pi-route-dev bash /work/docker/probes/phase2.sh   # two routed sessions
docker run --rm --env-file .env -v "$PWD:/work" pi-route-dev bash /work/docker/probes/phase3.sh   # delegation, receipt, /route
```

## Credits

- `plugin/src/delegate.ts`: the child-process part (start `pi --mode json -p`, read `message_end` events, add up usage)
  is adapted from Pi's example `examples/extensions/subagent/index.ts` (MIT, `@earendil-works/pi-coding-agent` 1.8.0).
  Ours: the spec format, the level-2 decision (DL-1 + floors + estimate) and the trace records.
- The plan-strong/build-cheap shape follows Pi's example `examples/extensions/jev-router.ts` (same package); the code is ours.
- `yaml@2.9.0` (ISC) parses `policy.yaml` and `prices.yaml`.

