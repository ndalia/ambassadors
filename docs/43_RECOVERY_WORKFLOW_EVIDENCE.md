# Shipment recovery workflow evidence

The staff recovery detail at `/workflows/recovery/<caseId>` joins the reported
delay, original checkout evidence, current order state, exact offer decision,
current eligibility, bounded workflow jobs, redacted delivery receipts and
paged job events. Existing execution rules and approvals remain unchanged.

The additive reads work when recovery execution is disabled. Operators and
Managers can inspect evidence; customer sessions cannot use these staff routes.
The server verifies case/customer/order/run/receipt/offer ownership before
returning rows or counts. Internal checkpoints and provider response bodies are
not exposed. Provider acceptance, customer delivery and a purchase remain
different outcomes. The screen reports persisted rule/job/source revisions;
it does not invent an executable workflow version.

Verification includes a disposable SQL gate and a built Next/PostgREST/PG17
HTTP proof. The latter creates a fictional reported delay, separately proposes
and approves its offer, traverses tied job/event pages, checks a redacted unknown
delivery outcome, rejects customer/foreign-job access, and verifies that GETs
do not mutate state. It admits no SMS work or provider send. The release
manifest requires this proof; final CI binds it to the source revision.

The local browser check exercised job selection, event history and attention
filtering. Review also caught and corrected recovery-to-human-case navigation
and a positioned hidden-label overflow at phone width. Keep the latest built
browser check alongside the API proof when releasing.

Remaining work includes governed executable workflow versioning, staged rollout,
pause/rollback and real team provisioning. This detail does not satisfy those
separate roadmap gates.
