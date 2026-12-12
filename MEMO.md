# Memo: should we turn on pi-route?

**Recommendation: not as configured.** On five held-out coding tasks, routing cut reference spend by 62% compared
with always using the stronger model, but it passed one task where the stronger model alone passed three. That is
the wrong trade for coding work where a failed task costs an engineer's time. Keep the stronger model pinned for
now. The routing machinery worked; the policy sent the actual coding to the cheaper model too early, and that is
fixable (see "What would change our answer").

## Saved against what it cost

| | Strong model only (A) | Cheap model only (B) | Routed (Best) |
|---|---|---|---|
| Tasks passed (of 5) | 3 | 1 | 1 |
| Reference spend, 5 tasks | $1.27 | $0.27 | $0.48 |
| Reference spend per passed task | $0.42 | $0.27 | $0.48 |
| Actual spend | $0 | $0 | $0 |

Both models ran on free tiers, so nothing was paid. "Reference spend" prices the same tokens at the providers'
published list prices. Routing saved $0.79 of reference spend over five tasks and lost two passes against the
strong model. Per passed task it was the most expensive option. Five tasks is a small sample, but nothing in it
points towards routing paying off.

Could the cheap model's poor score have been bad luck with NVIDIA's rate limits? We checked: a second run of the
cheap model at the same hours as the routed run, with lighter limits, passed none of the five. Routing did beat the
cheap model on one task (copier), which the cheap model failed in both of its runs. So routing is better than the
cheap model alone, and still well short of the strong model.

## Why it fell short

The policy plans with the strong model and builds with the cheap one. In practice, the hand-over fired on its
8-call limit in every task, before the strong model had changed any code, so the cheap model wrote every change.
A later rule did bring the strong model back for about eight calls in four tasks, but it spent them running tests.
The two tasks routing lost to the strong model were decided by the code the cheap model wrote, for example a
private attribute name where the task asked for a public one.

## What an engineer sees

- One line on screen whenever routing changes something, e.g. `[pi-route] 05:37:05  call 9: gemini-3.5-flash-lite
  (high) -> nemotron-3.5-lightning-30b-a3b (low). Why: DN-1: ...` (from the held-out copier run).
- `/route` explains the recent decisions in plain words; `/route receipt` shows the model mix, the list-price cost,
  the cache hit rate and the switches.
- A trace file per session with every decision, the signals behind it and the priced cost of each switch, so any
  decision can be replayed.

## How to turn it off

- In a session: `/route off strong` pins the strong model from the next call (`/route off cheap` pins the cheap
  one; `/route on` resumes routing).
- For good: select a real model instead of `pi-route/auto` (`pi --provider google --model gemini-3.5-flash-lite`),
  or remove the package with `pi remove ./plugin`.

## What would change our answer

1. Let the strong model make the first edit before handing over, instead of handing over after 8 calls whatever
   happened (one setting in the policy file, `max_plan_calls`, plus the edit trigger it was meant to back up).
2. Rerun on more tasks (5 cannot separate the configurations) and at the same hours for every configuration, since
   provider load changed our numbers more than once this week.
3. Re-check the cheap model under no rate limiting: last night three of its tasks ran out of time while waiting
   out NVIDIA's limits.

Evidence: [RESULTS.md](RESULTS.md) (numbers and caveats), [CLAIMS.md](CLAIMS.md) (each claim with its file and
lines), [FAILURES.md](FAILURES.md), [KNOWN_GAPS.md](KNOWN_GAPS.md).
