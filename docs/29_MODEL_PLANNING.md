# Bounded relationship planning

C49 extends the persistent C48 observer with one bounded model decision per
materially new eligible context. The model selects a canonical care candidate
or an optional wait. Eligibility, source validity, budgets, customer permissions
and application authority remain server-controlled. It has no messaging,
discount-approval or purchase capability.

## Local operation

The feature is off by default. With existing configured OpenAI access, start the
local workspace with the two independent relationship flags:

```sh
AMBASSADORS_RELATIONSHIP_AGENT_ENABLED=true \
AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED=true \
AMBASSADORS_LOCAL_TELEGRAM_ENABLED=false \
AMBASSADORS_DURABLE_WORKFLOWS_ENABLED=false \
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
npm run demo -- --scenario=skincare --production
```

Build `.next-skincare-build` first as described in the skincare runbook. Keep
other reply/ingress/provider flags disabled when rehearsing. This ordinary
startup preserves existing activity and does not reset the scenario.

Open a customer with an active relationship objective. Manager can choose
**Enable model planning**. This stores mode approval and a receipt without
calling the model. A later due evaluation or explicit Check now prepares a
planning attempt only when a new eligible source exists. New facts with no
permitted care action do not consume a model turn. Operator cannot enable or
disable this mode. Manager can choose **Use care rules** without resetting
consumed or reserved budgets or erasing model history.

The Current plan section distinguishes model selection from deterministic policy
validation. The care suggestion itself states whether it was model-selected or
selected by care rules. Public summaries and proposed checkpoints come from
validated canonical data; raw chain of thought and provider payloads are not
shown. Source revisions and times are expandable. Times include their zone so
future wakeups remain understandable across daylight-saving transitions.

## Fixed limits

| Limit | Per objective |
| --- | --- |
| Planning attempts | 4 |
| Provider requests | At most 4 counts and 4 generations |
| Input per generation | 6,000 tokens, counted before generation |
| Output per generation | 600 tokens |
| Total generation-token capacity | 26,400 |
| Estimated cost ceiling | 30,000 micros ($0.03), using the saved rate card |
| Count / generation timeout | 3 seconds / 8 seconds |

The pinned model is `gpt-5.4-mini-2026-03-17`, with standard service tier,
`store:false`, no previous-response/conversation state, and no SDK retries.
The versioned rate estimate uses the [official standard text-token prices](https://developers.openai.com/api/docs/models/gpt-5.4-mini)
verified November 1, 2026. Cached input is conservatively counted at full input
rates. The ceiling is an application estimate rather than an invoice guarantee;
request and token limits are independently enforced.

Reservations are saved before I/O. Known provider usage is recorded before
choice validation, including invalid or stale responses. An uncertain result
holds unresolved capacity and cannot receive an automatic replacement call.
The UI can refresh saved status; it does not provide a fresh model retry button.
Exact mode-command recovery works even after runtime/provider disablement.

## Verification — November 1, 2026

The final Node 24 suite passed **2,325 tests** with 112 environment-dependent
skips. Typecheck, production build and diff checks passed. Exact-head Linux CI
passed on the exact release head; PR #98 merged as `c25025f`.

Two clean disposable database trials passed 22 cases each, covering real
canonical second-candidate selection, unchanged-input deduplication, source and
consent changes, raw-output binding, urgent-wait rejection, known/partial/invalid
spend, input and actual-usage limits, epoch/fence controls, concurrent reservation,
phase recovery, real worker-process restart and lost HTTP responses. They used
scripted provider results and no external provider calls.

Thirty-nine SDK/transport tests cover actual request shapes, count/generation
payload identity, bounded body reads, strict choices and malformed provider
output while retaining known usage. Mounted UI tests cover Manager scope,
immutable mode-command recovery, source evidence, known/reserved budgets,
unknown/stale results, deterministic fallback attribution, and DST display.

A separately authorized single fictional live check passed through the real
processor, real OpenAI SDK and canonical disposable SQL transport:

- One count request and one generation; no SDK retry.
- Model `gpt-5.4-mini-2026-03-17`; 493 input and 83 output tokens.
- Validated `fulfillment_review` choice applied to its exact canonical source.
- Known estimated cost: 744 micros ($0.000744); unresolved reservations: zero.
- Orders, receipts, inventory, cases, playbooks and other workflow/task records
  were unchanged by observation/planning after fixture preparation.
- No customer message, recovery approval or payment occurred.
- The owned disposable database was removed after success.

The transport adaptation supplies SQL RPCs directly; it does not itself prove
Next.js authentication. The production app check separately exercised the real
Manager mode action and background worker. Maya's original objective/deadline
were retained; model mode was enabled through the UI, and a subsequent evaluation
correctly made no provider request because her recent purchases and resolved
issues provided no new eligible action. Four model turns and the full budget
remained available. This is different evidence from the live isolated case.

Local artifacts are under ignored `output/relationship-planner/`:
`verification.json`, `live-intent.json`, `live-prepared.json`,
`live-verification.json`, and production/layout proof. The immutable exclusive
live intent prevents a second invocation, including after an unknown outcome.
Never delete it to conceal or blindly retry a previous provider request.

The canonical provider-free verifier is:

```sh
PATH=/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/opt/node@24/bin:$PATH \
node scripts/verify-relationship-planner.mjs \
  --confirm-disposable-db ambassadors_relationship_planner_test
```

The opt-in live test requires its two exact confirmation environment values and
already configured access. It never loads or writes a key itself. Do not invoke
it again as an ordinary test; preserve the successful intent and evidence.

## Remaining work

C49 uses a minimized profile, purchase/issue and workflow snapshot. C50 adds
[reviewed knowledge and feedback/reply retrieval](30_REVIEWED_KNOWLEDGE.md), with
corrections and expiry. Outcome-driven governed execution is the next increment. Current mode is
local-only; neither hosted operation nor weeks of real customer behavior is
established by these checks.
