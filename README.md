# routed-harness

A Pi plugin that routes each LLM call and sub-task to a model and reasoning effort
(TRP2 Week 1, "The Routed Harness").

Model pool: Gemini 3.8 Flash (Google, strong) and gpt-oss-20b on NVIDIA's developer API (cheap),
both on free tiers.

Status: interim (Sim Hours world and scenarios). The plugin, policy, design and run commands will be added
for the final submission.

## What is here

| Path | What it is |
|---|---|
| `interim/world/` | The Sim Hours world (`world.yaml`, `world.json`), its notes (`world.md`) and the three scenarios as loaded |
| `interim/ADMISSION.md` | Admission results for each scenario and what we changed to pass |
| `interim/SOURCES.md` | Where each assumption in the world and scenarios comes from |
| `interim/drafts/` | First design notes, kept for history; not the admitted scenarios |
| `PREDICTIONS.md` | Our probability that each failure happens to our real plugin, and why |

## Setup

1. Copy `.env.example` to `.env` and put your own keys in it. `.env` is git-ignored; never commit it.
2. Pi has no permission prompts and its plugins run with full access to the machine, so Pi runs only
   inside a Docker container that receives `.env`, never on a machine where other keys or
   credentials are stored.
