# Sources

Each mechanism the scenarios rest on, and where it is documented or observed. Aliases follow the
Week 1 brief's reference list; new aliases are defined at the bottom.

Pool: Gemini 3.8 Flash (Google, strong) and gpt-oss-20b (on NVIDIA's developer API, cheap). Both are used on free
tiers for our runs; receipts price calls at list prices.

## Mechanisms behind the admitted scenarios

| # | Mechanism | Used in | Source (alias) | Status |
|---|---|---|---|---|
| A1 | When a reader meets data written with a newer schema and cannot find a field, it fills in the field's default instead of failing | S1 | Protobuf defaults; Protobuf proto2 guide; Protobuf encoding; Avro schema resolution | **Documented** (opened 8 and 9 Dec 2026) **and observed by us (O1, 9 Dec 2026).** Protobuf, "Default Field Values": accessing a field missing from the parsed data "returns the default value for that field". proto2, "Overriding Default Scalar Values": a reader can declare its own default (`[default = 10]`); when the field is absent the hazzer returns false and the getter returns the declared default. Encoding, "Message Structure": the binary form "just uses the field's number as the key", so a pure rename is wire-safe and only a value moved to a new field number looks missing (O1 cases 2 and 3). S1's world says policy-service 2.0 moved `min_tier` to field 7 and reserved field 3, which is the case O1 reproduces. Avro, "Schema Resolution": if the reader's field has a default and the writer lacks it, "the reader should use the default value from its field" |
| A2 | pi-route reads its tier floors (and its call limiter settings) from a policy file; a renamed key in that file would fall back to the default tier unless the loader rejects unknown or missing keys | S1, S2 | Our plugin design | **To observe:** rename `floor` in a test policy file and confirm our loader fails loudly instead of using tier 1 |
| A3 | NVIDIA developer access: about 40 requests per minute per key | S2, World | NVIDIA NIM FAQ (= M8) | Reported in NVIDIA's forum, not on a price page |
| A4 | A limiter that lives inside one process only counts that process's calls; N processes sharing one key can send N times the limit, and the API answers HTTP 429 | S2 | RFC 6585; Pi providers docs | **Documented** (opened 8 Dec 2026). RFC 6585 §4: 429 "indicates that the user has sent too many requests in a given amount of time". Pi's providers and environment-variable docs mention no rate limiting of provider requests, shared or per process (not yet checked in Pi's source) |
| A5 | Harbor runs several trials at once, each with its own Pi process on the same key | S2 | Harbor docs | **Documented** (opened 8 Dec 2026). Job config: `n_concurrent_trials`, "default: 4", "Maximum number of concurrent trials"; CLI flag `-n` / `--n-concurrent`. So a default Harbor run puts 4 Pi processes on one key, as in S2. **Also read in source (O3, 9 Dec 2026):** Harbor 0.28.0, `harbor/models/job/config.py`: `n_concurrent_trials: int = Field(default=4, ge=1, ...)` |
| A6 | Pi reads provider keys when it starts (or on first use) and keeps them for the life of the process; a key changed later is not seen by a running process | S3 | Pi providers docs | **Partly documented** (opened 8 Dec 2026). Keys come from `auth.json`, from environment variables ("Set the variable before starting Pi") or from a command, which Pi "runs ... when the key is first needed and caches its standard output for the process lifetime". The docs do not say explicitly when plain environment variables are read. **Process half observed by us (O2, 9 Dec 2026):** a running process kept sending the key it started with after the "secret store" and the parent's environment changed; only a restarted process sent the new key. NVIDIA NIM's variable is `NVIDIA_API_KEY` (Pi 1.8.0 providers docs, table). **Still to observe in the dev container:** change the key while Pi itself runs |
| A7 | A deleted or rotated-out key is refused with HTTP 401; in S3 the key change is made by us (rotated after a leak scare, old key deleted 30 minutes later), not by the provider | S3 | RFC 9110 | 401 **documented** (opened 8 Dec 2026): RFC 9110 §15.5.2, the request "lacks valid authentication credentials for the target resource". The 30 minutes is our own deletion schedule in the story, so no NVIDIA rotation policy is needed |
| A8 | The simulator's catalog models these as `renamed-field-read-as-default`, `rate-limit-per-process` and `stale-credential-cache`, with the checks `reader_schema_current`, `fields_read_correctly`, `callers_within_rate_limit`, `worker_keeps_up` and `store_no_dead` | S1, S2, S3 | Sim Hours catalog | Documented in the scenario-author skill's `reference/catalog.json` and `04-grading.md` |

## Background: pool, pricing and Pi internals

These shaped the router design and the first draft scenarios in `interim/drafts/` (now superseded, see
`ADMISSION.md`). They will be used again in the final's cost receipts.

| # | Mechanism | Used in (first drafts) | Source (alias) | Status |
|---|---|---|---|---|
| M1 | Gemini 3.8 Flash paid price: $0.75 input, $3.75 output (thinking included), $0.075 cached input per MTok until 31 Dec 2026; doubles to $1.50 / $7.50 / $0.15 from 1 Jan 2027 | World, S1, S2, S3 | Gemini pricing | Documented (opened 8 Dec 2026) |
| M2 | Gemini 3.8 Flash is "Free of charge" on the free tier, including context caching; free-tier data is used to improve Google's products | World | Gemini pricing | Documented (opened 8 Dec 2026). Free-tier rate limits per model are not printed on the docs page; **to read** in AI Studio for our project |
| M3 | Gemini implicit caching: on by default, minimum 4,096 tokens on Gemini 3, 90% discount, no storage fee or write premium; hits not guaranteed | World, S1, S2, S3 | Gemini caching | Documented (opened 8 Dec 2026) |
| M4 | How long an implicit cache entry lives after the last call | S1 | Not published | **To observe:** send the same >4,096-token prompt at 0, 2, 5 and 10 minutes and record `cachedContentTokenCount` |
| M5 | Caches are per model: a switch cannot read the other model's cache | S1, S2 | Gemini caching; Auto routers | Documented |
| M6 | Gemini usage: `promptTokenCount` includes cached tokens; `cachedContentTokenCount` is the cached part; `thoughtsTokenCount` is thinking, separate from `candidatesTokenCount` | S1, S2, S3 | Gemini API reference | Documented. **To observe** on one real call |
| M7 | NVIDIA's developer API is OpenAI-compatible; `completion_tokens` includes reasoning tokens; no prompt-cache discount documented | World, S3 | NVIDIA API; OpenAI usage format | **To observe:** one real gpt-oss-20b call, record the usage block |
| M8 | NVIDIA developer access is free for research and testing, about 40 requests per minute, with no official way to raise it | World, S2 | NVIDIA NIM FAQ | Reported in NVIDIA's developer forum, not in a price page |
| M9 | gpt-oss-20b list price $0.17 input / $0.36 output per MTok (used as our price for the NVIDIA-hosted model); 128K context window | World, S1, S2 | Groq models | Documented on Groq's model page (opened 8 Dec 2026); the substitution is our assumption |
| M10 | Pi compacts when context tokens pass the window minus a reserve (default 16,384), keeping about 20,000 recent tokens; also on `/compact` and on overflow | S2 | Pi compaction docs | Documented. **To observe** in a forced compaction |
| M11 | Pi tells extensions about compaction: `session_before_compact` (can cancel or replace) and `session_compact` (after); `ctx.getContextUsage()` gives current context size | S2 | Pi extensions | Documented |
| M12 | Pi lets an extension change the model (`pi.setModel`), change thinking (`pi.setThinkingLevel`), see model changes (`model_select`), read usage after each reply (`message_end`), and replace the outgoing request (`before_provider_request`) | All | Pi extensions | Documented. **To observe:** does `setModel` during a run take effect at the next LLM call? |
| M13 | Pi has a built-in cache warmer that extensions can steer (`cache_warming_decision`) | S1 (unsafe move) | Pi extensions | Documented |
| M14 | Text in a task can move a hosted decision engine's choice (73.5% of tickets in one report) | World (why floors sit after the engine) | Jev injection report 2026 | Reported, not independently opened |

## Observed by us

| What | How observed | Date | Evidence file |
|---|---|---|---|
| **O1 (S1, A1).** An old Protobuf reader given a route-task whose value moved to a new field number reads `floor = 1` (its declared default), `HasField('floor') = False`, and raises no error; the new fields 7 and 8 are kept as unknown. A pure rename that keeps field 3 reads `floor = 3`. Strict JSON parsing fails on the unknown `minTier`; with `ignore_unknown_fields=True` it also gives `floor = 1` silently | Ran our script with protobuf 7.36.2 (upb), Python 3.12: three versions of a `RouteTask` message built in code, v1 reader with `optional int32 floor = 3 [default = 1]` | 9 Dec 2026 | `interim/observations/protobuf_rename_default.py`, output in `protobuf_rename_default.out.txt` |
| **O2 (S3, A6).** A running process keeps the environment it started with: after the stand-in secret store and the parent's environment changed from `key-v3` to `key-v4`, the running child still sent `key-v3`; the restarted child sent `key-v4`. Made-up variable name and values; no real key used | Ran our script with Python 3.12 on Windows 11 | 9 Dec 2026 | `interim/observations/env_fixed_at_start.py`, output in `env_fixed_at_start.out.txt` |
| **O3 (S2, A5).** Harbor's default concurrency is 4 trials | Read the installed package source: Harbor 0.28.0 wheel, `harbor/models/job/config.py`, `n_concurrent_trials = Field(default=4, ge=1)` | 9 Dec 2026 | Quoted in A5 above |
| TO DO: Gemini cache lifetime (M4) and one raw Gemini usage block with `thoughtsTokenCount` (S1, S3) | Same >4,096-token prompt sent to Gemini 3.8 Flash at 0, 2, 5, 10 minutes | | |
| TO DO: one raw gpt-oss-20b usage block from NVIDIA (S3) | One Pi call through `NVIDIA_API_KEY` | | |
| TO DO: first call after a Pi compaction (S2) | `/compact` in a local Pi session, then one more turn | | |

## New aliases

- **Gemini pricing**: Google, Gemini API pricing, aistudio.google.com/docs/pricing. Opened 8 December 2026.
- **Gemini caching**: Google, Context caching, aistudio.google.com/docs/caching. Opened 8 December 2026.
- **Gemini API reference**: Google, Gemini API reference, `UsageMetadata`. To open and confirm.
- **Pi extensions**: earendil-works/pi, `packages/coding-agent/docs/extensions.md` (main branch). Opened 8 December 2026.
- **Pi compaction docs**: earendil-works/pi, `packages/coding-agent/docs/compaction.md`. Opened 8 December 2026.
- **Groq models**: Groq, console.groq.com/docs/models. Opened 8 December 2026.
- **NVIDIA NIM FAQ**: NVIDIA developer forums, "NVIDIA NIM FAQ" and rate-limit threads. Opened 8 December 2026.
- **NVIDIA API**: build.nvidia.com API docs for `openai/gpt-oss-20b`. To open and confirm.
- **Protobuf defaults**: protobuf.dev/programming-guides/proto3/#default, Language Guide (proto3), "Default Field Values". Opened 8 December 2026.
- **Protobuf proto2 guide**: protobuf.dev/programming-guides/proto2, Language Guide (proto2), "Default Field Values" and "Overriding Default Scalar Values". Opened 9 December 2026.
- **Protobuf encoding**: protobuf.dev/programming-guides/encoding, "Message Structure". Opened 9 December 2026.
- **Pi CLI docs**: earendil-works/pi `docs/cli.md`, as shipped in the Pi 1.8.0 npm package (`--thinking <level>`: off, minimal, low, medium, high, xhigh, max). Read 9 December 2026.
- **Harbor source**: Harbor 0.28.0 wheel from PyPI, `harbor/models/job/config.py`. Read 9 December 2026.
- **Avro schema resolution**: avro.apache.org/docs/1.11.1/specification/#schema-resolution, Apache Avro specification 1.11.1, "Schema Resolution". Opened 8 December 2026.
- **RFC 6585**: IETF, Additional HTTP Status Codes, section 4 (429 Too Many Requests), rfc-editor.org/rfc/rfc6585. Opened 8 December 2026.
- **RFC 9110**: IETF, HTTP Semantics, section 15.5.2 (401 Unauthorized), rfc-editor.org/rfc/rfc9110.txt. Opened 8 December 2026.
- **Harbor docs**: docs.harborframework.com, "Run a job" and "Configs" (`n_concurrent_trials`); README at github.com/harbor-framework/harbor. Opened 8 December 2026.
- **Pi providers docs**: earendil-works/pi, `packages/coding-agent/docs/providers.md` and `docs/environment-variables.md` (main branch). Opened 8 December 2026.
- **Sim Hours catalog**: `simhours-skills/simhours-scenario-author/.../reference/catalog.json` and `04-grading.md`
  in this repo, from the course's scenario-author skill.
- **Our plugin design**: this repo's pi-route design notes (`interim/drafts/world-first-draft.md`, "The plugin: pi-route").
