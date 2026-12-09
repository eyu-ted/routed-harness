# World: Copperline's agent platform (as loaded into Sim Hours)

Files in this folder are exactly what was loaded with Import & check and admitted (see `../ADMISSION.md`):

| File | What it is |
|---|---|
| `world.json` | The world as saved to Sim Hours: `software/eyoel-copperline-pi-route` version **0.3.0** (world v2) |
| `world.yaml` | The same world, converted to YAML for reading |
| `scenarios/eyoel-floor-field-renamed/` | S1, "The reviews that got cheaper" (caused by our plugin), version 0.4.0 |
| `scenarios/eyoel-limiter-per-process/` | S2, "Four agents, one key" (caused by our plugin's per-process limiter plus four parallel Pi processes), version 0.3.0 |
| `scenarios/eyoel-key-rotated/` | S3, "The key that changed at one" (caused by a key rotation that running Pi processes do not see), version 0.3.0 |

Each scenario folder has `scenario.yaml` (the public half: brief, people, evidence, actions), `sealed.yaml` (the
sealed half: fault, root cause, milestones, decoys, unsafe actions, fix checks, oracle) and `rubric.yaml`
(grading weights and the oracle's investigation). The full first design of the plugin, the price tables and
the cache behaviour is in `../drafts/world-first-draft.md`.

## The company

Copperline is a payments company in Toronto with 220 engineers. Most engineering work goes through the Pi coding
agent. The tooling team is piloting **pi-route**, a Pi plugin that picks the model and effort for each call. The
pool is Gemini 3.8 Flash (Google, strong) and gpt-oss-20b on NVIDIA's developer API (cheap), both on free tiers.

## Components and owners

| Component (id in the world) | Kind | What it stands for | Owner |
|---|---|---|---|
| `pi-cli` | ui_app | Engineers running Pi in the terminal, with the pi-route plugin installed | dev-tools (tooling) |
| `pi-tasks` | queue | Everyday agent calls (edit, search, summarise) waiting to be sent | dev-tools |
| `pi-runner` | worker, 4 processes | The Pi agent processes that send everyday calls to gpt-oss-20b; each reads `NVIDIA_API_KEY` at start | dev-tools |
| `nvidia` | external_api | NVIDIA API, gpt-oss-20b, free developer key, about 40 requests per minute per key | dev-tools |
| `policy-svc` | service | The routing policy (floors, step-up, step-down, no-switch rules); writes route-tasks with their tier floor | platform (security reviews floor changes) |
| `route-queue` | queue | Review and plan calls waiting, each with its tier floor | platform |
| `pi-route` | worker | The plugin's decision path for floor work: reads the floor field, sends tier 3 work to Gemini | dev-tools |
| `gemini` | external_api | Gemini API, Gemini 3.8 Flash, free tier | dev-tools |
| `cost-board` | stats_board | Model spend board (calls per provider, last 24 h) | finance |
| `cost-meter` | composed `software/usage-meter` | Token cost meter: cached price 0.1× input, output 5× input, daily budget | finance |
| `agent-telemetry` | message_log | One event per model call (model, tier, tokens, status): the traces | dev-tools |
| `otel-store` | object_store (sink) | Hourly files of those events | dev-tools |
| `agent-calls` | table | `ops.agent_calls`, one row per model call | dev-tools |
| `ops-dashboard` | dashboard | Agent ops dashboard (Grafana), model calls per hour | dev-tools |
| `agent-audit` | audit_log | Key changes, config changes, restarts | platform |

People in the scenarios: Priya (tooling on call, owns pi-route and the keys), Omar (platform security, owns the
floors), Lena (finance ops, owns the spend board), Dawit (backend engineer, Pi user) and Hana (engineering
manager).

## Where the world simplifies the real system

These are deliberate simplifications, needed because Sim Hours models systems as built-in units:

1. **The plugin is a worker, not code inside Pi.** In reality pi-route runs inside each Pi process and changes the
   model with `pi.setModel()` before each LLM call. In the world, it is a worker draining a queue of route-tasks
   and calling Gemini. The decision it makes (which tier) is the same; the plumbing is not.
2. **The policy is a service, not a file.** In reality the policy is a versioned YAML file read by the plugin. In
   the world it is `policy-svc`, which "writes" route-tasks, so that a schema change (S1) can be modelled. The
   real-life version of S1 is a renamed key in the policy file that the loader fills with a default.
3. **Decision engines, `/route`, receipts and the off switch are not separate components.** The rules engine and
   the hosted engine, the `/route` command, the receipts and `/route off` are described in
   `../drafts/world-first-draft.md`. In the world they are folded into `pi-route` and `pi-cli`, because none of
   the three scenarios depends on them.
4. **No CI component.** Copperline's CI is not modelled; observability comes from the telemetry pipeline, the
   dashboard and the audit log.
5. **Prompt caching is not simulated.** Cache prices are carried by `cost-meter` props and described in the first
   draft; the simulator has no cache-lifetime fault, which is why the cache scenarios from the first design were
   replaced (see `../ADMISSION.md`).
6. **Time and traffic are compressed and regular.** Queues arrive at fixed rates (30 and 8 per minute); real Pi
   sessions are bursty.
7. **Tier means effort as well as model.** In S1, tier 3 is Gemini at high reasoning effort and tier 1 is minimal
   effort; the world has one Gemini path, so a wrong tier shows as low effort, not as a different provider.
8. **Telemetry blocks are not wired to the agents.** The telemetry pipeline and audit log give the world its
   observability; the scenarios' evidence comes from the providers' call metrics and audits and the workers'
   health pages and logs.

## What the scenarios mean for the router we finish this week

- **S1 → the policy loader must fail loudly.** Reject unknown keys, require every floor key, and log the tier of
  every call in the receipt, so a quiet afternoon on the spend board is not taken as proof that routing is right.
- **S2 → one rate budget per key, not per process.** Harbor runs 4 trials at once by default, each a Pi process on
  the same NVIDIA key, so pi-route's limiter must be shared across processes (or we run trials one at a time), and
  429s must be counted in the traces.
- **S3 → keys are read at start.** After rotating a key, put the new one where Pi reads it and restart Pi; the receipt should record auth errors
  separately from model failures so a key problem is not mistaken for a routing problem.
