# Additive synthetic campaign batches

Integrator-approved 2026-11-03. Implementation and verification status is recorded
in the execution ledger; this ADR grants no authority to contact customers.

The existing campaign routes and DTOs remain frozen. New `/api/v1/campaign-batches`
routes prepare and execute a synthetic audience independently of SMS, Telegram,
checkout and the existing ten-customer demo queue.

A staff member creates a draft containing a name, source version and content.
The server computes the content digest. Audience admission is a separate mutation
of at most 100 distinct customer IDs per request, with a ceiling of 10,000 per
batch. It requires the expected batch revision and an idempotency key. Duplicate
customers, unknown customers and stale revisions are rejected atomically. Content
and source version are immutable; audience admission stops when the draft closes.

A Manager launches the exact revision, content digest and recipient count. This
is a persisted approval transition, separate from draft preparation. Manager
cancellation affects unstarted recipients. Explicit replay preserves the original
action identity and is permitted only for a confirmed retryable failure, never
an uncertain acceptance. All mutation receipts are persisted atomically with the
transition; replaying the same key returns the original receipt and changing its
arguments conflicts.

Staff reads use bounded cursor pages, exact filtered counts and no-store
responses. Batch lists have a maximum page size of 20 and recipient/audit pages
50. Cursor scope includes the business and batch identity. Counts are current
reads, not a transactionally frozen multi-request snapshot.

The synthetic dispatcher uses durable leases and fences, bounded global
concurrency and rate admission, per-customer ordering and a retry ceiling with
bounded jitter. A result is recorded only by the current lease owner/fence.
Expired work is reconciled before redispatch; accepted effects must never be
duplicated. Fake outcome receipts are visibly simulated and cannot be evidence
of real provider acceptance or delivery. Fault injection belongs to the isolated
test harness, not to a customer-controlled live provider option.

This release remains a single-business pilot. A batch cannot use the seeded
`demo_notification` SMS grant as bulk marketing consent. Hosted workers, real
provider throughput, multi-business fairness and the full mixed-workload
acceptance test require their own verified rollout gates.
