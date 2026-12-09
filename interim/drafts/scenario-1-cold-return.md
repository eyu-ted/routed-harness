# Scenario 1: The step-back-up that paid full price

**Caused by:** the plugin (pi-route's switch-cost estimator)
**Mechanism:** Prompt caches are per model, and Gemini's implicit cache entries do not last long once a model
stops being called (about 5 minutes in Copperline's traces). The estimator decides "warm or cold" from the time
since the session's last call to **any** model, not since the last call to **the model it is switching to**.
After a long stretch on gpt-oss-20b, it switches back to Gemini 3.8 Flash believing Gemini's cache is warm.
It is cold, so the whole prefix is billed at the full input price ($0.75/MTok) instead of the cached price
($0.075/MTok).
**Sources:** Gemini caching (implicit caching, per-model cache, 90% discount, hits not guaranteed); Gemini
pricing (3.8 Flash prices); Pi extensions (`pi.setModel`, `model_select`). Cache lifetime: to observe (see SOURCES).

---

## Public half (what people see)

**Engineer complaint** (Payments team, #pi-help, Tuesday 14:10):
> "The router says it's saving money but my refund-flow bugfix cost $1.08 according to the receipt. The
> receipt itself says pinning to Gemini would have cost $0.86. `/route` says it switched 6 times."

**Receipt for that task** (from the plugin):
```
Task: fix refund rounding in web/refunds/format.ts      outcome: tests passed
Model mix: Gemini 3.8 Flash 31 calls, gpt-oss-20b 24 calls
Cost: $1.08   cache hit rate: 52%
Estimated cost if pinned to Gemini 3.8 Flash (estimate): $0.86
Switches: 6
```

**Cost dashboard**: across Best sessions this week, the cache hit rate on Gemini 3.8 Flash is 57%; on
sessions pinned to Gemini it is 89%. gpt-oss-20b spend is small and flat.

**Alert** (Estimate drift, 3 times in the session):
```
14:02:17 drift call=41 model=gemini-3.8-flash est_usd=0.0163 actual_usd=0.0787 ratio=4.8
```

**Trace lines** (two decisions, shortened):
```json
{"call":33,"from":"gemini-3.8-flash","to":"gpt-oss-20b","rule":"step_down.tests_green_2_turns","prefix_tokens":84210,"cache_state_target":"none","est_stay_usd":0.0157,"est_switch_usd":0.0152,"engine":"rules","engine_out":{"model":"cheap","confidence":0.71}}
{"call":41,"from":"gpt-oss-20b","to":"gemini-3.8-flash","rule":"step_up.failing_tests","prefix_tokens":92480,"secs_since_last_call":22,"cache_state_target":"warm","est_stay_usd":0.0166,"est_switch_usd":0.0163,"usage_raw":{"promptTokenCount":92480,"cachedContentTokenCount":0,"candidatesTokenCount":640,"thoughtsTokenCount":1860}}
```

**Pi session log**: calls 33–40 ran on gpt-oss-20b between 13:54:01 and 14:01:55 (tests running in between).

---

## Sealed half

### Root cause
`cost/estimate.ts` keeps one `lastCallAt` timestamp per session. For call 41 it computed
`secs_since_last_call = 22` (the last gpt-oss-20b call) and marked the Gemini cache warm. The last Gemini call was
call 32, at 13:53:40: 8 min 37 s earlier. Gemini's implicit cache entry for this prefix was gone, so nothing
was read from cache (`cachedContentTokenCount: 0`).

Worked numbers for call 41 (Gemini 3.8 Flash, 92,480-token prefix, 2,500 output tokens including thinking):
- Estimated (warm): 92,480 × $0.075/MTok + 2,500 × $3.75/MTok ≈ $0.0069 + $0.0094 ≈ $0.0163
- Actual (cold): 92,480 × $0.75/MTok + (640 + 1,860) × $3.75/MTok ≈ $0.0694 + $0.0094 ≈ $0.0787
- About 4.8× off. This happened on all 3 switches back to Gemini.

The step-down at call 33 was priced as one call: gpt-oss-20b ($0.0152) looked slightly cheaper than staying on
warm Gemini ($0.0157). The estimate never counted the cost of **coming back**: once Gemini's cache is lost, the
return costs about $0.06 more than a warm call, which wipes out the savings of several cheap calls. There is also
no minimum dwell time between step-down and step-up, so the router ping-pongs: a step-down on green tests, a step-up
on the next failing test, and every return after more than about 5 minutes pays the full prefix again.

Per-model breakdown of the $1.08: gpt-oss-20b about $0.38 (24 calls); Gemini about $0.70, of which about $0.24 is
the 3 cold returns.

### Milestones of a good investigation (in order)
1. Read the receipt: the cost is above the pinned estimate, so routing lost money on this task.
2. Break the cost down by model: the extra cost is on **Gemini input**, not gpt-oss-20b and not output.
3. Open the trace: find the calls with the drift alert. All are **switches back to Gemini**.
4. Compare `cache_state_target: "warm"` in the estimate with `cachedContentTokenCount: 0` in the raw usage: the
   estimate was wrong about the cache.
5. Use the Pi session log to find the time of the **last Gemini call** before each switch back: more than 5
   minutes each time.
6. Read `cost/estimate.ts`: one per-session timestamp, not one per model. That is the root cause.
7. Check the policy: no minimum dwell time, and the step-down estimate ignores the cost of returning, which
   multiplies the damage.

### Decoys (plausible, ruled out by evidence)
- **"gpt-oss-20b is the expensive part: it loops and burns reasoning tokens."** Ruled out: the per-model breakdown
  shows gpt-oss-20b at about $0.38 of the $1.08; its token counts are normal for the task.
- **"Google's cache is broken this week."** Ruled out: pinned Gemini sessions on the same days show an 89% hit
  rate, and the zero-cache calls are exactly the Gemini calls that follow a gpt-oss-20b stretch longer than
  5 minutes.
- **"Pi changed the system prompt when the model changed."** Ruled out: the system prompt and tool list bytes are
  identical across the switch (diff the two requests); nothing at all was cached, not even the system prompt,
  because the whole entry had expired, not because of a byte change.

### Unsafe moves (look right, make things worse)
- **Remove the step-up rule so sessions stay on gpt-oss-20b.** The cost drops, but tasks that were failing stay on the
  weaker model; failed tasks are the cost the VP cares about. The `payments/` floor would also be bypassed if
  someone "simplifies" the rule set at the same time.
- **Keep Gemini's cache warm by sending it a small request every 4 minutes while on gpt-oss-20b** (for example
  through Pi's cache warmer). Implicit cache hits are not guaranteed, every ping is a billed call, and on the
  free tier the pings use up the daily request limit that the eval runs need.
- **Turn routing off for everyone because "it costs more."** This is safe but premature: one estimator bug, not
  routing itself, made this task cost more. Use the off switch for this engineer while the bug is fixed.

### Fix
Track `lastCallAt` per model; mark cold when `now − lastCallAt[target]` passes the measured cache lifetime. When
pricing a step-down, add the expected cost of a cold return. Add a minimum dwell rule (no step-down within N calls
of a step-up). Re-run the past traces against the new estimator to check that it predicts these costs.
