# Held-out run log (11-12 Dec 2026)

Task ids (from the tutors, 11 Dec): `heldout/ids.txt`. Policy frozen at 1.3.0 (commit 60601c9) before they arrived.
Jobs: `heldout/jobs/<config>-<task>/`, one Harbor job per task, run by `scripts/heldout.sh` (one task at a time).
Images pulled first by `scripts/prefetch.sh` (11:48-11:58 UTC, about 2 minutes each).

## Config A (Gemini 3.5 Flash Lite only), 11 Dec 11:51-14:26 UTC: 3/5 passed

| Task | Passed | Note |
|---|---|---|
| copier-org__copier-2646 | yes | the fix was done by 12:04; then one Gemini request never answered and the run sat idle ~63 min until Harbor's limit (`AgentTimeoutError`). Proxy time limits added after this (platform-notes, "A Gemini request that never answered"); they apply from fusesoc on |
| pyinfra-dev__pyinfra-1679_interface | yes | |
| sigma67__ytmusicapi-909_interface | no | |
| olofk__fusesoc-776_interface | yes | first A task with the proxy time limits |
| nesquena__hermes-webui-330_interface | no | **not a code failure:** Gemini answered "503 high demand" 17 times (14 in a row at the end); Pi's retries ran out and the session ended on the error after ~12 min |

**Decision (user, 11 Dec, before B and Best ran): keep hermes-webui as an A failure, not re-run.** Config A depends on
one provider with no fallback; that is part of what A is. Re-running only failures we did not like would bias the
comparison. RESULTS.md must say why it failed.

## Config B (Nemotron only), first run 11 Dec 14:26-17:35 UTC: 0/5, all on infrastructure (not counted)

Kept as evidence in `heldout/jobs/_infra-B-*` and `heldout/_infra-B-run.txt`.

| Task | What happened |
|---|---|
| copier | `getaddrinfo ENOTFOUND integrate.api.nvidia.com` (3x), then "other side closed": the container could not reach NVIDIA |
| pyinfra | the last request (14:40:57) never answered; the run sat idle 2 h 45 min until Harbor's limit. NVIDIA traffic had no proxy, so the time limits added after A-copier did not apply |
| ytmusicapi, fusesoc, hermes-webui | NVIDIA "429 Too Many Requests" 11-19 times each; Pi's retries ran out in 2-4 min. At 17:36 a single test request from the host got 429 in 2 of 3 tries: NVIDIA's free endpoint was congested, not our request rate (one Pi at a time) |

The 429s are interim scenario S2 (NVIDIA 429s) on a real run, though with one process, not several sharing the key.

**Decision (user, 11 Dec 17:40, before Best ran): put the same proxy in front of NVIDIA and rerun all 5 B tasks.**
A's Gemini traffic had a proxy that waited out rate-limit 429s (and, from fusesoc on, cut off hung requests); B had
none, so B's 0/5 says nothing about Nemotron. Both providers now get the same treatment: rate-limit 429s are waited
out, hung requests cut off, network errors retried; 503 "overloaded" still goes to Pi, as it did for A (A-hermes).
The policy is unchanged (1.3.0). Best (12 Dec) runs with both proxies.

## B rerun with the NVIDIA proxy (11 Dec, 17:45-20:56 UTC)

| Task | Passed | Calls (errors seen by Pi) | Reference $ | Proxy: 429s waited out | Ended |
|---|---|---|---|---|---|
| copier | no | 94 (0) | $0.0309 | 66 | AgentTimeoutError (50 min) |
| pyinfra | no | 156 (0) | $0.0994 | 77 | AgentTimeoutError |
| ytmusicapi | no | 127 (0) | $0.1069 | 75 | AgentTimeoutError |
| fusesoc | yes | 26 (0) | $0.0069 | 14 | finished |
| hermes-webui | (invalid, see below) | 50 (0) | $0.0345 | 35 | finished |

The proxy turned every NVIDIA error into a wait: Pi saw 0 failed calls in 453. Three tasks ran out of time under
the waiting (NVIDIA's free endpoint was congested all evening).

**hermes-webui: our harness broke the verifier.** hermes-webui runs its own server on port 8787 and its test server
on port 8788, the two ports our proxies used. The NVIDIA proxy held 8788 and was still running when the verifier
ran, so all 8 tests errored with "Test server on port 8788 did not start within 20s" (the agent hit the same error
during its run). That is not a result about Nemotron, so the job is kept as evidence
(`jobs/_portclash-B-nesquena__hermes-webui-330`) and B-hermes is rerun with the proxies on ports 47187/47188.
Rule applied (and for any later case): a trial is rerun only when our own harness made the verifier unable to run
the task's tests.

A-hermes ran with only the Gemini proxy on 8787 (no NVIDIA proxy yet). Its verifier started the test server on
8788 normally (4 passed, 4 failed), so A's result stands as decided. The agent's run may still have been affected
where the app's own server needed 8787; RESULTS.md says so.

**B-hermes rerun (20:57-21:10 UTC, proxies on 47187/47188):** not passed, a valid result this time: the verifier
started the task's test server and ran the tests (3 passed, 5 failed). 55 calls, 0 errors seen by Pi, reference
$0.0258. **Config B final: 1/5** (fusesoc).

## Best (12 Dec, from 05:36 UTC)

Before Best the Gemini key was replaced by a key from a **new Google Cloud project** (the old key had been exposed in
a practice run; Gemini counts the 500 requests a day per project, so the new project starts with a fresh quota).
Same model (`gemini-3.5-flash-lite`) and same free tier; one test request answered at 05:35. A and B ran on the old
key. Best runs with policy 1.3.0, both proxies on 47187/47188.

**Best results (05:36-06:21 UTC):** 1/5 (copier). All five verifiers ran the tests. 0 NVIDIA 429s in any Best trial
(B last night: 14-77 per task).

## Extra B run, same hours as Best (12 Dec, from 06:25 UTC): `jobs/B2-*`

Decision (12 Dec, before seeing any B2 result): Best ran with no NVIDIA throttling and B with heavy throttling, so
Best vs B partly measured NVIDIA's load at different hours. We run B once more on all five tasks right after Best.
**The official B result stays the run above;** B2 is reported next to it as "B, same hours as Best", never instead.
Same harness as Best (proxies on 47187/47188), same old NVIDIA key.

**B2 results (06:21-08:18 UTC):** 0/5. NVIDIA 429s waited out: copier 0, pyinfra 75, ytmusicapi 45, fusesoc 18,
hermes 52 (190; last night 268). One timeout (pyinfra: an alternating loop of `finish {}` and `echo "Fix complete"`,
519 of 583 calls). All verifiers ran the tests. Reported next to the official B, not instead of it.
