# Renewal controlled lock-wait specification — NOT EXECUTED

Preparation only. No SQL in this document has been executed. It does not grant
permission to apply the renewal or queue proposals, connect to a database, add
fixtures, change the existing 30 audit events or activate a worker.

## Scope and prerequisites for a future approved run

Use only `postgresql://neha@127.0.0.1:54329/ambassadors_a2a_grant_binding_test`.
Reconfirm database name, TCP host/port, user, source hashes, schema prerequisites
and a clean mutable fixture state before any writes. Preserve every existing
audit-event ID and row digest. Do not reset/drop a DB, disable a trigger, create
roles, issue/refresh credentials or connect to a hosted project.

Prerequisites are the 14 baseline migrations and binding candidate
`bd238a1c42d9a4b6ee21e0b9e7806c6094f93e85c79705cead88b4826a630df0`, followed by separately
approved renewal proposal
`032655489f34a8536a50c42753df612110840d5177d5241869be084bafec2df6`.
Do not reapply either existing prerequisite. The queue proposal is not needed
for renewal lock tests and must not be applied as part of that approval.

Reuse interactive session/marker and `pg_blocking_pids` patterns from
`tests/server/a2a-existing-grant-persistence.test.ts`. Do not import that test as
a helper: its hooks perform DB writes. A future runner must be a separate,
explicitly gated target-specific file with no automatic Vitest discovery until
execution is approved. SQL fixture setup can reuse the metadata pattern in
`a2a-worker-renewal.sql`; its hash must be rechecked before use.

A and B are two controlled PostgreSQL sessions; A also observes B. Use synthetic
SQL users with no passwords/sessions and grant hashes whose preimages cannot be
valid `amb_` bearers. Obtain a sync claim through the guarded canonical RPC.
Keep the returned internal lease token only in runner memory; never log or save
it. Bind parameters from that claim, not from caller-supplied identity/grant data.
Each case uses a distinct synthetic message digest and operation.

## Barriers and observations, without sleeps

Both sessions set bounded `statement_timeout` and `lock_timeout` (suggested 25s /
20s for a real 10s lease). Markers identify statement completion; never infer
blocking from elapsed time. After starting B's statement, A must observe:

```sql
select wait_event_type='Lock' and :a_pid=any(pg_blocking_pids(pid)) as blocked
from pg_stat_activity where pid=:b_pid;
```

`:a_pid` and `:b_pid` are validated integer PIDs obtained from these sessions.
The runner polls this query until true or a bounded wall deadline, with no
`pg_sleep`, `setTimeout`, fake clock, rewritten expiry or arbitrary delay.
For expiry, A observes the actual database clock while retaining its lock:

```sql
select clock_timestamp()>=:recorded_lease_expiry as lease_ended,
       clock_timestamp()>=:recorded_grant_expiry as grant_ended,
       clock_timestamp()>=:recorded_deadline as deadline_ended;
```

Each timestamp is read from canonical state or the case's immutable deadline.
Release A only after the required predicate is true. Bound the observation loop
by real elapsed time and the session statement limits; timeout is a failed or
unverified barrier, not a passing denial. Do not use an UPDATE to force expiry.

Capture canonical observations before blocking and after B settles: task ID,
status, version, checkpoint, fence, lease message digest, lease-token hash,
lease expiry, snapshot digest, journal binding/fingerprint/completion/version,
operation-scoped event IDs/digests, and order/receipt counts. Capture aggregate
stock digest and the original 30 audit row digests. Do not return raw task input,
artifacts, profile data, raw tokens or private memory in test reports.

## Case matrix

1. **Lease expires behind a task row lock.** Grant expiry/deadline exceed the
   lease. A locks the exact task `FOR UPDATE` without changing it. B calls renewal
   with the original owner/message/version/token/fence. Observe B waiting on A;
   observe real lease expiry; commit A. Expect `CONFLICT`. Task/snapshot/version/
   fence/token hash/lease expiry/journal/events/stock/orders/receipts equal the
   pre-wait observations. An expired lease is not extended or re-created.
2. **Grant expires behind task or message row lock** (two variants). Set the
   fixture's grant lifetime before claiming, so the canonical lease is capped at
   that expiry. A holds the exact task or journal row. B begins renewal while the
   grant is live, then waits. After real grant expiry release A. Expect
   `UNAUTHORIZED` and no changes. This checks the post-wait authority recheck;
   checking only at HTTP/selection time is insufficient.
3. **Deadline expires while blocked.** Keep grant and original lease live beyond
   a shorter supplied work deadline. A holds task; B waits; observe deadline;
   release A. Expect `CONFLICT`, with all renewal observations unchanged.
4. **Cancellation wins before renewal's authority lock.** A begins, invokes
   guarded owner cancellation and retains the transaction after it finishes.
   B starts renewal and waits at A's customer advisory lock. Observe that barrier,
   then commit A. B subsequently denies `CONFLICT`. Cancellation is the only task
   change: state=5, original version, fence=old+1, no token/lease, journal complete,
   no proposal/output. Compare B's post-result to the committed cancellation
   snapshot. Do not lock a journal in A, let B acquire authority, then invoke
   cancel in A: B would own the advisory lock that cancel needs, causing a
   test-induced lock cycle instead of a valid cancel-first ordering.
5. **Consent withdrawal wins before renewal takes authority.** A acquires the
   customer/profile row `FOR UPDATE` and writes `consented=false`, allowing the
   canonical scrub trigger to finish. B starts renewal and waits at its profile
   share lock. Observe the barrier; commit A. B denies `UNAUTHORIZED`. Only the
   expected scrub/cancel/fence changes exist; no lease or output is resurrected.
   Do not hold the task in A then request the profile row while B holds profile
   SHARE; that would construct a test-induced deadlock, not this scenario.
6. **Revocation wins before grant share lock.** A uses the real revoke RPC in an
   open transaction (issuer binding then grant lock). B's renewal waits on that
   grant row. Commit A after observing the barrier. B denies `UNAUTHORIZED`;
   renewal changes no lease/task/journal/stock/order. The canonical revocation
   may append its single expected audit event; preserve it and the original 30.
   Execution approval must explicitly cover that append. A metadata-only grant
   UPDATE can test row-lock rejection without an event, but cannot be reported
   as a verification of the canonical revoke RPC.
7. **Renewal wins, then cancellation.** A begins and invokes renewal, retaining
   its authority/message/task locks. B invokes cancel and waits at the customer
   advisory lock. Verify renewed expiry is bounded by grant/deadline/lease limit,
   while version/fence/token hash/snapshot/journal are unchanged. Commit A. B then
   cancels; assert exact state=5/version/fence+1/cleared lease. Any later renewal
   with the old claim denies, regardless of a later owner read or consent restore.
8. **Renewal wins, then revocation.** A renews but holds the transaction. B invokes
   revoke and waits on A's shared grant lock. After observing the barrier commit
   A, then B. The valid renewal linearizes first; later renewals deny
   `UNAUTHORIZED`. No task completion/failure/output or order is created.

For cases 4-8, never demand zero total state delta: assert exactly the winning
cancel/scrub/revoke transition and no additional effect attributable to renewal.
Compare token *hashes* and fence/version in the DB, without persisting the raw
lease token. Repeat denied renewals to prove stable no-resurrection/idempotent
refusal. Do not retry an uncertain result until canonical state is reconciled.

## ACL, trace and cleanup gates

Read ACLs before all cases: renewal is SECURITY INVOKER; EXECUTE is absent for
PUBLIC/anon/authenticated and present for service_role. Direct browser-role
calls must fail permission checks before authority/task access. No SELECT/UPDATE
grant to browser roles, SECURITY DEFINER, RLS bypass or private-schema exposure
is allowed. Recheck ACL after the matrix.

All cases must retain the exact original operation binding, fingerprint and
original messages. No customer Task output, proposal artifact, order or purchase
receipt may result from renewal. Event assertions identify expected canonical
revocation events separately from forbidden renewal/completion events. Preserve
all original 30 audit IDs/digests; never delete immutable audit events to clean up.

Future execution must close all sessions and verify no worker transactions remain.
Mutable fixtures may be removed only by their recorded synthetic IDs, after all
assertions, under the separately approved test scope. Any added append-only test
events remain and must be reported. The present artifact performs none of this.
