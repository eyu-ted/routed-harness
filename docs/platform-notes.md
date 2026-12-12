# Platform notes (Phase 0)

Facts about the platform we build on. Each one says where it came from. **Read** means we read it in the
docs or source of the pinned version; **Tested** means we ran it ourselves. Only tested facts may go
into `DESIGN.md` as "tested".

## Pinned versions

| What | Version | Source |
|---|---|---|
| Pi | `@earendil-works/pi-coding-agent@1.8.0` (released 3 Dec 2026, latest on 9 Dec 2026) | npm registry, read 9 Dec 2026 |
| Node for Pi | ≥ 22.19.0 (`engines` in Pi's package.json) | Pi 1.8.0 package.json |
| Harbor | `harbor==0.28.0` (released 3 Dec 2026; newer builds are `.dev` pre-releases) | PyPI, read 9 Dec 2026 |
| Harbor agent adapter | Harbor's built-in `pi` agent (`harbor/agents/installed/pi.py`), extended by our subclass | Harbor 0.28.0 wheel |

## Pi 1.8.0: what we read (docs inside the package, `docs/`)

### Two ways to change model

1. **`pi.setModel(model)` + `pi.setThinkingLevel(level)`** (`extensions.md`). These change the session
   model and are recorded in the session history.
2. **Virtual models: `pi.registerVirtualModel({ route })`** (`virtual-models.md`). `route(request, ctx)`
   "runs before every request made with the virtual model" and returns `{ model, thinkingLevel }`.
   - Each assistant message records the physical `provider`, `model` and `thinkingLevel` that answered.
   - `request.reason` is one of:
     - `user`: the first request after a user message;
     - `continuation`: after tool results;
     - `retry`;
     - `direct`: outside the agent loop, e.g. a compaction summary.
   - `request.previous` is the model of the last successful response.
   - `route()` can keep JSON `state` on the session branch; the state survives compaction.
   - The docs say: "Returning `previous` for `continuation` … keeps prompt caches and thinking signatures
     valid. Switching models between turns is allowed but loses the prompt cache."
   - Pi ships an example router, `examples/extensions/jev-router.ts`.

→ **Decision:** level 1 routing uses a virtual model, `pi-route/auto`. `/route off` switches the session
to one physical model with `pi.setModel`. We still run the brief's test of whether a change takes effect
at the next call (step 0.5), for both methods.

### Events we will use (`extensions.md`, "Lifecycle Overview")

- Each turn is one model request plus the tool calls in its response:
  `turn_start` → `context` → `before_provider_request` → `after_provider_response` → `message_end` →
  tools → `turn_end`.
- Tool events: `tool_execution_start`, `tool_call`, `tool_result`, `tool_execution_end` (`isError`,
  `durationMs`). These feed the signals.
- `after_provider_response` reports the HTTP status (429 and so on) and headers.
- Compaction: `session_before_compact` / `session_compact` (`reason`: manual | threshold | overflow).
  This is our "cache reset" marker.
- `model_select`, `thinking_level_select`: fired when the model or effort changes.
- `cache_warming_decision`: Pi's own idle cache-refresh logic, which carries Pi's warm and miss cost
  estimates.
- `agent_settled`: the final idle point. This is where the receipt is written.
- `pi.registerCommand("route", …)` for `/route`.
- `pi.appendUsage({kind:"subagent", …})` adds a child's usage to the parent's totals.

### Usage fields (`session-format.md`, `message-types.md`)

- Each assistant message carries
  `usage: { input, output, cacheRead, cacheWrite, totalTokens, cost: { input, output, cacheRead, cacheWrite, total } }`.
- So the "reported usage" for the trace is `cacheRead` (cached) and `input` (uncached), per call.
- **[to test in 0.6]** Whether each provider actually fills `cacheRead`.

### Compaction (`compaction.md`)

- "Summarization requests disable prompt-cache writes", and the summary replaces old history. So the
  prefix changes, and the next call starts with a cold cache.

### Context hooks we must NOT use outside sub-tasks

- `context`, `context_with_system` and `before_provider_request` can all rewrite what is sent. We do not
  register any of them (brief requirement 5; rubric "Context integrity").

### Sub-agents

- `examples/extensions/subagent/` (`index.ts`, 1,258 lines) runs each sub-agent as a separate `pi`
  process with its own context, and reports turns, tokens and cost. Our `delegate` tool starts from it
  (credited in the README).

### Models in Pi's built-in catalog (`dist/`, catalog chunk)

| Model | Provider in Pi | Pi catalog price, USD per 1M tokens (input / output / cache read / cache write) | Notes |
|---|---|---|---|
| `gemini-3.8-flash` | `google` (key `GEMINI_API_KEY`) | 0.75 / 3.75 / 0.075 / 0 | reasoning; thinking levels low, medium, high; 1,048,576-token context |
| `gpt-oss-20b` | **not in Pi's `nvidia` list** | – | Pi's NVIDIA entries are all priced 0 and set `supportsReasoningEffort: false` |
| `openai/gpt-oss-20b` | `groq`, `openrouter` | 0.17 / 0.36 / 0.09 / 0 | public list price for the same model |
| `openai/gpt-oss-20b` | `huggingface` | 0.018 / 0.09 / 0.009 / 0 | a cheaper public price |

→ **Consequences**
- We add `openai/gpt-oss-20b` to the `nvidia` provider through Pi's `models.json` (`docs/models-configuration.md`).
- Its list price is borrowed from Groq/OpenRouter and labelled as a stand-in.
- Whether NVIDIA accepts `reasoning_effort` for it is **[to test in 0.4]**.
- Price ratio, Gemini vs. the gpt-oss stand-in: input 0.75 / 0.17 = 4.4×, output 3.75 / 0.36 = 10.4×.
  So the brief's "at least 3×" rule holds. **[cite the provider price pages too, 0.8]**

### Decision models (`models.md`, "Use decision models")

- Pi can call Jev (TypeSafe's decision model) through `ctx.modelRegistry.classify()`.
- One listed id is `jev-1.13-free` on the `opencode` provider (key `OPENCODE_API_KEY`).
- If we can get that key, our second engine can be **real Jev**, as the brief suggests. If not, it is a
  gpt-oss-20b judge. **[decision for the user]**

## Harbor 0.28.0: what we read (`harbor/agents/installed/pi.py`, `harbor/cli/jobs.py`)

- **Install:** `npm install -g --ignore-scripts @earendil-works/pi-coding-agent@<version>` inside the task
  container (Node via nvm). The version comes from the agent's version setting.
- **Run:**
  `pi --print --mode json --session-dir <logs>/pi/sessions --provider P --model M [--extension …] [--thinking L]`,
  with the task text piped through stdin.
- **Extensions:** the built-in agent only adds its own (MCP adapter, max-turns). → Our adapter subclasses
  `Pi` to:
  - copy pi-route into the container;
  - write `models.json`;
  - add `--extension <pi-route>`;
  - select `--provider pi-route --model auto`.
- **Usage accounting:** Harbor reads Pi's session JSONL and sums `input`, `cacheRead`, `cacheWrite`,
  `output` and `cost.total` per call into `trajectory.json`. These are the provider-reported numbers our
  RESULTS figures come from.
- **CLI options we need:**
  - `--agent-import-path` (our subclass);
  - `--ae/--agent-env` or `--env-file` (keys);
  - `--include-task-name` (task ids);
  - `--n-concurrent` (set to 1, our S2 prediction);
  - `--dataset`, `--model`, `--effort`, `--jobs-dir`.

## Tested on 10 Dec 2026 (raw HTTP with curl, then Pi in the dev container)

| # | What we ran | Result |
|---|---|---|
| T1 | `docker info` | Docker Desktop 29.8.2, 8 GB memory, 12 CPUs. Works. |
| T2 | `docker build docker/` then `pi --version` in the container | `1.8.0`. Pi runs only in the container. |
| T3 | `GET /v1beta/models` with `GEMINI_API_KEY` | Key accepted; `models/gemini-3.8-flash` is listed. |
| T4 | `generateContent` on `gemini-3.8-flash` (5 tries over ~1 min) | **HTTP 503 "This model is currently experiencing high demand"** every time. The same key on `gemini-3.5-flash-lite` returned HTTP 200 "pong", so the key works and the 503 is Google capacity. |
| T5 | `GET /v1/models` with `NVIDIA_API_KEY` | Key accepted; **no `gpt-oss` model is listed.** |
| T6 | `chat/completions` with `openai/gpt-oss-20b` on NVIDIA | **HTTP 410 Gone: "reached its end of life on 2026-11-18T08:00:00Z"**. (`gpt-oss-120b`: retired 2026-09-03.) **Our planned cheap model no longer exists on NVIDIA.** |
| T7 | One tool-calling prompt (`read_file`) with `reasoning_effort: low` to six NVIDIA models | All returned a correct tool call. Latency and usage below. |

T7 detail (one call each, so latency is a single sample, not a measurement):

| NVIDIA model | Latency | `cached_tokens` reported | `reasoning_tokens` reported | In Pi 1.8.0's `nvidia` catalog | Public list price (in Pi's catalog) |
|---|---|---|---|---|---|
| `nvidia/nemotron-3.5-lightning-30b-a3b` | 1.0 s | yes (0) | yes (29) | yes | OpenRouter: $0.05 in / $0.16 out / $0.01 cache read |
| `thinkingmachines/inkling-2-mini` | 0.9 s | yes (0) | yes (53) | yes | Fireworks: $0.15 / $0.50 / $0.015 |
| `poolside/laguna-xs-2.1` | 0.9 s | yes (**80**) | yes (0) | yes | none found |
| `nvidia/nemotron-3.5-bolt-e4b` | 0.6 s | yes (0) | yes (0) | yes | none found |
| `minimaxai/minimax-m3.1-flash` | 70 s | yes (128) | yes (0) | yes | – (too slow) |
| `z-ai/glm-5.3-flash` | 259 s | yes (0) | yes (0) | – | – (too slow) |

NVIDIA's usage block is OpenAI-style: `prompt_tokens_details.cached_tokens` and
`completion_tokens_details.reasoning_tokens`. So NVIDIA *does* report a cached-token field (to confirm
with a repeated long prompt in 0.6).

**Decisions (user, 10 Dec 2026), final pool:**
- **Cheap (B): `nvidia/nemotron-3.5-lightning-30b-a3b` on NVIDIA**, replacing gpt-oss-20b (retired 18 Nov, T6).
- **Strong (A): `gemini-3.5-flash-lite` on Google**, replacing gemini-3.8-flash (free tier 20 requests/day; see
  "Google free-tier limits" below). The user declined paying for a key: the tutors' sheet says "you must spend $0".
- `PREDICTIONS.md` and `interim/` (frozen at the interim) still name the old pool; the change and its evidence go
  in DESIGN.md and KNOWN_GAPS.md. The three interim scenarios do not depend on either retired model.

### Pi runs in the dev container (`docker/probes/`, session files in `docs/probes/`)

| # | Probe | Result |
|---|---|---|
| T8 | `smoke.sh nvidia nemotron-3.5-lightning` (fix a bug, run a test) | **Passed.** 5 calls, 8 s, tools bash → read → edit → bash; test prints OK. First request only 1,560 tokens (empty repo). Calls 4–5 reported `cacheRead` 2,112. |
| T9 | `cache.sh` on Nemotron, run 1 (25.7K-token prompt; **session file overwritten by T10**, numbers from the console output only) | call 1 cacheRead 0 · call 2 cacheRead 25,344 (98%) · call 3 with **thinking medium→high** cacheRead 25,344 |
| T10 | `cache.sh` on Nemotron, run 2 (**38,005-token first request**, above Pi's ~33K; file `cache-nvidia-nvidia_nemotron-3.5-lightning-30b-a3b.session.jsonl`) | **Passed.** call 1 cacheRead 0 · call 2 cacheRead 35,904 (94%) · call 3 thinking→high cacheRead 38,016. `cacheWrite` always 0. |
| T11 | `smoke.sh google gemini-3.8-flash` | **Failed: 4 × HTTP 503.** Pi retried 4 times, then **`pi --print` exited 0** although no call succeeded. Runners must check `stopReason: "error"`, not the exit code. |
| T12 | Gemini Interactions API, 3.8 Flash and 4 Hydrogen | 503 as well. |
| T13 | `gemini_watch.sh` (every 2–3 min) | Every call 503 for both models from 10:05 to 10:17 UTC and still running (`docs/probes/gemini-availability.log`). |

→ ~~Tested: on NVIDIA, changing reasoning effort keeps the prompt cache (T9, T10).~~ **Withdrawn 10 Dec (see T19):**
Pi's built-in entry for Nemotron has `compat.supportsReasoningEffort: false`, so in T9/T10 Pi sent **no**
`reasoning_effort` at all. Calls 2 and 3 were the same kind of request, so they could not show anything about effort.

### 0.5 Next-call test (tested 10 Dec 2026, `docker/probes/nextcall.ts` + `nextcall.sh`)

Task: the smoke bug-fix (6 calls). The test extension starts on A = Nemotron 3.5 Lightning and switches to
B = Laguna XS 2.1 (both NVIDIA, because Gemini was down; to repeat across providers when Gemini is back).
We read which physical model served each call from the assistant messages in Pi's session JSONL
(`docs/probes/nextcall-<mode>.nvidia-to-nvidia.session.jsonl`) and from the extension's own log
(`nextcall-<mode>.nvidia-to-nvidia.jsonl`). These files are from a re-run on 10 Dec ~11:30 UTC with the same result:
the first runs' files were overwritten by later runs (a probe-script bug, fixed: file names now include the direction).

| Mode | Switch made | Call 1 served by | Call 2 served by | Calls 3–6 |
|---|---|---|---|---|
| `pi.setModel` in `tool_call` | while call 1's tool was running (mid-turn) | Nemotron | **Laguna** | Laguna |
| `pi.setModel` in `turn_end` (turn 0) | after call 1's tools, before call 2 | Nemotron | **Laguna** | Laguna |
| virtual model `probe/auto`, `route()` | before call 2 (`reason: continuation`, `previous` = Nemotron) | Nemotron | **Laguna** | Laguna |

→ **Tested: a model change made during an agent run takes effect at the very next LLM call**, with all three
methods (Pi 1.8.0). Also seen:
- **The switch cost shows in the usage.** Call 2 on the new model reported `cacheRead` 0 (the whole ~1.5K prefix
  uncached); calls 3+ warmed the new model's own cache (1,520 → 1,760).
- With `pi.setModel`, the session JSONL gets a `model_change` entry at the switch. With a virtual model it gets
  **none** (the selection stays `probe/auto`); the switch is visible only in each assistant message's
  `provider`/`model`. → `analyze.py` must count switches from assistant messages.
- `ctx.modelRegistry.find()` only finds models in Pi's catalog for that provider (Inkling 2 Mini is not in
  Pi's `nvidia` list, so `setModel` got nothing and returned false).

### 0.5b Next-call test across providers (10 Dec 2026)

| Run | Direction | Result |
|---|---|---|
| `nextcall.sh setmodel-toolcall` and `virtual` | Nemotron → Gemini Flash Lite after call 1 | Call 2 **was** sent to Gemini (switch at the next call), but Gemini answered **HTTP 400 "Function call is missing a thought_signature in functionCall parts … function call `default_api:bash`"**. The run stopped. (`nextcall-*.nvidia-to-google.session.jsonl`) |
| `nextcall.sh setmodel-toolcall` | Gemini Flash Lite → Nemotron after call 1 | **Works.** Call 2 served by Nemotron, task finished, test OK. (`nextcall-setmodel-toolcall.google-to-nvidia.session.jsonl`) |
| `turnboundary.sh` | Nemotron fixes the bug (5 calls), then a **new user message** on Gemini (`--continue`) | **Works.** Gemini ran the test and answered. (`turnboundary-nvidia-to-google.session.jsonl`) |

→ **Tested: the next-call result holds across providers too, but Nemotron → Gemini fails inside one user turn
once Nemotron has made tool calls.** Pi deletes another model's `thoughtSignature` when it replays history
(`!isSameModel` in Pi's message transform, `dist/bundle/chunks/chunk-SSLDNFEJ.js`), and Gemini 3.x validates
signatures for every function call of the current turn. A new user message starts a new turn, so the check
passes. A Harbor task is one user turn. Consequences for the design: `docs/ARCHITECTURE.md` section (5).

### 0.5c A turn boundary inside one task (11 Dec 2026, Phase 5; `docker/probes/phase5.sh`)

Found while testing a one-time note about the delegate tool. An extension message sent with
`pi.sendMessage({customType, content, display: true}, {deliverAs: "steer"})` is stored in the session as a
`custom_message` entry, and Pi passes it to the model (and to the virtual model's `route()`) as a **user** message.
So it ends the turn, exactly like the second prompt in `turnboundary.sh` above:

| Run | Before the note | After the note |
|---|---|---|
| `phase5-first/dl2` (note about delegate, test policy `after_calls: 1`) | call 7: Nemotron, `other_provider_tool_calls_this_turn` = [Nemotron] (XP-1) | call 8: router chose Gemini, **Gemini answered** (tool call `delegate`; refused by DL-1, then Gemini fixed `payments/fee.py` itself; tests: all passed) |
| `phase5-first/lp1` (default `after_calls: 8`) | calls 7-14: Nemotron, XP-1 | calls 15-22: Gemini answered (some 503s, retried) |
| `phase5/hb1`, policy 1.2.0 (the HB-1 rule, test policy `after_calls: 1`) | call 7: Nemotron, XP-1 | call 8: Gemini answered; read, edit of `payments/fee.py`, tests: all passed |
| `phase5/hb1`, policy 1.3.0 (same check, rerun) | call 7: Nemotron, XP-1 | call 8: `HB-1` fired, Gemini answered; then two Gemini 503s → FB-1 back to Nemotron → FL-1 blocked its edit of `payments/fee.py` → Nemotron called `delegate` → a Gemini child fixed it in 8 calls; tests: all passed |

→ **Tested 4 of 4: after a user-role message, Gemini accepts a history that holds Nemotron's earlier tool calls.**
Policy 1.3.0 uses this on purpose as **HB-1** ("hand back"): once per task, after 8 routed calls in which the rules
wanted the strong model but XP-1 kept it out. The note is appended and visible; nothing is rewritten. What it costs:
one message in the context, and Gemini's cache is cold at the switch (priced, `estimate.kind = cache_lost`).

### Gemini outage and fallback probes (10 Dec 2026)

- `gemini_watch.sh` log: 22 checks 10:05–10:32 UTC. Both models 503 throughout; **gemini-3.8-flash turned
  to 429 from ~10:20** (5 times). The 429 body was not captured. The watcher itself spends requests, so it was
  stopped; the next single call (10:35) was 503 again.
- **T14** `smoke.sh nvidia moonshotai/kimi-k3.1-pro` (possible strong model on NVIDIA): **passed** (test OK) but
  slow, 114 s; 2 of 6 calls got NVIDIA **503 "Overloaded" (queue max_wait_ms 15000)**, and Pi's retry recovered.
- Catalog prices (Pi 1.8.0): Kimi K3.1 Pro $2 / $10 (Moonshot); Nemotron 3 Ultra $0.60 / $2.40 (Fireworks);
  Gemini 3.5 Flash Lite $0.30 / $2.50 (Google; it answered 200 on 10 Dec).

### Google free-tier limits, from the AI Studio dashboard (screenshots: `docs/probes/aistudio-2026-12-10/`)

Project "Default Gemini Project", free tier, read by the user on 10 Dec 2026:

| Model | RPM | TPM | RPD | Used (peak, 28 days) |
|---|---|---|---|---|
| Gemini 3.8 Flash | 5 | 250K | **20** | 22 / 20 → blocked |
| Gemini 4 Hydrogen | 5 | 250K | **20** | 17 / 20 |
| Gemini 3.5 Flash Lite | 15 | 250K | **500** | 1 / 500 |

- **20 requests/day makes Gemini 3.8 Flash and 4 Hydrogen unusable as configuration A** (one SWE task ≈ 50–150 calls).
- **Finding (Ownership):** the 22 requests counted against 3.8 Flash on 10 Dec were almost all our **503
  "high demand" failures** (usage chart: ~50 requests that day, success rate near 0%; errors chart: mostly 503). The
  429 began after ~20 failed attempts (`gemini-availability.log`, 10:20 UTC). So failed 503 requests still use
  the free daily quota. Google's rate-limit page does not say this. → Retrying 503s blindly burns the day's quota.
- Daily quotas reset at midnight Pacific (08:00 UTC).

### Gemini 3.5 Flash Lite through Pi (10 Dec 2026)

| # | Probe | Result |
|---|---|---|
| T15 | `smoke.sh google gemini-3.5-flash-lite` | **Passed** (test OK), 7 calls incl. 1 × 503 that Pi retried. No `cacheRead` (prompts < 4,096 tokens, Google's minimum). |
| T16 | `cache.sh`, run 1 (42,614-token first request) | call 1 cacheRead 0 · call 2 cacheRead **40,956** (95%) · call 3 thinking **medium→high: cacheRead 0, input 43,099** |
| T17 | `cache.sh`, run 2, right after run 1 | call 1 0 · call 2 cacheRead 40,967 · call 3 **429: input tokens per minute** (`GenerateContentInputTokensPerModelPerMinute-FreeTier`, quotaValue 250000, retryDelay 50s). Run 1 + run 2 sent ~257K input tokens inside one minute, cached tokens included. |

| T18 | `cache.sh`, run 3 (after the minute passed) | call 1 0 · call 2 cacheRead **38,929** · call 3 thinking medium→high: **cacheRead 0, input 43,082** |

### Correction: Nemotron effort (tested 10 Dec 2026, Phase 2; `docker/probes/effort.sh` + `payloadlog.ts`)

`payloadlog.ts` is a read-only probe extension: it logs the request Pi is about to send and changes nothing.
Same ~38K-token prompt, one session, thinking low → low → high → low.

| # | Setup | What Pi sent | Usage per call (input / cacheRead) |
|---|---|---|---|
| T19 | Pi as shipped (`effort-off.*`) | **no `reasoning_effort` on any call**, whatever `--thinking` said | 38,001/0 · 2,113/35,904 · 26/38,016 · 51/38,016 |
| T20 | `models.json` override `compat.supportsReasoningEffort: true` (`effort-on.*`) | `reasoning_effort` low, low, **high**, low | 37,999/0 · 2,111/35,904 · **2,136/35,904** · 49/38,016 |

→ **Finding (replaces T9/T10's claim):** Pi only sends effort to Nemotron with the override. With it, **the cache survives
an effort change on NVIDIA** (T20 call 3 at high still read 35,904 cached tokens, and call 4 back at low read 38,016).
Thinking length went 662 → 1,206 characters from low to high on this tiny question, so the setting reaches the model.
→ The override is part of the pi-route install (`plugin/models.json`, see README). Without it, tier 1 and tier 2 would
be the same request.

→ **Finding (tested twice, T16 + T18): on Gemini 3.5 Flash Lite, changing reasoning effort loses the prompt cache; on NVIDIA
Nemotron it keeps it (T20, with the models.json override; T9/T10 did not test this, see the correction below).** So "change effort instead of model" saves the cache on one provider and not the other.
→ **The 250K TPM limit counts all input tokens, cached ones too** (inferred from T17's arithmetic). With a 60K-token
prefix that is ~4 calls/minute on Gemini.

NVIDIA's responses carry no rate-limit headers (checked 10 Dec), so its limit can only be read on build.nvidia.com
or measured.

### Gemini 3.5 Flash Lite errors during the Phase 2-3 sessions (10 Dec 2026, `docs/probes/phase2/`, `phase3/`)

Flash Lite also returns 503 "high demand" now and then.
- **Saved sessions:** 4 of 21 Gemini requests failed (19%). Phase 2 run B: 1 of 4. Phase 3 main: 1 of 3. Phase 3
  child: 2 of 8.
- **Two earlier Phase 3 runs** (files overwritten, console output only) failed 4 more times.
- **Every failure inside a delegated child was recovered by Pi's own retry** on the next attempt (there is no routing
  in a child).
- **In the routed sessions, the first version of FB-1 moved to Nemotron at the first failure.** XP-1 then kept Gemini
  out for the rest of the task; in phase2 run B the payments edit stayed blocked.

**Change (policy 1.1.0):** FB-1 now retries the strong model once and falls back only after 2 failures in a row
(`after_failures: 2`). Confirmed in `phase3/`: the Gemini 503 on main call 1 was retried on Gemini (trace: `reason: retry`, no rule fired), which answered,
and the task went on to the normal DN-1 handover.

Also seen: a delegated child's 503s show up as `stopReason: "error"` messages with zero usage; the receipt leaves
them out of the call count and the cost, while `delegate_end.calls` counts attempts.

## Harbor 0.28.0 (tested)

- Installed in `.venv` (host). `harbor.exe` is blocked by Windows ("Permission denied"); run it as
  `python -c "from harbor.cli.main import app; app()" …`. (Phase 4: wrap this in `scripts/run.sh`.)
- `harbor agent list` shows the built-in `pi` agent.
- Dataset: **`swe-rebench/swe-rebench-leaderboard`** @ `sha256:ebe7444e313a…`, **860 tasks**, Python, prebuilt
  images. Ids look like `swe-rebench/spulec__freezegun-582`. Full list: `practice/swe-rebench-leaderboard.tasks.json`.
  (Also in the registry: `ibragim-badertdinov/swe-rebench-07-2026`, 111 multi-language tasks.)

## Harbor 0.28.0 in Phase 4 (tested 10 Dec 2026)

- **Keys:** for `google/...` and `nvidia/...` models Harbor's `Pi` agent resolves no key env at all
  (`model_connection.env` is empty; checked in Python). So stock Harbor + Pi would run with no key. Our adapter
  (`harbor/pi_route_agent.py`) adds `GEMINI_API_KEY`/`NVIDIA_API_KEY` from the Harbor process to the one
  `pi --print` exec. Harbor keeps the provider name `google` as given (its own alias `google` → `gemini` is not
  passed to Pi). The plan above (`--extension`, custom `--provider`) was not needed: `pi install` of the plugin
  folder plus model `pi-route/auto` is enough.
- **Task names** need the dataset prefix: `-i swe-rebench/<id>`; a bare id matches nothing.
- **`pi-route/auto`** makes Harbor's credential preflight unable to pick a key ("No API key selected"), so
  `best.yaml` sets `skip_credential_checks: true`; the adapter checks both keys itself.
- **Task container:** each SWE-rebench task has its own image (`swerebench/sweb.eval.x86_64.<repo>-<n>`),
  1.25-2.2 GB compressed (Docker Hub sizes for 7 tasks). Task limits: agent 3,000 s, verifier 3,000 s,
  build 1,800 s, 1 CPU, 8 GB memory. Docker Desktop here has 8.18 GB in total.
- **First practice run failed on the download, not on Pi:** `EnvironmentStartTimeoutError: Environment start
  timed out after 1800.0 seconds` for `spulec__freezegun-582` (B). Our link pulled the 1.33 GB image at
  ~0.6 MB/s, so the 30-min build limit ran out before the agent started (no LLM calls were made).
  Evidence: `practice/jobs/B-practice-1/`. Fix: `scripts/prefetch.sh <ids>` pulls every task image before the
  runs, and `run.sh` gives the build 3x the time. **For Friday: prefetch the held-out images first** - about
  30 min per task on this link - so download time stays out of the wall-clock figures and the quota window.
- **Agent setup timed out (run 1b):** `Agent setup timed out after 360.0 seconds`. Harbor's `Pi.install()`
  downloads nvm, Node 22 and Pi from the internet in every task container. Fix: `docker/pi-runtime/build.sh`
  packs Node 22.24.0 + Pi 1.8.0 from our dev image into `.cache/pi-runtime-node22.24.0-pi1.8.0.tgz` (76 MB,
  git-ignored), and `PiKeys.install()` uploads and unpacks it (about 2 s), then checks `pi --version`.
  Same Pi version, no network. Falls back to Harbor's install if the tarball is missing.
- **Network errors while building:** the task Dockerfile downloads `uv` from GitHub; one build failed on that,
  one `docker pull` failed with `short read: unexpected EOF`. `prefetch.sh` retries a pull 3 times.
- **Windows encoding crash:** Harbor read the task instruction with the Windows default code page
  (`UnicodeDecodeError: 'charmap' codec`) for `boxed__mutmut-363`. Fix: `run.sh` sets `PYTHONUTF8=1`.
- **Logs appear only at the end on Windows:** Harbor copies `/logs` out when a trial ends, so during a run the
  Pi session is visible only with `docker exec <container> ls /logs/agent/pi/sessions`.
- **Harbor's token counts match Pi's sessions exactly** (freezegun, B): `n_input_tokens` 296,099 =
  40,547 uncached + 255,552 cached; output 6,244. So `analyze.py` can trust either source.
- **A timed-out task can still pass:** the verifier runs on the final repo state after `AgentTimeoutError`.
  `tox-dev__sphinx-autodoc-typehints-607` (B) passed with reward 1.0 after 3,000 s.

- **Pi ends the session on Gemini's per-minute 429 (found 11 Dec 2026):** the first A practice run stopped both
  tasks part-way (`practice/jobs/_failed-A-practice-12-429/`). Gemini's free tier answers a per-minute overrun
  with HTTP 429 "You exceeded your current quota ... Quota exceeded for metric ... per minute", and Pi 1.8.0's
  `NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN` contains "quota exceeded", so Pi treats it like a used-up monthly
  balance: no retry, session over (the 503 "high demand" errors are retried; this is not). The same would end
  Best's Gemini plan stage and every delegate child. **Fix, the same for A, B and Best:** `harbor/gemini-proxy.mjs`,
  a small Node proxy started next to Pi in the task container; `~/.pi/agent/models.json` sets only
  `providers.google.baseUrl` to it (Pi's documented way to put a built-in provider behind a proxy; models and
  auth unchanged). It starts at most 14 requests per 60 s, and on a per-minute 429 it waits the delay Gemini
  asks for and sends the same request again; a per-day 429 goes back to Pi unchanged. It never changes a
  request or response body. Tested against the real API: a burst of 20 requests got 5 per-minute 429s, all
  were resent, all 20 ended HTTP 200. In the rerun of A every 429 was for **input tokens per minute**
  (`generate_content_free_tier_input_token_count`, limit 250K), not requests. Each wait is logged in the
  trial's `agent/gemini-proxy.jsonl`. Cost: proxy waits are inside the wall-clock figures.
  **The first proxy version crashed** in the A sphinx run (`practice/jobs/_failed-A-practice-sphinx-proxycrash/`):
  a Gemini stream broke mid-response (`terminated: other side closed`), the stream error was unhandled, the
  Node process died, and every later call failed with `ECONNREFUSED 127.0.0.1:8787`. Fixed: a stream error
  now ends only that response (logged as `stream_error`), unexpected exceptions are logged not fatal, and the
  adapter runs the proxy in a restart loop (an exit is logged as `exited`). Checked offline with a fake
  upstream that cuts its stream, and by killing the proxy: the next request was served each time.

- **The agent printed both API keys (security, 11 Dec 2026):** in A's freezegun run Gemini ran `env` in the task
  container. The output held `GEMINI_API_KEY` and `NVIDIA_API_KEY`, so both went into Pi's session, `pi.txt` and
  `trajectory.json`, and were sent to Google as part of the conversation (the NVIDIA key too). Harbor redacts
  keys only in its own log. Nothing was committed: `scripts/redact_keys.py` replaced the values in those three
  files, and `run.sh` now runs it after every job. Prevention: the adapter sets Pi's `shellCommandPrefix` to
  `unset GEMINI_API_KEY NVIDIA_API_KEY`, which Pi runs before every bash-tool command. Tested: asked to run
  `env | grep -c _API_KEY`, the agent's shell printed `0` while Pi's own call still worked. Remaining gap: an
  agent running as root could still read Pi's process environment under `/proc`. Recommendation to the owner:
  rotate both keys after the runs.

### A Gemini request that never answered (held-out job A-copier, 11 Dec 2026)

In `heldout/jobs/A-copier-org__copier-2646` Gemini fixed the bug by 12:04:42 (tests ran, `git status`). The next
request went through the proxy's per-minute retry (two 429s on input tokens per minute) and its third attempt, at
about 12:06, got **no response at all**: no headers, no error. The proxy log ends there, and Pi's session ends with
`turn_start`. Neither the proxy nor Pi had a time limit, so the run sat idle until Harbor's agent limit
(`agent_execution` 4,431 s, `AgentTimeoutError`). The verifier still ran and the task **passed** (reward 1.0).
→ **Fix (harness, not policy):** the proxy now aborts an upstream that sends no headers within 120 s and sends the
request again (same retry budget; a 504 with a clear message when the budget is used up), and cuts off a response that
stalls for 180 s. Tests: `harbor/tests/gemini-proxy-timeout.test.mjs` (a fake upstream that hangs, never answers, or
stalls). The fix applies from the third A task on (each trial copies the proxy when it starts): A-copier and A-pyinfra
ran without it, A-ytmusicapi was already running. Consequence for RESULTS.md: A-copier's wall-clock includes about
63 minutes of waiting for a request that never answered.

### NVIDIA without a proxy (first held-out B run, 11 Dec 2026, 14:26-17:40 UTC)

All five B tasks failed on infrastructure, not on the code (jobs kept as `heldout/jobs/_infra-B-*`):
NVIDIA `429 Too Many Requests` ended three sessions (Pi gives up after its own retries), one request hung for
2 h 45 min, and one task lost the network (`getaddrinfo ENOTFOUND integrate.api.nvidia.com`). A test from the host at
17:36 got a 429 on 2 of 3 single requests, so the endpoint was congested, not our process.
-> **Fix (harness, not policy):** the same proxy now also runs in front of NVIDIA (port 8788, upstream
`https://integrate.api.nvidia.com`, 35 requests per minute; `models.json` sets `providers.nvidia.baseUrl`). Any 429
without a per-day marker is waited out (Retry-After, else 10 s doubling to 60 s) and resent; fetch errors are
resent up to 6 times (5 s doubling); the 120 s / 180 s time limits apply. 503s still go to Pi, as for Gemini.
Tests: 7/7 in `harbor/tests/`. Live: Pi in the dev container answered through it; in the rerun trial the proxy logged
`retry_429` waits of 10 s and 20 s and the requests then succeeded.
**Rerun B, copier:** 66 `retry_429`, 40 `recovered`, 5 `upstream_error_retry`; Pi saw 0 failed calls in 94, but
the waits used up the 50-minute agent limit (`AgentTimeoutError`, reward 0). With the proxy, congestion turns into
time instead of errors.

### The proxy took a port the task needed (held-out B-hermes, 11 Dec 2026)

hermes-webui serves on 8787 and starts a test server on 8788 (`HERMES_WEBUI_TEST_PORT`). Those were our proxy ports,
and the proxies keep running after Pi exits, into the verifier. B-hermes' verifier: 8 errors, "Test server on port
8788 did not start within 20s". A scan of all held-out sessions found no other task using either port.
-> The proxies now listen on 47187 (Gemini) and 47188 (NVIDIA); B-hermes was rerun (`heldout/NOTES.md`).

### Practice results, config B (11 Dec 2026, Nemotron only; not held-out)

| Task | Passed | Calls (errors) | List $ | Cache hit | Wall-clock |
|---|---|---|---|---|---|
| spulec__freezegun-582 | yes | 33 (0) | $0.0056 | 86% | 171 s |
| boxed__mutmut-363 | no | 85 (0) | $0.0221 | 92% | 393 s |
| tox-dev__sphinx-autodoc-typehints-607 | yes | 615 (6) | $0.5079 | 99% | 3,000 s (timeout) |

**Loop on a tool that does not exist:** in the sphinx task Nemotron made the fix within about 113 calls, then
called a `finish` tool 497 times. Pi has no such tool and answered `Tool finish not found` each time, until
Harbor's 3,000 s limit. 81% of the calls and about 95% of the list cost were this loop. Evidence:
`practice/jobs/B-practice-23/tox-dev__sphinx-autodoc-typehints-607__*/agent/pi/sessions/`.
→ Policy 1.3.0 rule **LP-1** stops a run after 5 identical calls with identical output (in every other practice
session the longest such run is 1). Live check `docs/probes/phase5/lp1`: after 5 × `echo checking`, `ctx.abort()`
from `route()` ended the print-mode run (`stopReason: aborted`, Pi exit 0, 15 s). This applies to Best only;
configurations A and B run plain Pi, so they can still loop (a fact about Pi, recorded in KNOWN_GAPS.md).

## Prices and limits (read 10 Dec 2026; `plugin/prices.yaml` 0.2.0)

| | Gemini 3.5 Flash Lite (strong, A) | Nemotron 3.5 Lightning (cheap, B) |
|---|---|---|
| Input / output / cache read, $ per 1M | 0.30 / 2.50 / 0.03 (paid tier, Google pricing page) | 0.05 / 0.16 / 0.01 (stand-in: OpenRouter host ModelRun; Pi catalog) |
| Cache | implicit, ≥ 4,096 tokens, "best-effort" TTL, no write charge; **effort change loses it** (T16, T18) | from ~2K tokens, write 0, TTL unknown; **effort change keeps it** (T20, needs the override) |
| Free tier | "Free of charge"; data used to improve Google products | NVIDIA trial API, $0 |
| Free-tier limits | **15 RPM, 250K TPM (cached tokens count), 500 RPD**, per project, RPD resets 08:00 UTC (dashboard + 429 body) | not published; no rate-limit headers; forum posts say ~40 RPM. To measure in practice runs |
| Full first Pi request | ✅ 42,614 tokens (T16) | ✅ 38,005 tokens (T10) |
| Tool call to the end | ✅ (T15) | ✅ (T8) |

Price gap: input 0.30 / 0.05 = **6.0×**, output 2.50 / 0.16 = **15.6×** (worst listed Nemotron host: 4.3× / 12.5×).
The 3× rule holds on both.

## 0.7 Run budget (estimate, to be replaced by practice-run numbers in Phase 4)

- **Only Google is scarce.** Config B uses NVIDIA only; config A uses Google for every call; Best uses Google
  only when it steps up (and, given the 0.5b constraint, mostly through level-2 sub-tasks).
- Assume 30–100 LLM calls per SWE task (not measured yet). Google's 500 requests/day then cover **5–15 config-A
  tasks per day**. The 250K TPM limit allows ~4 calls/minute at a 60K-token prefix, so a 100-call A task needs
  ≥ 25 minutes, inside the brief's 10–30 min range.
- Every 503 retry also spends daily quota (Ownership finding above), so retries must back off and be capped.
- Schedule implied: practice runs today/Thursday on those days' quota; held-out config A on **Friday after the
  08:00 UTC reset**, B any time, Best on **Saturday after the 08:00 UTC reset** (or Friday if quota remains).
  If the held-out list is longer than ~10 tasks, A will not fit in one day: then A runs across both days.
- Run with `-n 1` (one task at a time), which also lowers the S2 risk.

## Phase 0 status

- [x] 0.1 Docker Desktop works (8 GB, 12 CPUs); keys in `.env` (git-ignored)
- [x] 0.2 Pi 1.8.0 pinned and read
- [x] 0.3 Harbor 0.28.0 installed; dataset `swe-rebench/swe-rebench-leaderboard`; ids listed
- [x] 0.4 Dev container; both pool models pass a real Pi coding task (T8, T15)
- [x] 0.5 Next-call test: next call, all 3 methods; cross-provider constraint found (0.5b)
- [x] 0.6 Cache test on both providers, incl. effort change (T10, T16, T18; NVIDIA effort corrected in Phase 2 by T19, T20)
- [x] 0.7 Limits: Google from the dashboard and a 429 body; NVIDIA unpublished (measure in Phase 4); run budget above
- [x] 0.8 `plugin/prices.yaml` 0.2.0 with sources (10 Dec 2026)
- [ ] Optional: user reads the NVIDIA limit on build.nvidia.com
