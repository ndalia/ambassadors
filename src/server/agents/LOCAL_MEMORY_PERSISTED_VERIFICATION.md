# Local memory adapter: rollback-scoped SQL verification

The real persistence adapter, existing customer/catalog/brain repositories and
canonical grant/task/queue RPCs pass **13 transactional SQL cases** on the
already-created isolated local target:

`postgresql://neha@127.0.0.1:54329/ambassadors_a2a_worker_queue_test`

The server independently reported database name, `127.0.0.1`, port `54329` and
session user `neha` before writes. No other database was connected. The baseline
required zero mutable auth/session/binding/grant/agent/task/journal/queue/order/
receipt/message/memory rows, no other target sessions, and the exact retained
14 audit-event ID/hash pairs. Their sorted ID/hash SHA-256 is
`7abb32d41587332409fef13fe795a0bca8f200230a823e723118ab470998cac9`.
Inventory remains `cce3dc244bf13565535567ed3b27913f` (MD5 of ordered `id:qty`).
Customer-row hashes are compared exactly before and after every case.

## Execution and evidence boundary

`tests/server/helpers/local-memory-database.ts` opens one exact-target psql
connection and verifies that baseline before allowing an outer transaction.
Every case inserts fictional auth IDs/bindings and an existing-schema grant,
then uses the real bootstrap/consent/memory/claim functions. These rows do not
create usable Auth accounts or bearer tokens. Every case ends with ROLLBACK;
COMMIT and PREPARE TRANSACTION are refused by the test transport. Connection
loss also rolls back. No migration, function, table, ACL or RLS is installed.
There is no reset/drop/truncate or audit-event deletion. The separate prior
grant-binding database is never accessed.

The actual Supabase JavaScript client and existing server repositories are used.
An in-process, allowlisted fetch-to-SQL shim translates their SELECT filters and
named RPC arguments onto that same transaction. It creates no HTTP listener,
uses no network bearer, and computes no fake grant, queue or task outcome.
PostgreSQL executes the real schema/functions under `service_role`; fictional
setup is inserted under the local fixture owner. Errors recover to a per-call
savepoint, preserving the outer rollback boundary.

This proves client/repository field mappings and **real transactional SQL state
transitions**. It is not PostgREST wire interoperability, commit/restart durability,
Supabase provider authentication or hosted proof. Customer-session identity is
an explicit injected test boundary; it must not be described as a verified
provider login. The application adapter still requires the existing real
`resolvePrincipal` implementation when explicitly composed by a trusted server.
There is no default transport, credential, route or worker registration.

The first run passed 11 denial cases but its positive case stopped on a test
transport boolean-decoding error (`t`/`f`). After fixing only that decoder, the
12-case suite passed. The expanded 13-case suite also passed, including memory
expiry and within-transaction stock/business-effect checks. Prior failed logs
are retained in the private evidence directory.

Evidence root: `/private/tmp/ambassadors-memory-persisted-20261027/`.
`run-03.log`, `run-03/baseline.json`, `run-03/after-rollback.json`,
`run-03/cases.json` and `run-03/authorized-journey.json` record the expanded run.
The sanitized positive record contains task/job IDs, version 2, completed
canonical state, three review options, `simulated: true` and `rolledBack: true`.
It contains no lease token, grant ID, memory content, session or credential.
All 14 prior audit rows remain byte-for-byte identical by row hash; mutable
fixture rows and business effects return to zero after every rollback.

## Cases

- Authorized memory projection: real enrollment replay, changed-limit conflict,
  real database-clock lease expiry, two worker checkpoints, canonical version 2,
  completed queue, three bounded options, repeated tick without another
  completion, and handler stale-version rejection.
- Base profile withdrawal cancels/scrubs canonical input; memory withdrawal and
  memory expiry withhold output through the existing brain/consent functions.
- Existing grant revocation, expiry and disabled issuer refuse access.
- Forged tenant/customer/message/grant binding refuses output without rebinding.
- Canonical cancellation has no review action and prevents enrollment.
- Stale canonical version and fence are refused without a duplicate advance.
- Orders/action receipts stay zero and inventory stays unchanged even before
  the positive transaction is rolled back.

## Backend handler and blocked action boundary

`local-memory-handler.ts` adds an **unregistered** backend projection handler,
constructor opt-in and test-process only. It resolves current customer auth
through the explicitly supplied existing resolver, validates owner/tenant/
expiry, accepts only `{ taskId, expectedVersion }`, and passes a separately
server-resolved operation to the real adapter. The body cannot supply role,
customer, grant, message digest, price or action. Unknown/forged input is refused;
a stale projection version returns `CONFLICT`. It returns the bounded server-only
projection contract. There is no public route and no mutation method.

Fifteen handler unit tests cover default-off/production gates, verified-resolver
call mapping, denied/expired/foreign/staff sessions, forged task/authority/action
fields and stale version. These are handler contract tests, separate from the
13 actual SQL cases.

The proposed cancel action is **blocked** by an exact existing SQL boundary:

`public.ambassadors_a2a_cancel_with_delegation(text,text,text,uuid,text)`

in `supabase/proposed_migrations/hosted_a2a_existing_grant_binding.sql` locks the
task and calls `ambassadors_a2a_checkpoint_cancel`, but accepts neither expected
version nor fence. The canonical cancel function in migration
`20261027014839_durable_a2a_checkpoints.sql` also has no expected-version/fence
parameter. A separate JavaScript load/check followed by cancel cannot reject a
concurrent advance atomically. Existing cancel idempotency is repeated-task
cancellation, not the request-key/fingerprint receipt needed for this new
first-party mutation. Calling it here would overclaim stale-action safety.

Smallest proposal, **not implemented or applied**: a service-only checked cancel
wrapper reusing existing grant/message binding, authority/task locks and canonical
cancel; compare expected version/fence under that lock and use the existing
mutation receipt helpers for same-key/same-request replay and changed-request
conflict. It needs a reviewed function signature and explicit service-only
EXECUTE ACL, with positive/stale/fenced/replay tests. No new scope or purchase
action is proposed. Until approved and verified, no cancellation action handler
or registration is provided.

Remaining: that reviewed mutation boundary, approved API DTO/registration for
Viraj, real PostgREST and authenticated session integration, separately authorized
hosted/official-client verification, and explicit runtime/MCP wiring. The local
queue and this handler do not authorize timers, background enrollment or worker
activation. UI, PR snapshots, user files, push/merge/deploy remain untouched.
