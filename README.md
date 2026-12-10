# routed-harness

A Pi plugin that routes each LLM call and sub-task to a model and reasoning effort
(TRP2 Week 1, "The Routed Harness").

Model pool: Gemini 3.5 Flash Lite (Google, strong) and Nemotron 3.5 Lightning on NVIDIA's developer API (cheap),
both on free tiers.

> **Pool changed after the interim (10 Dec 2026).** The interim world and `PREDICTIONS.md` name Gemini 3.8 Flash and
> gpt-oss-20b. NVIDIA retired gpt-oss-20b on 18 Nov 2026 (HTTP 410), and Gemini 3.8 Flash's free tier allows only
> 20 requests per day. Evidence and tests: `docs/platform-notes.md`. The interim files are left unchanged.

Status (10 Dec 2026): Phase 1 done, the plugin skeleton. Pi loads pi-route, every session's trace starts with a
`plugin_loaded` line, and `/route`, `/route off` and `/route on` work. There are **no routing decisions yet**:
while routing is on, each call stays on the model that answered last (a new session starts on the cheap model).
The policy, engines, pricer, delegate and receipt come in Phases 2–3; the Harbor run command in Phase 4.

## What is here

| Path | What it is |
|---|---|
| `interim/world/` | The Sim Hours world (`world.yaml`, `world.json`), its notes (`world.md`) and the three scenarios as loaded |
| `interim/ADMISSION.md` | Admission results for each scenario and what we changed to pass |
| `interim/SOURCES.md` | Where each assumption in the world and scenarios comes from |
| `interim/drafts/` | First design notes, kept for history; not the admitted scenarios |
| `PREDICTIONS.md` | Our probability that each failure happens to our real plugin, and why (frozen at the interim) |
| `plugin/` | **pi-route**, the Pi plugin (TypeScript, loaded by Pi directly; no build step) |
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
| pi-route | 0.1.0 (`plugin/package.json`) |

## Install pi-route

Inside the dev container (Pi never runs on the host):

```bash
docker build -t pi-route-dev docker/
docker run --rm -it --env-file .env -v "$PWD:/work" -w /work pi-route-dev bash
# in the container:
pi install ./plugin
```

`pi install ./plugin` registers the local package; Pi loads `plugin/src/index.ts` on its next start. Then select the
routed model with `pi --provider pi-route --model auto` (or `/model` → `pi-route/auto`).

## Using it

| Command | What it does |
|---|---|
| `/route` | Says whether routing is on, which model Pi uses, the latest decisions in plain words, and where the trace is |
| `/route off` | Turns routing off and pins Pi to configuration A's model (`google/gemini-3.5-flash-lite`) |
| `/route off cheap` | Same, but pins the cheap model (`nvidia/nemotron-3.5-lightning-30b-a3b`) |
| `/route on` | Turns routing back on (`pi-route/auto`) |

- **Trace:** one JSON line per event in `$PI_ROUTE_TRACE_DIR/<session-id>.jsonl` (default `.pi-route/traces/` in the
  working directory). The first line of each Pi start is `plugin_loaded` with the Pi and plugin versions.
  `PI_ROUTE_TASK_ID`, if set, is copied into every record.
- **Notices:** each action prints one line starting `[pi-route]` on stderr (and in Pi's UI when there is one).

## Tests

```bash
docker run --rm -v "$PWD:/work" -w /work/plugin pi-route-dev npm test     # unit tests (node --test)
docker run --rm --env-file .env -v "$PWD:/work" pi-route-dev bash /work/docker/probes/phase1.sh   # end-to-end check
```

