# Product-building loop

The working demo has customer context, guarded commerce, real Telegram cards, optional OpenAI explanations and a human resolution loop. Product development now focuses on completing those lifecycles through interruptions, customer choices and operational review.

## Cycle 1 — Durable purchase follow-through

A committed commerce receipt atomically creates one decision per purchase workflow. Checkout returns independently of model/provider latency. A separate bounded worker claims jobs, preserves checkpoints, and rechecks current contact policy before effects. Staff can inspect the source order, current step, attempts, safe events and provider receipt. Ambiguous provider work needs attention and never automatically resends.

Acceptance: worker stopped during purchase, process restart, concurrent claims, operator-completed order, stale-worker fencing, policy withdrawal before delivery, ambiguous send, and foreign-customer access. Verify SQL records, API results and visible UI agree.

Verified locally on 2026-10-28: checkout completed with the worker paused; both queued decisions survived storefront refresh. Resuming produced one accepted confirmation, one saved ready model result and one accepted introduction with three accepted product cards, all on attempt one. Killing the idle worker caused the launcher to replace it while the app remained healthy; receipt counts did not change. SQL rollback regression covers the operator completion path, fencing, policy/flag changes and ambiguous outcomes; a two-process database check demonstrated distinct concurrent claims. The combined suite passed 700 tests with 107 environment-dependent skips, plus typecheck and production build. A separate clean-database bootstrap attempt could not start PostgreSQL because the local system had exhausted PostgreSQL shared-memory allocation capacity, including with an escalated disposable PostgreSQL 17 attempt; no live database was reset.

## Cycle 2 — Customer-owned channel identity

Replace the single configured demo recipient with explicit verified customer-to-chat bindings. Persist contact purpose, revision and revocation; bind queued sends to a contact revision and recheck before delivery. Provide connect, inspect and unlink flows with no secrets in the browser or event log.

Acceptance: two customer bindings route to distinct verified conversations, relinking/unlinking invalidates old queued work, forged/expired linking challenges fail, and shared demo-chat behavior remains explicit and bounded.

Verified locally on 2026-10-28: the private schema installs twice; four rollback-only SQL groups pass for linking, workflow authorization, actual parent/child reservations and callbacks, and durable jobs. The Node 24 suite passes 726 tests with 108 environment-dependent skips; typecheck and production build pass. Mounted UI tests reproduce StrictMode and lost-response recovery. In the running storefront, Priya's connection purpose was narrowed and restored, and Alex did not inherit the shared recipient. The user completed Alex's real private `/start` proof and browser confirmation; the stored contact is active and verified. Alex's existing transactional-only message preference remained unchanged. Connecting created no new workflow jobs or outgoing messages. Distinct destination routing and stale binding denial are covered with synthetic contacts; two live customer conversations were not exercised.

## Cycle 3 — Complete support recovery

Turn shipment recovery from a preview into an order-bound case: explicit delay event, matching alternatives, versioned manager decision, durable notification, fresh customer purchase consent, and a discounted simulated purchase receipt. Start with one same-color product, a fixed ten-percent offer, quantity one and online fulfillment. Revalidate price, stock, budget and contact permission; edits invalidate approval. The promotional offer requires proactive contact permission and the customer explicitly approves its final price.

Acceptance: create/replay delay event for an explicit completed order, approve/reject only as a separate manager, concurrent/stale decisions, price or inventory changes, revoked contact/consent, idempotent discounted checkout and evidence-backed case closure. Approved offer pricing must be resolved inside canonical commerce from the consent binding; never alter catalog prices or trust caller-supplied discounts.

Verified locally on 2026-10-28: Maya's completed cream cardigan order produced a cream trench offer; manager approval generated one Telegram acceptance receipt, and the storefront completed a fresh-consent purchase at $115.20 while catalog price stayed $128. Alex's olive vest produced an olive overshirt offer at $88.20. His transactional-only preference suppressed the proactive offer and personalized follow-up while preserving the order confirmation. Two real database sessions raced separate consents for Alex's offer: one checkout committed, the other was denied, one stock unit was consumed, and replay returned the original receipt. The resulting fictional orders are retained for inspection. The Node 24 suite passed 761 tests with 108 environment-dependent skips; typecheck and production build passed. Recovery commerce, notification, durable-job and Telegram contact rollback regressions passed against the running database, and the private schema installed twice. Astra reviewed the final implementation and fixes. Clean-cluster bootstrap remains blocked by local PostgreSQL shared-memory allocation capacity; hosted GitHub CI remains blocked by account runner availability.

## Cycle 4 — Customer replies with accountable review

Record private Telegram text replies against the exact accepted outgoing message, not the current dashboard selection or a shared chat's guessed identity. Show a separate customer-replies inbox with immutable text, source receipt, explicit operator review/resolution and audit. Keep customer-context edits separate and intentional; do not automatically extract preferences or change contact permission.

Acceptance: duplicate updates/messages, shared-chat attribution, revoked contact, ambiguous/unknown source, group or non-text messages, source-message acceptance after partial card failure, intake failure before cursor advancement, stale or repeated operator review and safe cross-customer UI transitions.

Verified locally on 2026-10-28: the user sent a real threaded Telegram reply to Alex's order confirmation. It appeared under Alex with the correct order reference, then UI review and resolution persisted versions two and three, three audit records and two replay receipts. Opening customer context selected Alex; his existing olive/weekend-trip preferences and transactional-only messaging were preserved. Unthreaded messages were intentionally unassigned. The private schema installed repeatedly and the rollback SQL regression passed, including contact withdrawal, attribution, deduplication, CAS and reset ownership of private replay content. Full Node 24 tests passed 781 with 108 environment-dependent skips; typecheck and production build passed. Astra independently reviewed the implementation. Fixed aggregate intake diagnostics contain no message text or identifiers.

## Cycle 5 — Zapier customer updates

Use Zapier as the integration layer. The first requested event is a customer update that changes saved preferences and current recommendations. Authenticate the connection, map the exact customer, preserve consent and message choices, deduplicate events, reject changed replays and stale updates, and expose an applied receipt. Start with an existing customer and explicit preference fields; broader commerce imports and external actions need their own contracts.

Verified locally on 2026-10-28: an authenticated HTTP event updated fictional Alex's styles, colors and budget; his top recommendation changed from the charcoal hoodie to the olive Utility Trouser. Notes, consent and transactional-only messaging were preserved, with one brain/profile revision bump and no new workflow jobs. Exact replay returned its receipt; changed replay was denied; stale and conflicting events were recorded without applying. An actual open editor retained its draft during a source update, blocked stale saving, then explicitly reloaded the latest context. A same-size event also verified accepted no-op semantics. SQL installed twice and the rollback regression passed. Two real database sessions demonstrated both first-profile writer blocking orders; all four preference transactions rolled back and the nonce fixture was removed. This proves lock ordering, not a committed concurrent race; separate SQL checks cover committed serial outcomes. The full Node 24 suite passed 801 tests with 108 environment-dependent skips; typecheck and production build passed. Astra reviewed the backend and UI. Browser assets contained none of the configured Telegram, OpenAI or integration tokens. No cloud Zap was configured or delivered.

## Cycle 6 — Operator responses in Telegram

The next requested loop is a human operator sending a support response from the customer-replies inbox. Derive the destination from the incoming message's current verified contact, queue the exact human-authored response, preserve provider acceptance evidence, and correlate the customer's next reply. Keep messaging permission, profile changes and case resolution independent. Unknown send outcomes must block automatic retries and fresh-key duplicate sends.

Verified locally on 2026-10-28: the Operator queued a support acknowledgment against Alex's resolved incoming turn. The saved text and queued state survived page reload with the worker paused. Two real database sessions demonstrated one held claim/reservation and no competing claim; both transactions rolled back without changing the queued response. Resuming the worker produced one accepted Telegram response on attempt one, with one reservation and one acceptance record and verified chat/reply target. The incoming review remained resolved and no preferences changed. SQL installed twice; both the new lifecycle regression and prior customer-reply regression passed. Full Node 24 tests passed 826 with 108 environment-dependent skips; typecheck and production build passed. Astra found and rechecked the global Telegram-disable guard, which now prevents claim and send when off. Return-message attribution to accepted operator evidence is SQL-tested; the user's next live return turn is pending verification.

## Review loop

For each cycle: inspect the owning source, agree the smallest additive contract, implement in owned paths, run meaningful negative and interruption tests, inspect the actual UI, obtain an independent Astra review, repair concrete findings, and commit/push/merge the verified slice. Keep the existing demonstration working between cycles.

Hosting, production identity/channel onboarding, merchant/carrier integrations and real payment processing require their own verified rollout. A completed local slice does not establish those capabilities.

## Bar for a merchant pilot

The product should close one useful loop for a real merchant before expanding the number of agents or channels:

1. Import a merchant's catalog, stock, customer choices and order events through authenticated Zapier integrations. Authenticate requests, deduplicate deliveries, show source timestamps and reconcile missed events.
2. Authenticate staff and customers without local persona switching. Derive organization and role on the server, test tenant isolation, and keep an audit trail of every permission or policy change.
3. Route messages through verified customer-owned contacts. Support opt-out, contact changes, retention limits and deletion; do not turn a support contact into marketing permission.
4. Complete one support action and one sales action through approved merchant tools. Persist the proposal, decision, current price/stock checks, execution receipt and customer-visible result.
5. Measure outcomes against a baseline: successful resolutions, time to resolution, operator workload, recommendation choice rate, opt-outs and per-outcome model/message cost. Attribute metrics to actual receipts; separate fixture benchmarks from merchant outcomes.
6. Operate through failures: queue-age/error alerts, safe retry controls, dead-letter review, provider timeouts, backup/restore drills and a reproducible rollback. Test the supported hosted topology independently of the local launcher.

The distinguishing behavior is observable in the loop: a support event changes what the customer should receive, sales uses their actual current context, and a human's successful resolution can become a narrowly reviewed reusable procedure. More dashboard pages or model calls do not prove that behavior.
