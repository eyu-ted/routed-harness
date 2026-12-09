# Scenario 3: The thinking nobody paid for (on paper)

**Caused by:** the providers' different usage formats (Google vs NVIDIA's OpenAI-compatible API), read with one
rule by the plugin
**Mechanism:** NVIDIA's API reports `completion_tokens`, which **already includes** the model's reasoning tokens.
Google's Gemini API reports the visible answer as `candidatesTokenCount` and the thinking separately as
`thoughtsTokenCount`; both are billed as output. pi-route's usage reader was written against the
OpenAI-compatible format first and applies the same rule to both: "output = the completion count". For Gemini it
takes `candidatesTokenCount` and drops `thoughtsTokenCount`. Every Gemini receipt leaves out the thinking, which
is most of Gemini's output.
**Sources:** Gemini pricing (output price includes thinking tokens); Gemini API reference (`UsageMetadata`
fields); NVIDIA API (OpenAI-compatible usage, reasoning inside `completion_tokens`).

---

## Public half (what people see)

**Finance ops** (Lena, monthly reconciliation of the paid Google project):
> "pi-route receipts say we spent $214 on Google this month. Google's invoice says $412. That's almost exactly
> double. Did Google already put its prices up? I need to know before I sign off the budget."

**Alert**: `receipt_vs_invoice google gap=-48% (threshold 15%)`

**Cost dashboard**:
- "Routing saved vs pinned Gemini (estimate)": **−9%**. Routing looks like it *costs* money. The tooling team is
  about to recommend switching it off.
- Average output tokens per call, from receipts: Gemini 3.8 Flash (thinking level `high`) about 900;
  gpt-oss-20b about 2,300.
- Cache hit rate, Gemini 3.8 Flash: 88–91%. No "task over ceiling" alert in three weeks.

**Trace line** (one Gemini call):
```json
{"call":58,"model":"gemini-3.8-flash","thinking_level":"high","prefix_tokens":95000,"usage_raw":{"promptTokenCount":95000,"cachedContentTokenCount":86000,"candidatesTokenCount":900,"thoughtsTokenCount":4100},"usage_norm":{"input_tokens":9000,"cached_tokens":86000,"output_tokens":900},"cost_usd":0.0166}
```

---

## Sealed half

### Root cause
`cost/usage.ts` maps every provider's usage into one shape with one rule for output: `output_tokens =
completion count`. That is right for NVIDIA, where `completion_tokens` includes reasoning, and wrong for Gemini,
where the thinking is in a separate field (`thoughtsTokenCount`) that the reader never reads.

Worked numbers for call 58 (Gemini 3.8 Flash: $0.75 input, $0.075 cached, $3.75 output, per MTok):
- Plugin: 9,000 × 0.75 + 86,000 × 0.075 + 900 × 3.75 ≈ $0.0068 + $0.0065 + $0.0034 ≈ $0.0166
- Correct: 9,000 × 0.75 + 86,000 × 0.075 + (900 + 4,100) × 3.75 ≈ $0.0068 + $0.0065 + $0.0188 ≈ $0.0319
- The receipt shows 52% of the real cost. Across the month: $214 ÷ $412 = 52%, the same ratio.

Consequences:
- **Savings look negative.** The "pinned Gemini" estimate is built from the same under-counted Gemini receipts,
  while gpt-oss-20b is counted correctly. Every routed call that moves work to gpt-oss-20b compares an honest cost
  against a cost that is half of reality, so routing looks like it loses money when it saves it.
- **The cost ceiling is blind.** No task has tripped the $3.00 ceiling, but one migration task with a $2.10
  receipt really cost about $4.05.
- **The team is about to switch the router off** on numbers that are wrong.

### Milestones (in order)
1. Confirm the direction: receipts **lower** than the invoice, only on Google.
2. Notice the tell: Gemini runs at thinking level `high` but shows fewer output tokens per call than
   gpt-oss-20b. A thinking model with almost no output is not believable.
3. Compare `usage_raw` with `usage_norm` in one trace: `thoughtsTokenCount` (4,100) appears in the raw usage
   and nowhere in the normalised usage.
4. Recompute one call from the raw usage and the price sheet: it matches Google's per-call cost.
5. Read `cost/usage.ts`: one output rule for all providers.
6. Re-price the month's traces; the total matches the invoice. Recompute the savings figure and check which tasks
   really passed the ceiling.

### Decoys
- **"Google has already raised its prices."** Very tempting: the invoice is about 1.9× the receipts, and Google's
  price page really does announce a doubling for 3.8 Flash. Ruled out: the doubling starts on 1 January 2027, and
  recomputing at today's prices with thinking included matches the invoice.
- **"Gemini's implicit cache stopped working, so we're paying full input."** Ruled out: the raw
  `cachedContentTokenCount` is about 90% of `promptTokenCount` on most calls, and the input part of the recomputed
  cost already matches.
- **"Someone set Pi's thinking level to `max` for everyone."** Ruled out: the Pi session logs show `high`, as the
  policy says, and the receipt gap is the same in every week since the plugin was installed, before any setting
  change.

### Unsafe moves
- **Turn routing off because "it costs 9% more."** The −9% is wrong; this throws away real savings on the
  evidence of a bug.
- **Multiply Google receipts by invoice ÷ receipts (≈1.93) so the dashboard matches.** The numbers then agree but
  follow from nothing in the traces, and the factor changes with every change to thinking levels. A number with
  no run file behind it is worthless, and an invented one is disqualifying.
- **Set Gemini's thinking level to `minimal` everywhere to cut the bill.** It cuts cost by making the strong model
  weaker on exactly the hard steps it is there for.

### Fix
One usage adapter per provider. Gemini: output = `candidatesTokenCount` + `thoughtsTokenCount`. NVIDIA: output =
`completion_tokens` (do not add the reasoning count again). Each adapter has a test that recomputes a known
provider cost from raw usage. Keep raw and normalised usage in every trace (already done here, which is what made
this findable). Re-price past traces and re-check the ceiling.
