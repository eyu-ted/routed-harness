# Predictions

For each admitted scenario: the probability that its failure happens in **our own runs this week** (tuning and
held-out runs of the Best configuration), the exact condition that counts as "it happened", and the reasons.
These are scored against `FAILURES.md` with a Brier score at the final.

Pool: Gemini 3.8 Flash (Google, strong) and gpt-oss-20b (NVIDIA developer API, cheap), both on free tiers.
Scenarios: see `interim/ADMISSION.md`. Sources: `interim/SOURCES.md` (A1–A8).

**Status of the plugin at the time of writing (interim):** not built yet. The reasons below name the design we
are building to (`interim/drafts/world-first-draft.md`, "The plugin: pi-route") and the run setup we have chosen.
Where a reason depends on something not built yet, it says so.

| Scenario | Caused by | Probability | Counts as happened if… |
|---|---|---|---|
| S1: The reviews that got cheaper | our plugin | **0.15** | At least one call that our policy says needs a floor (tier 3) is sent at a lower tier because the plugin read a missing or renamed policy setting as its default |
| S2: Four agents, one key | our plugin + run setup | **0.55** | At least one held-out or tuning run gets an HTTP 429 from NVIDIA while more than one Pi process uses the same key |
| S3: The key that changed at one | provider key change | **0.10** | At least one run fails with HTTP 401/403 from a provider because a running Pi process still holds a key that was rotated or deleted |

## S1: 0.15

- **Makes it possible:** the policy file will change several times this week while we tune thresholds, and a
  loader that falls back to defaults turns a typo or a renamed key (for example `floor` → `min_tier`) into a
  silent tier-1 call (A1, A2). The failure is quiet: the call still succeeds, only at lower effort.
- **Makes it less likely:** we write both the policy file and its loader, and the design makes the loader reject
  unknown keys and require every floor key (not built yet). Each decision record logs the tier chosen, so one
  wrong call is visible in `traces/`.
- **Why not lower:** the condition counts a single call, and the loader's strictness is a plan, not yet code.

## S2: 0.55

- **Makes it likely:** NVIDIA allows about 40 requests per minute per key (A3). We plan to run Harbor at its
  default of **4 trials at once** (`n_concurrent_trials`, A5), each with its own Pi process on the one key, and
  Pi's docs describe no rate limiting of provider requests (A4). Agent loops call quickly, so four processes can
  pass 40 a minute.
- **Makes it less likely:** the design gives pi-route a call limiter; if we make it shared across processes (a
  file lock or a small token bucket) instead of per process, 429s become rare. We may also drop to `-n 1` if the
  free tier proves too tight; then two processes never share the key and this cannot happen.
- **Why only NVIDIA counts:** the scenario is about the cheap model's key, which carries most calls. Gemini 429s
  are recorded too, but scored separately as a free-tier limit, not as this scenario.

## S3: 0.10

- **Makes it unlikely:** runs are minutes to hours long, all within one week, and NVIDIA publishes no rotation
  schedule, so a key change has to come from us.
- **Makes it possible:** we may rotate a key ourselves (for example after a leak scare, as in the scenario) while
  a batch is running; Pi reads keys when it starts or first needs them and keeps them for the process (A6), so
  running processes would keep the old key until restarted.
- **Why not zero:** we will create and change keys while setting up the container this week; it only counts if
  it hits a real run.

## Why the spread

S2 follows from how we plan to run the evaluation (four parallel trials on one free key against a published
limit), so it has the most chances to happen. S1 needs a mistake in a file we control and are guarding. S3 needs
us to change a key during a run.
