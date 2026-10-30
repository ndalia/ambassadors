# Blocked customer recommendation requests

The Workflows investigation area includes a separate **Blocked requests** view.
It finds fresh customer requests that still prevent another request from being
admitted, including requests whose uncertainty was already acknowledged or whose
processing failure is confirmed. This view is separate from the evidence-review
queue.

## Operator and manager workflow

1. Open **Workflows → Investigations** and choose **All customers** when reviewing
   the whole workspace.
2. Choose **Blocked requests** and inspect a row. The count and matching total
   cover the full customer scope; the list shows at most the oldest 50 matches.
3. Review the source customer, request state, provider evidence, fixed processing
   deadline and any investigation history. A Manager can choose **Allow a new
   request** when the recorded request is eligible.
4. Review and confirm the release. It stops future processing of that request and
   frees this request admission slot. It sends nothing and creates no retry or
   replacement cards.

The action binds the inspected customer's request, even if a different customer
is selected in the workspace sidebar. Operators can inspect the evidence but
cannot release requests. A live worker lease temporarily prevents release;
processing-deadline expiry alone does not prevent human review or release.

## What a release means

Release is a separate saved Manager disposition. It does not acknowledge an
investigation or turn an uncertain earlier message into a confirmed failure.
The row leaves **Blocked requests** and remains available in the existing
activity/review views according to its evidence and acknowledgment state.

The original request button remains used. Another unused button may request
fresh work. If none exists, the customer can Reply to an accepted bot message
for an operator to review and explicitly start a new experience.

Late exact delivery proof remains visible after release. It takes precedence in
the investigation read immediately, before a worker reconciles the raw command
state. A proven accepted request cannot be released again.

## Recovery and status

A lost release response can recover with the same customer, request, source
version and idempotency key. Global investigations and customer history use the
same deterministic key format. The UI refreshes the canonical source afterward;
a saved historical disposition is not a replacement for newer delivery evidence.

Older server responses may lack the blocked-request count or metadata. The UI
shows that support as unavailable and never substitutes zero or enables release
from missing metadata. Worker health continues to show **raw queue facts**, which
can include released requests with unresolved earlier outcomes.

## Reproducible storage verification

With the local PostgreSQL cluster available, run under Node 24:

```sh
node scripts/verify-local-blocked-requests.mjs --confirm-disposable-db ambassadors_blocked_requests_test
```

The verifier requires the fixed disposable database to be absent, creates it on
loopback port 54329 and drops it in `finally`. It upgrades the investigation SQL
from exact pre-C40 revision 6e3cbe2, checks more than 50 older unrelated records,
confirmed and acknowledged outcomes, late evidence, release/acknowledgment races,
read-only permissions and unchanged receipts. It uses no provider or primary
database reset.
