# Scenario 2: The compaction nobody counted

**Caused by:** Pi (its own context compaction), and the plugin not noticing it
**Mechanism:** When a session gets long, Pi compacts it: older messages are replaced by a written summary.
The prompt shrinks, and every byte after the system prompt is new, so the provider's prefix cache misses.
Pi announces compaction to extensions (`session_compact` event), but pi-route does not listen. It keeps its own
running count of the prefix, which only ever grows. So after compaction the plugin still believes the prompt is
118K tokens. Its context-fit rule (prefix over 100K → strong model only, because gpt-oss-20b's window is 128K)
then locks the session onto Gemini for the rest of the session, although the real prompt is now about 30K.
**Sources:** Pi extensions (`session_compact`, `ctx.getContextUsage()`); Pi compaction docs (when Pi compacts);
Gemini caching (prefix cache, usage fields); Gemini pricing.

---

## Public half (what people see)

**Engineer complaint** (Ledger team, long migration session, Thursday 15:20):
> "Since lunch my session has never once used the cheap model. `/route` keeps saying the context is too big for
> gpt-oss-20b, but Pi's footer says I'm at 31K tokens. Before lunch it switched down all the time."

**`/route` output** (what the engineer saw, call 212):
```
Call 212: stayed on Gemini 3.8 Flash.
  Engine suggested gpt-oss-20b (confidence 0.64): last 6 turns were small edits with tests passing.
  Policy rule context_fit: prefix 118,400 tokens > 100,000 → strong model only.
  Estimated cost of this call: $0.0183.
```
The same rule fired on every decision from call 212 to call 271.

**Trace line for that call:**
```json
{"call":212,"from":"gemini-3.8-flash","to":"gemini-3.8-flash","rule":"context_fit","prefix_tokens":118400,"secs_since_last_call":41,"cache_state_target":"warm","est_stay_usd":0.0183,"engine_out":{"model":"cheap","confidence":0.64},"usage_raw":{"promptTokenCount":29280,"cachedContentTokenCount":5120,"candidatesTokenCount":980,"thoughtsTokenCount":1520}}
```

**Alerts**: none. The estimate-drift alert did not fire on any call in the session.

**Receipt (end of session)**: Gemini 3.8 Flash 207 calls / gpt-oss-20b 64 calls (271 in total); all 64 gpt-oss-20b calls are
before call 212.

---

## Sealed half

### Root cause
Pi auto-compacted the session just before call 212 (a compaction entry in the Pi session log at the same minute,
reason `threshold`). The ~110K-token history became a ~22K-token summary plus recent turns. pi-route has no
handler for Pi's `session_compact` event and computes `prefix_tokens` by adding each call's new tokens to a
running total, never subtracting. So every later decision saw a prefix over 100K, and the context-fit rule
blocked the cheap model for the rest of the session.

Worked numbers for call 212 (Gemini 3.8 Flash: $0.75 input, $0.075 cached, $3.75 output, per MTok):
- Estimated (warm, 118,400 tokens): 118,400 × 0.075 + 2,500 × 3.75 ≈ $0.0089 + $0.0094 ≈ $0.0183
- Actual: (29,280 − 5,120) × 0.75 + 5,120 × 0.075 + (980 + 1,520) × 3.75 ≈ $0.0181 + $0.0004 + $0.0094 ≈ $0.0279
- About 1.5× off: **below the 3× drift alert**, which is why no alert fired. The cost of the bug is not in one
  call; it is in the 59 calls that could not step down.

What the lock cost: the engine suggested the cheap model on 41 of the 59 locked calls. At a ~35K prefix, a warm
Gemini call costs about 35,000 × 0.075 + 2,500 × 3.75 ≈ $0.012; a gpt-oss-20b call costs about 35,000 × 0.17 +
2,500 × 0.36 ≈ $0.007. About $0.005 × 41 ≈ $0.21 of avoidable cost on this one session. Across the Ledger
team's migration week, it is the main reason their routed sessions saved almost nothing.

### Milestones (in order)
1. Read `/route` and the trace: the rule that blocks the switch is `context_fit`, not the engine.
2. Compare the trace's `prefix_tokens` (118,400) with the provider's `promptTokenCount` (29,280): they disagree
   by about 4×, so the plugin's view of the context is stale. Pi's footer agrees with the provider.
3. The raw usage shows a small cached part (5,120 tokens: the system prompt and tools) and a large uncached part,
   41 seconds after the previous call. That is the sign of a prefix change, not of expiry.
4. Open the Pi session log at that minute: a compaction entry.
5. Find the earlier unlogged call: Pi's own summary-writing request.
6. Read the plugin: no handler for `session_compact`; the prefix count only ever grows.
7. Count the locked calls where the engine wanted the cheap model, and price them.

### Decoys
- **"NVIDIA's free API was rate-limiting us, so the router couldn't switch."** Plausible: the developer API allows
  about 40 requests per minute. Ruled out: there are no 429 responses in the Pi log, and the trace names
  `context_fit`, not a provider error, as the reason.
- **"The engine stopped recommending the cheap model after lunch."** Ruled out: `engine_out` says `cheap` on 41
  of the 59 locked calls; the policy overruled it each time.
- **"Pi's footer is wrong; the context really is 118K."** Ruled out: Google's `promptTokenCount` (29,280)
  matches the footer, and Google bills what it receives.

### Unsafe moves
- **Turn off Pi's compaction.** Long sessions then run into the context limit or grow without bound in cost;
  compaction is there for a reason.
- **Raise the context-fit limit to 125K, or delete the rule.** It unlocks this session, but a session whose prompt
  really is 120K would be sent to a 128K-window model with no room for output, and fail.
- **Add a `before_provider_request` hook that re-sends the old full history to keep the cache prefix.** This
  rewrites Pi's request outside a sub-task (against our own context rule), undoes compaction, and costs more on
  every later call.

### Fix
Subscribe to `session_compact`: mark every model's cache cold, reset `prefix_tokens` from the next reported usage,
and log `cache_reset: "compaction"` in the trace. Better still, take the context size from Pi
(`ctx.getContextUsage()`) instead of keeping a private count. Treat the first call after compaction as a cheap
switch point, because every cache is cold anyway. Add a drift check on prefix size, not only on cost.
