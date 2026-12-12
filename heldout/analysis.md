**Actual spend is $0** for every configuration (both models on free tiers). The other $ columns are
**reference spend**: the same tokens at the published list prices in `plugin/prices.yaml` (input x input
price + cached input x cached price + output x output price). It is an estimate of what the run would
have cost, not money saved.

| Config | Passed | Actual $ | Reference $ (all tasks) | Reference $/passed task | uncached in | cached in | output | Cache hit rate | Median latency/call | Wall-clock/task (median) | Switches (model / effort) | Delegations | Calls (errors) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 3/5 | $0 | $1.2715 | $0.4238 | $0.2233 | $0.1047 | $0.0958 | 82.4% | 4.4 s | 820 s | 0 / 0 | 0 | 224 (29) |
| B | 1/5 | $0 | $0.2700 | $0.2700 | $0.0347 | $0.2109 | $0.0244 | 96.8% | 6.2 s | 3000 s | 0 / 0 | 0 | 458 (0) |
| Best | 1/5 | $0 | $0.4822 | $0.4822 | $0.1964 | $0.2198 | $0.0659 | 93.6% | 2.1 s | 574 s | 13 / 27 | 0 | 457 (9) |

Per task:

| Config | Task | Passed | Calls (L1+L2, errors) | Reference $ | Cache hit | Switches | Delegations | Notes |
|---|---|---|---|---|---|---|---|---|
| A | copier-org__copier-2646 | yes | 37+0 (1) | $0.1515 | 91% | 0 / 0 | 0 | Harbor: AgentTimeoutError |
| B | copier-org__copier-2646 | no | 94+0 (0) | $0.0309 | 95% | 0 / 0 | 0 | Harbor: AgentTimeoutError |
| Best | copier-org__copier-2646 | yes | 55+0 (0) | $0.0811 | 92% | 3 / 3 | 0 |  |
| A | nesquena__hermes-webui-330_interface | no | 50+0 (17) | $0.2059 | 80% | 0 / 0 | 0 | last call failed |
| B | nesquena__hermes-webui-330_interface | no | 55+0 (0) | $0.0258 | 95% | 0 / 0 | 0 |  |
| Best | nesquena__hermes-webui-330_interface | no | 45+0 (0) | $0.0480 | 91% | 1 / 5 | 0 |  |
| A | olofk__fusesoc-776_interface | yes | 47+0 (7) | $0.3233 | 65% | 0 / 0 | 0 |  |
| B | olofk__fusesoc-776_interface | yes | 26+0 (0) | $0.0069 | 89% | 0 / 0 | 0 |  |
| Best | olofk__fusesoc-776_interface | no | 72+0 (0) | $0.0493 | 91% | 3 / 11 | 0 |  |
| A | pyinfra-dev__pyinfra-1679_interface | yes | 28+0 (2) | $0.1065 | 86% | 0 / 0 | 0 |  |
| B | pyinfra-dev__pyinfra-1679_interface | no | 156+0 (0) | $0.0994 | 98% | 0 / 0 | 0 | Harbor: AgentTimeoutError |
| Best | pyinfra-dev__pyinfra-1679_interface | no | 66+0 (0) | $0.0469 | 90% | 3 / 4 | 0 |  |
| A | sigma67__ytmusicapi-909_interface | no | 62+0 (2) | $0.4842 | 87% | 0 / 0 | 0 |  |
| B | sigma67__ytmusicapi-909_interface | no | 127+0 (0) | $0.1069 | 97% | 0 / 0 | 0 | Harbor: AgentTimeoutError |
| Best | sigma67__ytmusicapi-909_interface | no | 219+0 (9) | $0.2569 | 95% | 3 / 4 | 0 | 3 failed calls reported usage ($0.0418, priced here, not in the receipt) |
