# World: Copperline's agent platform

Copperline is a payments company in Toronto with 220 engineers. Most engineering work goes
through the Pi coding agent. Until this quarter every Pi session ran on one model at its highest
thinking level; the agent bill doubled in two quarters. The tooling team is piloting **pi-route**, a
routing plugin for Pi.

## People and owners

| Who | Role | Owns |
|---|---|---|
| Dana Okafor | VP of Engineering | Asked for the router; reads the weekly cost report |
| Tooling team (lead: Sam Reyes) | 4 engineers | Pi install, the pi-route plugin, the policy file, the Harbor eval runs |
| Priya Nair | Tooling, on call this week | First responder for router alerts and engineer complaints |
| Finance ops (Lena Brandt) | Cost owner | Provider invoices, the monthly cost reconciliation |
| Payments team (12 engineers) | Pi users | Code under `payments/`; heaviest Pi users |
| Platform security (Omar Haddad) | Reviewer | Approves policy changes that touch minimum tiers for `payments/` and `auth/` |

## What engineers do with Pi

- Bug fixes and small features in a Python/TypeScript monorepo (`payments/`, `auth/`, `ledger/`, `web/`).
- Typical session: 10–60 minutes, 20–80 LLM calls, prefix grows from about 6K tokens to 60–150K tokens.
- Long sessions (2–6 hours) happen on migrations; these are the ones that hit Pi's compaction.
- Pi runs inside a dev container per engineer. No permission prompts (Pi's design); the container has
  no production credentials. Pi extensions run with the container's full permissions.

## The plugin: pi-route

| Part | What it is | Where it lives |
|---|---|---|
| Policy file | `policy.yaml`, versioned (`version: 0.1`). Allowed models, cost ceiling per task, latency target, minimum tiers (`payments/`, `auth/` → strong only), context-fit rule (prefix over 100K tokens → strong only, because the cheap model's window is 128K), step-up, step-down and no-switch rules | Repo root of the plugin; changes need tooling + security review |
| Engine 1: `rules` | No LLM. Uses session signals: failed command, failing tests, same file edited 3+ times, 4 turns without a new passing test | `engines/rules.ts` |
| Engine 2: `jev` (or a hosted LLM classifier if Jev is unavailable) | Reads the task text and recent turns, suggests model + thinking level + confidence | `engines/hosted.ts` |
| Policy layer | Takes the engine's advice, applies floors and rules, decides. Floors are applied **after** the engine, so the engine can raise a tier but never lower it below a floor | `policy/apply.ts` |
| Switch-cost estimator | Before any model change: cost of the next call if we **stay** vs **switch**, from prefix size, cache warm/cold, an expected 2,500 output tokens (thinking included), and the price table | `cost/estimate.ts`, price table `cost/prices.yaml` |
| Usage reader | Turns each provider's usage block into one shape for the receipts | `cost/usage.ts` |
| Decision records | One JSONL line per decision: engine input/output, rule fired, stay/switch estimate, raw and normalised provider usage after the call, task outcome | `~/.pi/route/traces/<session>.jsonl` |
| `/route` command | Explains the last decisions in plain words | Pi slash command (`pi.registerCommand`) |
| Receipt | At task end: model mix, cost, cache hit rate, estimated cost if pinned to the strong model (labelled estimate) | Printed at end of task + saved next to the trace |
| Off switch | `/route off` → routing stops, Pi pinned to one model | Pi slash command |
| Sub-task runner | Hands a sub-task to a fresh context with a written spec (goal, files, failing test, constraints), routed separately | `subtask/run.ts` |

The plugin changes the model with `pi.setModel()` and the effort with `pi.setThinkingLevel()`, and listens to
Pi's `model_select` and `message_end` events (see `interim/SOURCES.md`).

## Model providers in the pool

| Model | Provider (company) | Role | Input $/MTok | Output $/MTok | Cached input | Cache write | Context window |
|---|---|---|---|---|---|---|---|
| Gemini 3.8 Flash | Google (Gemini API) | Strong (config A) | $0.75 | $3.75 (thinking billed as output) | $0.075 (0.1×) | none (implicit cache, no write premium) | 1M |
| gpt-oss-20b | NVIDIA (build.nvidia.com API; open-weight model by OpenAI) | Cheap (config B) | $0.17 | $0.36 | no discount assumed | none | 128K |

**Where the prices come from.** Gemini: Google's published paid-tier price. gpt-oss-20b: NVIDIA's free developer
API has no per-token price, so Copperline's price table uses Groq's published price for the same open-weight model
as the list price, and says so in `cost/prices.yaml`.

**Free tiers for evaluation, paid tiers for production.** The Harbor eval and tuning runs use only public
SWE-rebench repositories, so they run on the providers' free tiers (Google AI Studio free tier; NVIDIA developer
access, about 40 requests per minute). Receipts still price every call at the list prices above, so eval costs
are comparable with production. Production work on Copperline's own code uses Google's paid tier only, because
free-tier data is used to improve Google's products.

**The cheap model is not always cheap.** Gemini's output costs 10× gpt-oss-20b's, but a *warm* Gemini input token
($0.075) costs less than an uncached gpt-oss-20b input token ($0.17). On a call with a large prefix and little
output, staying on a warm Gemini can be cheaper than switching to gpt-oss-20b. The saving from the cheap model
comes from output and thinking tokens, and it disappears if every switch throws away Gemini's cache.

Google's price page announces Gemini 3.8 Flash doubling to $1.50 / $7.50 from 1 January 2027; Copperline's price
table is dated and must be updated then.

How the caches behave (see `interim/SOURCES.md`):

- **Google Gemini** (Gemini caching): implicit prefix caching, on by default, for prompts of at least
  4,096 tokens; no setup, no storage fee, no write premium; cached tokens billed 90% off. Hits are not
  guaranteed, and Google does not publish how long an implicit cache entry lives. In Copperline's own traces,
  Gemini cache hits drop to almost zero once a session has not called Gemini for about 5 minutes.
  Caches are per model: gpt-oss-20b cannot read Gemini's cache, and the reverse.
- **gpt-oss-20b on NVIDIA**: no documented prompt-cache discount. Every call pays the full input price.
- **Usage formats differ**:
  - Gemini reports `promptTokenCount` (the whole prompt, **cached part included**), `cachedContentTokenCount`
    (the cached part), `candidatesTokenCount` (the visible answer) and `thoughtsTokenCount` (thinking).
    Thinking is **not** inside `candidatesTokenCount`, but it is billed as output.
  - NVIDIA's API uses the OpenAI-compatible format: `prompt_tokens`, `completion_tokens`, where
    `completion_tokens` **already includes** the reasoning tokens.
  - Any code that adds up cost must convert each provider separately.

## Gateway

None. Pi calls each provider's API directly (`GEMINI_API_KEY`, `NVIDIA_API_KEY`). The cost of a call is known
only from the usage block the provider returns.

## CI, dashboards and traces

| Thing | What it shows | Owner |
|---|---|---|
| CI (GitHub Actions) | Tests on every PR made with Pi; the pass/fail a router decision is ultimately judged by | Platform |
| Cost dashboard (Grafana) | Daily spend per provider and per model from the **plugin's receipts**; cache hit rate per model; switches per session | Tooling |
| Provider consoles / invoices | Google Cloud billing (paid production project) and the AI Studio usage page; NVIDIA build.nvidia.com usage page | Finance ops |
| Decision traces (JSONL) | Every routing decision with stay/switch estimates and actual usage | Tooling |
| Pi session logs | Pi's own session file: messages, model per message, thinking level, compaction entries | Engineer's container; tooling can request it |
| Harbor eval runs | SWE-rebench runs of configurations A, B and Best, with run files | Tooling |

## Alerts

- **Estimate drift**: a call whose reported cost is more than 3× its pre-call estimate.
- **Receipt vs invoice**: monthly, Finance compares the sum of receipts for the paid Google project with Google's
  invoice; alert at >15% gap.
- **Task over ceiling**: a task's receipt passes the policy's cost ceiling ($3.00 per task).
