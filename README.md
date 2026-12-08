# routed-harness

A Pi plugin that routes each LLM call and sub-task to a model and reasoning effort
(TRP2 Week 1, "The Routed Harness").

Model pool: Gemini 3.8 Flash (Google, strong) and gpt-oss-20b on NVIDIA's developer API (cheap),
both on free tiers.

Status: environment setup only. The plugin, policy, design and run commands will be added here.

## Setup

1. Copy `.env.example` to `.env` and put your own keys in it. `.env` is git-ignored; never commit it.
2. Pi has no permission prompts and its plugins run with full access to the machine, so Pi runs only
   inside a Docker container that receives `.env`, never on a machine where other keys or
   credentials are stored.
