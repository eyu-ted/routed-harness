# routed-harness

A Pi plugin that routes each LLM call and sub-task to a model and reasoning effort
(TRP2 Week 1, "The Routed Harness").

Model pool: Gemini 3.5 Flash Lite (Google, strong) and Nemotron 3.5 Lightning on NVIDIA's developer API (cheap),
both on free tiers.

> **Pool changed after the interim (10 Dec 2026).** The interim world and `PREDICTIONS.md` name Gemini 3.8 Flash and
> gpt-oss-20b. NVIDIA retired gpt-oss-20b on 18 Nov 2026 (HTTP 410), and Gemini 3.8 Flash's free tier allows only
> 20 requests per day. Evidence and tests: `docs/platform-notes.md`. The interim files are left unchanged.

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
