# Governed relationship recovery

C51 connects a saved relationship care proposal to one internal recovery-offer
draft under explicit Manager authority. C52 adds the invited hosted compatibility
layer and independent Supabase Cron supervision. Local release evidence is
retained below; the current hosted rollout is documented in
[the hosted runbook](33_HOSTED_MVP.md).

## Product behavior

A current delivery-recovery suggestion shows a canonical product and fixed 10%
quote. A Manager reviews the exact preview and authorizes one draft. The worker
creates it as the relationship agent, saves an execution receipt, and waits for
the existing separate Manager offer decision. The customer must still approve
any simulated purchase with fresh, exact consent.

Authorization is bounded to one case/proposal, one product, one item and one
effect. It lasts no more than 24 hours or the objective deadline. An unused grant
can be cancelled. A new key cannot renew the same proposal. Pause preserves the
original unconsumed grant; stop, withdrawal, expiry or a definitive source/policy
failure ends it. No notes or model output can increase that authority.

The execution view distinguishes the saved grant, draft receipt, offer decision
and customer purchase receipt. Its status follows the exact linked offer and
order, including after the care proposal leaves the current slot. A completed
recovery purchase is not evidence that the original shipment was delivered or
resolved. While the linked offer awaits action, the observer waits rather than
proposing the same care work repeatedly.

## Runtime and boundaries

The capability is off by default. It requires both
`AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED=true` and a persisted Manager grant.
It is available in the local workspace or the explicitly enabled invited hosted
runtime; the managed compatibility schema and authenticated staff binding are
required in the latter. Browser polling reads status; it does not execute the
grant. The private relationship worker processes a ready atomic action without
adding a provider phase. The invited release uses a separate private execution
Cron job, processing at most one ready grant per minute. An existing observer
objective waits for its next saved check; reporting an issue does not move that
check earlier. Staff can explicitly choose Check now when an immediate review
is needed.

Customer sends and real payments remain disabled during verification. Preparing
a draft itself creates no notification job. For the local runtime, after building
the production artifact, run it without resetting saved activity:

```sh
AMBASSADORS_RELATIONSHIP_AGENT_ENABLED=true \
AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED=true \
AMBASSADORS_RECOVERY_OFFERS_ENABLED=true \
AMBASSADORS_LOCAL_TELEGRAM_ENABLED=false \
AMBASSADORS_DURABLE_WORKFLOWS_ENABLED=false \
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
npm run demo -- --scenario=skincare --production
```

Optional model planning has its own flag, budget and Manager mode choice; see
[the planner runbook](29_MODEL_PLANNING.md). Execution cannot enable it.

Canonical recovery checks still determine price, budget, availability, release
eligibility and offer scope. Manager offer approval and customer consent are
independent. Historical offer snapshots remain compatible; existing apparel and
skincare activity must survive upgrades unchanged.

See the C51 ADR in [API contracts](03_API_CONTRACTS.md), the
[agent build ledger](28_AGENT_BUILD_LEDGER.md), and
[hosted-readiness assessment](31_HOSTED_READINESS.md).

## Verification — November 1, 2026

Node 24 full suite: **2,429 passed**, 114 environment-dependent skips. Typecheck,
production build and diff checks passed. Existing planner and knowledge SQL
verifiers also passed against the new runtime: two trials of 22 and 37 cases,
respectively, with no live provider calls.

The execution verifier passed **two clean trials of 40 cases**. Actual worker
subprocesses call the real processor through a local HTTP-to-SQL test adapter.
The tests cover both receipt-backed purchase journeys, lost responses/restart,
duplicate workers, real lock waits, pause/stop/revoke/expiry, current authority,
quote/stock/feedback/entitlement changes, legacy snapshots, apparel compatibility,
reinstall and exact linked-offer history. A canonical C49 model-plan preparation
uses one scripted count/generation envelope per trial (500 input/40 output),
then creates a real care proposal and plan-linked Manager grant. Context
corrections and a model-mode change preserve that grant; execution uses no
additional model generation. This proves the handoff, not real-model
understanding. Actual provider calls are zero.

The separate browser rehearsal used a new owned database, a production Next
build, real PostgREST and the private worker on `localhost:3017`. Jordan's
$14 Soft Reset Travel selection became a $12.60 one-item draft, a separate
Manager-approved offer and an explicitly consented simulated purchase. The order
`e7cfd159-343e-4089-8493-05dde47b62f3` and receipt
`c058ad3e-cf54-4a57-85c1-35434f9d5cfd` were saved live in that disposable fixture.
At 03:28:56 PST the next natural fifteen-minute wake advanced checks from two
to three, observed that purchase, and returned to waiting. No manual Check now
or fixture clock change was used for this outcome observation. Grant, draft,
order and receipt counts did not increase again; model calls stayed zero.

Maya independently received a Daily Dew Essence recovery preview at $28.80,
based on her different routine and purchase history. Preview and outcome source
evidence fit at 375/768/1440 widths without document overflow. Later copy-only
and navigation polish passed focused UI tests and the final production build.
No recovery/delay delivery attempt or workflow model start occurred. The
temporary browser tab/processes and owned database were removed after proof.

The retained `127.0.0.1:3016` product was upgraded without a reset. A real Next
Manager session/read verified execution availability, Maya's original objective
and deadline, the reviewed business note, and her unused model budget. All six
commerce fingerprints, five orders and five receipts were unchanged. Jordan's
exact original presentation-only note sentence was removed through the canonical
versioned context API; preferences, consent, beauty facts and budget were
verified unchanged.

Evidence is under ignored `output/relationship-execution/`: verifier output,
browser natural-wake snapshots, effect counts, layout measurements, screenshots
and retained-production proof. Customer sends and real payments were disabled.
The existing 179.92-second backup recording and separate presenter script remain
intact; the recording covers the core product story rather than this new agent
extension. This C51 record did not verify hosted operation or weeks of real
customer outcomes. The subsequent hosted evidence is recorded separately in
[the hosted runbook](33_HOSTED_MVP.md); fictional cases do not establish customer
retention lift or weeks of operation.

Reproduce the provider-free verifier with local PostgreSQL on port 54329:

```sh
PATH=/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/opt/node@24/bin:$PATH \
node scripts/verify-relationship-execution.mjs \
  --confirm-disposable-db ambassadors_relationship_execution_test
```

It refuses an existing target and drops only its own newly created database.
Never reuse the retained skincare database for these tests.
