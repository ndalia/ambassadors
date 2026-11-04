# SMS rollback-only closure verification

Verified October 27, 2026 on the existing local
`postgresql://neha@127.0.0.1:54329/ambassadors_sms_outbox_test`.
No setup, migration, schema, role, ACL, function or existing baseline/audit row
was changed. The four approved SQL/fixture hashes remain unchanged.

The new `scripts/verify-sms-closure.py` defaults to a no-I/O source plan. Execution
requires both explicit approval and the exact target. It checks empty mutable
state, uses bounded timeouts and private fictional rollback transactions, observes
actual `pg_locks`/`pg_blocking_pids` barriers and terminates only backend PIDs whose
application name, backend start, database and user match its owned sessions.

Six actual SQL cases passed:

1. Two retention workers with limits 1/100, then 100/1, and opposing fixture UUID
   order: the waiter held no customer advisory lock and waited on the owner's
   first lock. Each cleaned its own expired contact after the owner rolled back.
2. A competing claim waited on the fixture owner. Terminating that owned backend
   rolled its private fixture back; the waiter then received the expected missing
   notification result. This tests contention and rollback, not durable reclaim.
3. Expired-lease reclaim changed revision/attempt; the stale begin-send failed,
   the new begin-send succeeded once and a repeat failed. Unknown settlement
   blocked reclaim, then a same-attempt callback reconciled to delivered.
   Duplicate/delayed callbacks and settlement replay did not regress state.
4. During that callback/settlement work, retention held Jordan's lock and waited
   on Maya's. It completed after rollback and saw no leaked fixture. There was
   exactly one `sms_sending` authorization event, zero actual sends, zero orders
   or action receipts, and no business-task version/state change.
5. Terminating a second owned session after begin-send/unknown settlement rolled
   back all its fixture state. No external HTTP was called.
6. Historical provider-ID retention nulled the expired SID only, preserved every
   other outbox tombstone field and existing audit count, and replayed the same
   keyed cleanup receipt.

The machine receipt groups the two retention limit permutations separately and
combines lease/callback/retention work into one case: six cases total.

Eleven owned sessions exited; two backends were intentionally terminated.
Independent before/after read-only audits found identical hashes for all 31
public/auth/SMS tables, function definitions/ACLs and policies. Four SMS tables
retain RLS; all 22 SMS functions remain invoker and service-only. Three customers,
30 products and 60 inventory rows are unchanged. Mutable fixture rows, audit
rows and other target sessions are zero. No existing event was modified/deleted.

The first execution stopped because an idle psql client waited for stdin after
its backend was terminated. A read-only audit confirmed exact restoration before
an owned-client quit fix and rerun; no setup stage or schema change was repeated.

## Remaining proof boundary

Separate sessions cannot see each other's uncommitted fixture rows. These tests
therefore do not prove competing claims or callback/settlement races on the same
committed notification, nor durable recovery of committed sending/unknown state.
That requires explicit permission for shared committed fictional fixtures and
retaining their append-only audit events, changing the current rollback-only and
unchanged-baseline constraints. No schema/access change is needed. No such
permission is inferred or action taken here.

That historical closure run did not install the official Twilio SDK or call a
provider. The current source now pins the official SDK and keeps its binding
default-off; SDK signature behavior, hosted Auth, real delivery and runtime
activation remain unverified. The earlier 54 SQL assertions remain separate
valid evidence, and the current managed-migration gate is recorded in
`SMS_LOCAL_VERIFICATION.md`.

Sanitized receipt and immutable execution/source hashes:
`/private/tmp/ambassadors-sms-closure-sa8hj6su/verification-receipt.json`.
Independent audits are under
`/private/tmp/ambassadors-sms-approved-db-cenjq1e5/{before,after}-closure.json`.

## Viraj backend handoff

Keep authenticated browser A2UI separate from SMS delivery. The browser uses the
existing customer session to load and act on the canonical task; links do not
grant identity, consent, purchase approval or task authority. Concrete SMS ports
remain manager contact attestation, customer grant/revoke, scoped contact load,
enqueue/claim/begin-send/settle, verified callbacks and owner receipt lookup.
Factories remain test-only; no route/worker is activated. SMS acceptance/delivery
never completes a business task. See `TWILIO_DEMO_HANDOFF.md` for proposed route
and renderer boundaries. A Trial account cannot pass the custom-link capability
gate; this verification authorized no actual send, paid upgrade or number.
