# Explicit customer SMS task admission

Status: approved design; implementation under verification.

The consent panel grants authority for one bounded demo notification, but a
grant is not itself an instruction to create or send a message. The existing
customer-owned task notification endpoint admits a durable intent and the
separate worker executes it. This slice makes that existing capability usable
from the customer interface without creating new task or recipient authority.

## Customer action

After hosted customer sign-in, a current verified contact, unused one-message
grant and configured server binding allow a separate explicit action to queue
one demo notification. The UI creates one owned queued `prepare_recommendations`
task through the existing task API, then calls its existing key-only SMS
admission endpoint. It does not advance the task before admission, grant
additional consent, choose a destination/body, dispatch a provider call or
purchase a product. The SMS opens the current customer's authenticated A2UI
task surface; that URL is not a bearer grant.

Task creation and notification admission use separate stable mutation keys,
derived from the immutable one-message consent ID so reloads and two tabs reuse
the same operations without storing a customer credential.
An uncertain response preserves the original task/key so retry cannot create
another task or consume another grant. Identity/session changes clear pending
client state and fence stale responses. Exact admission replay must return the
same persisted intent ID/task and its current redacted state after the grant
is consumed; it must not admit another intent. This preserves the existing SQL
enqueue replay behavior as delivery state progresses.

## Approved additive admission fence

The existing strict admission body adds optional `expectedConsentId: UUID`
alongside `idempotencyKey`. New clients always send the reviewed consent ID.
The server compares it with the freshly loaded grant inside the outbox context
before deriving the persisted contact/task binding. SQL retains its current
grant/contact/version checks under lock. A replaced grant therefore causes a
conflict instead of silently consuming newly granted authority. Existing
key-only callers remain compatible; no caller can supply a destination or
provider result. The receipt shape and owned-task authorization stay frozen.

An additive service-role-only replay read may look up the original admission
by the authenticated customer's organization/customer, task ID and mutation
key, plus the optional expected consent ID. Task/grant mismatches conflict;
absence returns null. A match returns the original intent's current receipt
without checking current provider readiness or renewing any authority. The
HTTP boundary performs current customer and same-origin authorization before
this read. Only an absent replay can proceed to new-admission configuration,
contact, consent and provider-capability checks. This keeps a lost
acknowledgment recoverable after consent expiry/revocation or SMS disablement.
The lookup never sends, admits work or returns private contact/provider data.

The button and result distinguish queued, provider acceptance, delivery and
task completion. Fresh grant state must not be inferred from a previous render.
After a successful response, refresh the persisted preferences/receipt and
prevent another first admission with that consumed grant. Existing revocation
behavior and disabled/local-demo boundaries remain available.

## Scope and verification

Mock Zapier imports continue to force transport off and create no SMS work.
There is no automatic order-to-SMS trigger in this slice. Live marketing,
arbitrary recipients, business-agent task creation and wider campaign consent
require separate authority and are not implied by a one-message demo grant.

Required checks cover the explicit action order, exact retry keys, no enqueue
on grant alone, no duplicate task/admission, session changes during either
request, disabled/expired/consumed consent, and redacted persisted receipts.
Server/SQL replay checks use fake providers and owned fixtures. Default
configuration stays off; real hosted sender activation remains a release gate.
