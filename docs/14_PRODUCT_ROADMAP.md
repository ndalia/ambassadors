# Product-building loop

The working demo has customer context, guarded commerce, real Telegram cards, optional OpenAI explanations and a human resolution loop. Product development now focuses on completing those lifecycles through interruptions, customer choices and operational review.

## Cycle 1 — Durable purchase follow-through

A committed commerce receipt atomically creates one decision per purchase workflow. Checkout returns independently of model/provider latency. A separate bounded worker claims jobs, preserves checkpoints, and rechecks current contact policy before effects. Staff can inspect the source order, current step, attempts, safe events and provider receipt. Ambiguous provider work needs attention and never automatically resends.

Acceptance: worker stopped during purchase, process restart, concurrent claims, operator-completed order, stale-worker fencing, policy withdrawal before delivery, ambiguous send, and foreign-customer access. Verify SQL records, API results and visible UI agree.

Verified locally on 2026-10-28: checkout completed with the worker paused; both queued decisions survived storefront refresh. Resuming produced one accepted confirmation, one saved ready model result and one accepted introduction with three accepted product cards, all on attempt one. Killing the idle worker caused the launcher to replace it while the app remained healthy; receipt counts did not change. SQL rollback regression covers the operator completion path, fencing, policy/flag changes and ambiguous outcomes; a two-process database check demonstrated distinct concurrent claims. The combined suite passed 700 tests with 107 environment-dependent skips, plus typecheck and production build. A separate clean-database bootstrap attempt could not start PostgreSQL because the sandbox denied shared-memory allocation; no live database was reset.

## Cycle 2 — Customer-owned channel identity

Replace the single configured demo recipient with explicit verified customer-to-chat bindings. Persist contact purpose, revision and revocation; bind queued sends to a contact revision and recheck before delivery. Provide connect, inspect and unlink flows with no secrets in the browser or event log.

Acceptance: two customer bindings route to distinct verified conversations, relinking/unlinking invalidates old queued work, forged/expired linking challenges fail, and shared demo-chat behavior remains explicit and bounded.

## Cycle 3 — Complete support recovery

Turn shipment recovery from a preview into an order-bound case: explicit delay event, matching alternatives, versioned manager decision, durable notification, fresh customer purchase consent, and a simulated replacement receipt. Revalidate price, stock, budget and contact permission; edits invalidate approval.

Acceptance: create/replay delay event, approve/reject only as manager, concurrent/stale decisions, price or inventory changes, revoked contact/consent, idempotent replacement and evidence-backed case closure.

## Review loop

For each cycle: inspect the owning source, agree the smallest additive contract, implement in owned paths, run meaningful negative and interruption tests, inspect the actual UI, obtain an independent Astra review, repair concrete findings, and commit/push/merge the verified slice. Keep the existing demonstration working between cycles.

Hosting, production identity/channel onboarding, merchant/carrier integrations and real payment processing require their own verified rollout. A completed local slice does not establish those capabilities.
