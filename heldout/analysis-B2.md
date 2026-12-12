**Actual spend is $0** for every configuration (both models on free tiers). The other $ columns are
**reference spend**: the same tokens at the published list prices in `plugin/prices.yaml` (input x input
price + cached input x cached price + output x output price). It is an estimate of what the run would
have cost, not money saved.

| Config | Passed | Actual $ | Reference $ (all tasks) | Reference $/passed task | uncached in | cached in | output | Cache hit rate | Median latency/call | Wall-clock/task (median) | Switches (model / effort) | Delegations | Calls (errors) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| B | 0/5 | $0 | $0.4486 | n/a | n/a | n/a | n/a | 96.7% | 1.9 s | 1081 s | 0 / 0 | 0 | 911 (0) |

Per task:

| Config | Task | Passed | Calls (L1+L2, errors) | Reference $ | Cache hit | Switches | Delegations | Notes |
|---|---|---|---|---|---|---|---|---|
| B | copier-org__copier-2646 | no | 135+0 (0) | $0.0669 | 96% | 0 / 0 | 0 |  |
| B | nesquena__hermes-webui-330_interface | no | 81+0 (0) | $0.0416 | 96% | 0 / 0 | 0 |  |
| B | olofk__fusesoc-776_interface | no | 34+0 (0) | $0.0070 | 86% | 0 / 0 | 0 |  |
| B | pyinfra-dev__pyinfra-1679_interface | no | 583+0 (0) | $0.2825 | 97% | 0 / 0 | 0 | Harbor: AgentTimeoutError |
| B | sigma67__ytmusicapi-909_interface | no | 78+0 (0) | $0.0506 | 96% | 0 / 0 | 0 |  |
