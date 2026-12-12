# Known gaps

What pi-route and our test setup do not do, or do only partly. Started in Phase 5 (11 Dec 2026, before the held-out
ids); finished after the held-out runs.

## The model pool

1. **The strong model is a "Lite" model.** Gemini 3.8 Flash allows 20 free requests a day, so we use Gemini 3.5
   Flash Lite (500 a day). The quality gap between strong and cheap may be small. In practice A passed 1 of 3 tasks
   and B 2 of 3; three tasks show nothing either way.
2. **The interim world describes the old pool** (gpt-oss-20b, Gemini 3.8 Flash). NVIDIA retired gpt-oss-20b on
   18 Nov, before the interim. The interim files are frozen. The scenarios (S1 policy loader, S2 NVIDIA 429s with a
   shared key, S3 key rotation) do not depend on the cheap model.
3. **Nemotron's price is a stand-in.** NVIDIA's API is free and has no price. We use an OpenRouter host's list price
   ($0.05/$0.16); other hosts range from $0.02 to $0.07 on input. Cache lifetimes (TTL) are unpublished for both
   providers; the pricer assumes 300 s.

## Routing

4. **Stepping up depends on Gemini's turn rule.** Inside one turn the cheap model cannot hand back to Gemini (XP-1).
   HB-1 ends the turn with one note, at most once per task. Gemini accepted the call after the note in 4 of 4 live
   runs, all on a small test repo. The 1.3.0 version, which commits that call to the strong model, has not yet run
   on a real task. If Google changes how it checks signatures, HB-1 would fail with HTTP 400, and FB-1 would then
   send the calls back to the cheap model. If Gemini is failing when the note arrives (as in one live run: two 503s),
   FB-1 sends the task back to the cheap model, and the one hand-back is used up.
5. **The HB-1 note is text the model reads.** It says it is not a new instruction, but it may still change what the
   model does (for example, it asks the model to review what has been tried).
6. **Delegation depends on the model choosing it.** In practice Nemotron never called `delegate` on its own, even
   when the rules wanted the strong model for 12 calls in a row. The only delegations we have seen came after a floor
   block told the model to delegate (Phase 3).
7. **Effort still flaps.** NS-3 cut effort changes from 13 to 7 on a replay of the first two Best traces, but a real
   rerun on mutmut made 15 effort changes in 88 calls, the same rate as before. Real failures keep lifting the
   effort again a few calls after NS-3 lets it down. On NVIDIA an effort change keeps the cache (priced at $0 extra),
   so we stopped there. The engine's weights are starting values.
8. **The `judge` engine has never run live,** only in unit tests.
9. **CE-1's $0.25 ceiling and the 8-call HB-1 threshold were set without held-out data.**
10. **Some limits live in memory, per Pi process.** HB-1 and LP-1 fire at most once per process. After
    `pi --continue` they could fire again. In Harbor a task is one process.

## The loop guard

11. **LP-1 is a Best-only fix to a Pi behaviour.** A and B run plain Pi, so they can still loop (B sphinx: 497 calls
    of a tool that does not exist). Part of any saving of Best over B on such a task comes from LP-1, not from
    routing. RESULTS.md must say so where it happens.
12. **LP-1 could stop legitimate repetition,** for example a model polling a slow command that prints the same thing
    5 times. In practice the longest run of identical calls outside the loop was 1.
12b. **LP-1 misses a loop of two alternating calls.** In the extra B run on pyinfra (`runs/B2-pyinfra-*`),
    Nemotron alternated `finish {}` (a tool that does not exist, 276 times) and `echo "Fix complete"` (243 times):
    519 of 583 calls, until the 50-minute limit. The longest run of identical consecutive calls was 3, so LP-1 (5 in a
    row) would not have stopped it. A guard on "the last N calls contain no new call" would.

## Measurement

13. **Very few practice tasks:** 3 per configuration (Best: 2, plus one rerun of mutmut on policy 1.2.0, which also
    failed).
14. **A and Best run on different days** because of Gemini's 500-requests-a-day limit (A on Friday, Best on Saturday).
    Gemini's error rate differed by hour in our runs (503 "high demand"), which can change wall-clock time and retries.
15. **The Gemini proxy changes the baseline.** All three configurations use it. It paces Gemini at 14 requests per
    minute and retries per-minute 429s that Pi would otherwise treat as fatal. Without it, config A ended sessions
    early in practice.
16. **Failed Gemini requests count against the daily quota** (seen on the AI Studio dashboard). They cost no tokens,
    but they reduce how many tasks fit in a day.
17. **The harness changed during the held-out runs** (the policy did not). One Gemini request in A-copier never
    answered and the run sat idle about 63 minutes (the task still passed); we added time limits to the proxy, used
    from A-fusesoc on. The first B run then lost all 5 tasks to NVIDIA: 429s, a 2 h 45 min hang, a DNS failure, with
    no proxy in front of NVIDIA. We put the same proxy in front of NVIDIA (429s waited out, hangs cut off, network
    errors retried) and reran B; Best ran with both. So A-copier, A-pyinfra and A-ytmusicapi ran without the time
    limits and A never had network-error retries (it had no network errors). A-copier's wall-clock is inflated by the
    wait. Evidence: `heldout/NOTES.md`, `runs/_infra-B-*`.
18. **Image downloads can be slow** (about 30 minutes per task during practice; the five held-out images took about
    2 minutes each). We download images first, and wall-clock figures count only the agent's working time.

## Provider errors

20. **413 (request too big) is not handled.** We never saw one: both free tiers took Pi's full first request
    (Gemini 42,614 tokens, Nemotron 38,005). If one came, Pi would end the session and the task would fail. pi-route
    does not shorten requests (that would rewrite the context).
21. **One key per provider, no key rotation.** The tutors' setup moves to a next key after a 429. We have one Google
    key and one NVIDIA key, so a 429 is only waited out. Gemini counts limits per project anyway, so a second key in
    the same project would not add quota.
22. **NVIDIA's free endpoint throttled B to a timeout.** In the B rerun on copier, the proxy waited out 66 NVIDIA
    429s and Pi saw 0 errors in 94 calls, but the waiting used up the 50-minute limit. Under this congestion, B's
    wall-clock and pass rate measure NVIDIA's free endpoint as much as Nemotron.
23. **The proxies share the task container.** They listened on 8787/8788 until 11 Dec 21:00 UTC, which are
    hermes-webui's own ports: in B-hermes the verifier could not start the task's test server (rerun after moving
    the proxies to 47187/47188; `heldout/NOTES.md`). In A-hermes the Gemini proxy held 8787, the app's default
    server port, during the agent's run (the verifier was not affected). Any port can clash with some repo; we only
    checked the five held-out tasks.
24. **The receipt leaves out usage reported by failed calls.** A Gemini 503 in the middle of a reply still reports
    its input tokens. In Best-ytmusicapi 3 such calls reported about 130K input tokens ($0.0418 reference), which
    `scripts/analyze.py` prices and the plugin's receipt does not (receipt $0.2152, sessions $0.2569). Every other
    figure in the receipt matched the sessions exactly. RESULTS.md uses the sessions' figure.
25. **DN-1's notice gives both reasons.** It reads "the strong model made its first edit (or ...)" even when it
    fired on the 8-call limit, which it did in every held-out task. The trace records which one (`strong_edits: 0`),
    but the on-screen line does not say.
26. **A decision's usage and outcome are separate trace records.** pi-route writes `route_decision` before the
    call, `usage_reported` after it and `outcome` after grading, not one record holding all three.
    [scripts/join_traces.py](scripts/join_traces.py) joins them into `traces/best-<task>.decisions.jsonl` (one
    record per decision, every one of the 457 with its reported usage and outcome).
27. **The pricer assumes a switch always meets a cold cache, also when switching back.** In the held-out Best runs
    the 5 first switches to Nemotron (DN-1) and the FB-1 switch were estimated 10-16% above the reported input cost,
    with 0 cached tokens as predicted. The 6 switches back to a model used earlier in the task (HB-1 to Gemini, then
    back to Nemotron) were estimated 1.2-2.7x too high: the provider still held that model's earlier prefix (for
    example copier call 21: estimate $0.01136 cold, reported 24,473 cached of 38,561 input tokens, $0.00496). The
    pricer should remember each model's last prefix and the time of its last call. Since a step-up is never held
    for money (NS-2 applies to moves down), these estimates changed no decision. Table: `traces/*.decisions.jsonl`
    (`estimate` against `reported_usage`).

## Security

19. **The API keys were exposed once.** In a practice run the agent ran `env`. Both keys went into three log files
    (now redacted) and were sent to Google as conversation context. The agent's shell now has the keys unset, and
    every job is scanned. **Remaining gap:** the keys are still in the `pi` process's environment, so a determined
    agent could read `/proc/<pid>/environ`. The keys should be rotated after the challenge.
