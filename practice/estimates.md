# Pricer estimate vs reported usage (practice, 11 Dec 2026) - plan step 4.5

Every switch decision in the two Best practice runs. The estimate is made in `route()` before the call
(`route_decision.estimate`); the reported figures are the `usage_reported` record of the same call.
Input $ only (the estimate prices the prompt; output is unknown before the call). List prices, plugin/prices.yaml.

| Job | Call | Kind | Est. prompt tokens | Reported prompt tokens | Est. input $ | Reported input $ | Reported cached tokens |
|---|---|---|---|---|---|---|---|
| best-practice-1 | 5 | cache_lost | 4,950 | 4,957 | 0.001485 | 0.001487 | 0 |
| best-practice-1 | 9 | cache_lost | 6,824 | 7,008 | 0.000341 | 0.000350 | 0 |
| best-practice-1 | 15 | effort_keeps_cache | 8,542 | 8,560 | 0.000088 | 0.000090 | 8,448 |
| best-practice-1 | 17 | effort_keeps_cache | 9,164 | 9,191 | 0.000099 | 0.000122 | 8,448 |
| best-practice-1 | 19 | effort_keeps_cache | 10,052 | 10,081 | 0.000117 | 0.000166 | 8,448 |
| best-practice-1 | 26 | effort_keeps_cache | 14,642 | 14,660 | 0.000163 | 0.000226 | 12,672 |
| best-practice-2 | 7 | cache_lost | 7,069 | 7,902 | 0.002121 | 0.002371 | 0 |
| best-practice-2 | 9 | cache_lost | 8,856 | 9,010 | 0.000443 | 0.000450 | 0 |
| best-practice-2 | 11 | effort_keeps_cache | 10,835 | 10,922 | 0.000147 | 0.000208 | 8,448 |
| best-practice-2 | 15 | effort_keeps_cache | 12,597 | 12,616 | 0.000136 | 0.000208 | 10,560 |
| best-practice-2 | 17 | effort_keeps_cache | 12,852 | 12,868 | 0.000131 | 0.000137 | 12,672 |
| best-practice-2 | 29 | effort_keeps_cache | 15,648 | 15,662 | 0.000164 | 0.000192 | 14,784 |
| best-practice-2 | 31 | effort_keeps_cache | 16,582 | 16,659 | 0.000185 | 0.000242 | 14,784 |
| best-practice-2 | 43 | effort_keeps_cache | 19,371 | 19,387 | 0.000201 | 0.000209 | 19,008 |
| best-practice-2 | 45 | effort_keeps_cache | 20,113 | 20,132 | 0.000207 | 0.000246 | 19,008 |
| best-practice-2 | 47 | effort_keeps_cache | 21,336 | 21,356 | 0.000225 | 0.000223 | 21,120 |
| best-practice-2 | 49 | effort_keeps_cache | 21,616 | 21,640 | 0.000220 | 0.000237 | 21,120 |

**Findings**

- Prompt size: estimates are 0.1-11% below the reported size (largest gap: a 2K-token new tool result).
- Switches that lose the cache: input $ within 0.6-11%.
- Effort changes on NVIDIA (cache kept): input $ up to 40% low. NVIDIA reports cached tokens only in whole
  blocks of **2,112 tokens** (8,448 = 4 x 2,112; 10,560 = 5x; 12,672 = 6x; 14,784 = 7x; 19,008 = 9x;
  21,120 = 10x), so the last partial block is billed as uncached. The pricer assumed the whole prefix is
  cached. Phase 5: round the cached prefix down to a multiple of 2,112 for NVIDIA.
- The amounts are tiny (fractions of a cent per call); the decision (switch or stay) would not have changed.
