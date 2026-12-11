# pi-route policy, in plain words

pi-route sits inside the Pi coding agent. Before every request Pi sends to a language model, pi-route decides
**which model answers** and **how hard it thinks** ("effort"). This page says what it decides and why, rule by rule.
The rules live in one file, [plugin/policy.yaml](plugin/policy.yaml) (version **1.3.0**). Each rule has a short
name like `UP-1`. That name appears in every decision pi-route writes down, so you can always see which rule made a
choice.

## The two models and the four levels

| Model | Role | List price per 1M tokens (in / out) |
|---|---|---|
| Gemini 3.5 Flash Lite (Google) | **strong**: better, dearer | $0.30 / $2.50 |
| Nemotron 3.5 Lightning (NVIDIA) | **cheap** | $0.05 / $0.16 |

pi-route works with four levels ("tiers"). A higher tier costs more and should do better.

| Tier | Model | Effort |
|---|---|---|
| 1 | cheap | low |
| 2 | cheap | high |
| 3 | strong | medium |
| 4 | strong | high |

We use free tiers, so we pay nothing. The prices are published list prices. pi-route uses them to compare choices
and to report what a run *would* have cost.

## The shape of a task: plan strong, build cheap

1. **ST-1, start strong.** Every task starts on the strong model (tier 3). It reads the code and plans.
2. **DN-1, hand over.** After the strong model's first successful edit, or after 8 planning requests, the task moves
   to the cheap model (tier 1) for the rest of the work. The move is priced first (see "Every switch is priced").
3. From then on, the rules below move the task up and down.

Why this shape: Google's Gemini refuses a conversation in which another model has already used tools in the same
"turn" (the rule we call **XP-1**). So within one turn, moving from strong to cheap is always possible, but moving
back up is not. Starting strong puts the expensive model where it helps most, on understanding the problem.

## When pi-route moves a task up

Any one of these moves the task up **one** tier:

| Rule | Plain words |
|---|---|
| UP-1 | 2 commands failed in the last 3 requests |
| UP-2 | the tests fail after an edit |
| UP-3 | the same file has been edited 3 times or more |
| UP-4 | 6 requests in a row without an edit or a new test result |

On top of these rules, an **advisor** (the "engine") suggests a tier from the same signals. pi-route follows its
advice only when the advisor is confident enough. Our advisor is called `rules`: it is a fixed formula, with no AI
model inside, so it is free, instant, and the text of a task cannot sway it. A second advisor, `judge`, asks the
cheap model instead. You can swap between them by changing one line, `engine: name:`, and nothing else changes.
We use `rules` (see DESIGN.md for why).

## When pi-route moves a task down

| Rule | Plain words |
|---|---|
| DN-2 | 5 requests in a row went without any failed tool, so one tier down |
| LT-1 | the last answer took longer than 20 seconds, so less effort on the same model |
| CE-1 | the task's list-price cost passed $0.25, so at most tier 2 |

## When pi-route refuses to move

Moving costs something: the provider's memory of the conversation (the "cache") is lost when the model changes,
so the next request is paid at full price. These rules keep the current tier:

| Rule | Plain words |
|---|---|
| NS-1 | fewer than 2 requests since the last change |
| NS-3 | a move **down** waits until the current tier has served 5 requests (up fast, down slowly). In our practice runs, a single failed command pushed the effort up and the next clean request pulled it down again: 13 changes in 2 tasks; replayed with NS-3, 7. (A later real run still changed effort 15 times in 88 requests; on NVIDIA an effort change keeps the cache, so it costs nothing extra.) NS-3 never delays CE-1, LT-1 or HB-1. |
| NS-2 | a move to a cheaper model is skipped if its saving would not pay back the lost cache within 4 requests |

## Every switch is priced

Before any change, pi-route works out what the next request would cost if it stays and if it switches, and how many
later requests the switch needs to pay for itself. It writes the numbers down next to the decision, and after the
request it writes down what the provider actually reported.

Real example (practice task freezegun, request 9, the DN-1 hand-over): staying on Gemini, $0.000339; switching to
Nemotron, $0.000341. The switch costs $0.0000018 more now and saves about $0.00046 on every later request, so it pays
back after 1 request. Nemotron then reported 7,008 uncached input tokens, $0.000350, which is 2.6% above the estimate.

## Floors: work that must use the strong model

| Rule | Plain words |
|---|---|
| FL-1 | a file under a folder named `payments` or `auth` needs at least tier 3 |

Floors are applied **last**, after every other rule and after the advisor, and they can only raise the tier. Nothing
in a task's text can lower them. If the strong model cannot be used at that moment (XP-1), pi-route **blocks** the
cheap model's edit of that file and says why. The edit must then be made by the strong model (HB-1 or DL-1 below).

## Getting the strong model back

| Rule | Plain words |
|---|---|
| HB-1 | if the rules have wanted the strong model for 8 requests in a row and XP-1 kept it out, pi-route adds **one** short, visible note to the conversation. A note counts as a new turn, so the next request goes to the strong model, and it stays there for at least 5 requests (NS-3). At most once per task. |
| DL-1 | the model can hand a piece of work to a fresh helper session (the `delegate` tool). The helper sees only a written description (goal, files, facts, constraints, how to check it is done) and runs on the strong model, or at the floor tier for protected files. A delegation is refused when the main session is already on the strong model. |

## When things go wrong

| Rule | Plain words |
|---|---|
| FB-1 | Gemini failed twice in a row (busy, or over its limit), so the request goes to the cheap model |
| LP-1 | the same command gave the same output 5 times in a row, so pi-route stops the run. The task's tests still run afterwards. (In one practice run the cheap model called a tool that does not exist 497 times.) |

If [plugin/policy.yaml](plugin/policy.yaml) has a typo or a missing setting, pi-route does **not** guess. It refuses
to route, sends everything to the strong model, and says so on screen and in the log.

## What you see, and how to turn it off

- A one-line notice each time a decision changes something, e.g. *"call 9: gemini → nemotron (low). Why: DN-1 …;
  priced: switch $0.00034 vs stay $0.00034"*.
- `/route` lists the latest decisions in plain words. `/route receipt` shows the run's model mix, cost at list
  prices, cache use, switches and delegations, and an estimate of the cost if every request had gone to Gemini.
- `/route off` pins one model (Gemini, or `/route off cheap` for Nemotron) and stops all routing. `/route on` turns
  it back on.

## Where each rule is in the code

| Rule | Code |
|---|---|
| ST-1 | [plugin/src/policy.ts:75](plugin/src/policy.ts#L75) |
| FB-1 | [plugin/src/policy.ts:86](plugin/src/policy.ts#L86) |
| DN-1 | [plugin/src/policy.ts:102](plugin/src/policy.ts#L102) |
| UP-1 … UP-4 | [plugin/src/policy.ts:111](plugin/src/policy.ts#L111); signals in [plugin/src/signals.ts](plugin/src/signals.ts) |
| DN-2 | [plugin/src/policy.ts:116](plugin/src/policy.ts#L116) |
| LT-1 | [plugin/src/policy.ts:129](plugin/src/policy.ts#L129) |
| HB-1 | the note: [plugin/src/index.ts:180](plugin/src/index.ts#L180); the next call to the strong model: [plugin/src/policy.ts:141](plugin/src/policy.ts#L141) |
| CE-1 | [plugin/src/policy.ts:149](plugin/src/policy.ts#L149) |
| NS-1, NS-3, NS-2 | [plugin/src/policy.ts:160](plugin/src/policy.ts#L160), [:164](plugin/src/policy.ts#L164), [:169](plugin/src/policy.ts#L169) |
| XP-1 | [plugin/src/policy.ts:185](plugin/src/policy.ts#L185) |
| FL-1 | [plugin/src/policy.ts:191](plugin/src/policy.ts#L191) (the decision); edit block in [plugin/src/index.ts:284](plugin/src/index.ts#L284) |
| LP-1 | [plugin/src/index.ts:164](plugin/src/index.ts#L164) |
| DL-1 | [plugin/src/delegate.ts:88](plugin/src/delegate.ts#L88) |
| advisors | [plugin/src/engines/rules.ts:29](plugin/src/engines/rules.ts#L29), [plugin/src/engines/judge.ts:50](plugin/src/engines/judge.ts#L50) |
