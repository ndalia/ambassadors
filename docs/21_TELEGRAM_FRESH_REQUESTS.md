# Customer requests for fresh recommendations

New product-card sets for verified customers include **Get fresh recommendations**
on the first card. This request-only control remains available for up to 30 days,
including after the original shopping controls expire. It replaces that card's
short **Show updated picks** control; other cards and shared-demo recipients keep
their existing controls. Previously sent cards are not edited to add this control.

The control requests one new recommendation workflow. It cannot select or buy a
product, save feedback, enable promotions or grant consent. Current customer
consent, proactive messaging permission, active customer agent and the exact
verified Telegram contact are required. Paused customers can manage their
messaging preference through the storefront before requesting recommendations.

## What happens after a tap

Ambassadors verifies the signed control against the exact accepted product card,
private sender and linked contact. It captures the customer's current preference
and feedback revisions, then queues a durable request with a fixed processing
deadline of at most 15 minutes. The existing worker prepares the current edit,
generates explanations and submits the product cards to Telegram.

One control creates at most one request. Repeated taps recover that request;
later preference changes do not turn the same control into a new authorization.
There can be at most one unresolved request from this new control per customer.
A different unused control blocked by an outstanding request stays unused, so it
can be tried later. This limit does not cover the legacy short controls or other
explicitly authorized workflows, and is not an account spending limit.

Fresh accepted cards provide a new request control. Failed or uncertain work
does not automatically issue replacement cards or retry a model/message effect.
Accepted by Telegram means the provider accepted the message; it does not prove
the customer read it.

## Operator and manager handling

The customer's refresh history shows the request origin, fixed deadline, state
and recorded outcome. Operators can inspect it and view proven sent edits.
Managers additionally see **Allow a new request** for an unresolved new-origin
request that needs attention. The server checks the version and rejects release
while a live worker lease exists.

Release saves a separate disposition, stops future processing of that request
and removes it from this request admission gate. It sends nothing and creates no
retry. Earlier uncertain messages may still have been accepted. Late exact
provider evidence remains visible and may establish historical acceptance after
the release.

The original request button remains used. A different unused button can request
new work once the slot is free. If the customer has no unused control, they can
use **Reply** on an accepted bot message; an operator can review the conversation
and explicitly start a new customer experience. Releasing a request alone does
not complete that human follow-up.

## Configuration and boundaries

This uses the existing local Telegram, database and workflow worker setup. No new
API key or customer consent is created. The request resolver is separate from
shopping authorization, so the long-lived control does not extend purchase,
selection or feedback authority. Manager release uses the existing local staff
session, same-origin boundary, expected version and idempotency receipt.

The staff API is
`POST /api/v1/customers/:id/telegram-feedback-refreshes/:commandId/release`, with
`{expectedVersion,idempotencyKey}`. Only Managers can mutate it. The response
contains the updated command and saved disposition; retrying an identical action
recovers that disposition without sending anything.

## Reproducible storage verification

With the local PostgreSQL cluster available, run under Node 24:

```sh
node scripts/verify-local-telegram-fresh-requests.mjs --confirm-disposable-db ambassadors_telegram_fresh_test
```

The verifier requires that fixed disposable database to be absent, creates it on
loopback port 54329, and removes it in `finally`. It installs in canonical launcher
order and starts the two changed scripts from exact pre-C39 revision 3545769
before upgrading. It uses no providers or primary demo reset. Coverage includes
ten real concurrency races, old snapshot denial, historical replay, canonical
late acceptance, immutable receipts and deadlines, source registration/expiry,
private grants, reinstall and reset rollback.
