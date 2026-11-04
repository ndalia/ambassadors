# Source-backed recovery workflow detail

Integrator-approved 2026-11-03. New staff read routes preserve all existing
recovery, workflow and commerce contracts:

- `GET /api/v1/recovery-cases/:caseId/workflow/page`
- `GET /api/v1/recovery-cases/:caseId/workflow/jobs/:jobId/events/page`

The first response combines the existing recovery case, immutable original-order
evidence, current order status, current eligibility for its current offer and a
page of case-bound workflow jobs with their redacted delivery receipts. The
case/offer already contains the proposal and separate Manager decision. No
invented workflow version is added: job rule revisions, job versions and source
report/offer versions retain their existing meanings. Eligibility is current/as-of,
not a reasoned exclusion list or historical authorization.

Job pages accept `state=all|attention`, default all; attention means failed or
needs_attention. Jobs sort by exact creation timestamp and ID descending. Event
pages sort by exact timestamp and ID ascending. Both default to 20 rows, at most
50, include exact filtered totals, use one lookahead and bind opaque cursors to
organization/case/filter and, for events, job identity. No unbounded job-detail
read is composed into the new API.

Only shipment delay jobs whose source case matches, or recovery-offer jobs whose
source offer belongs to this case, may appear. Delivery rows have one job-bound
receipt; project explicit safe fields only. Contact IDs, chat hashes, bot digests,
leases/fences, fingerprints, checkpoints and provider payloads stay private.

These are operational staff reads supported in local and hosted runtimes. Past
evidence remains inspectable while recovery execution is disabled. They neither
enable messaging nor change job/offer state. Actual pause, retry, approval and
purchase actions retain their existing separate authorities and idempotency.
