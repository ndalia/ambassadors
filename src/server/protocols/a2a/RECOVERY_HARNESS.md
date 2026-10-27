# Local checkpoint recovery harness

This harness exercises the existing A2A recommendation checkpoint lifecycle.
It adds no scheduler, worker service, protocol surface, credentials or authority.
The production checkpoint handler, executor and SQL functions remain unchanged.

The SQL scenarios use only `ambassadors_a2a_recovery_test` on the fixed local
host/port shown below. URL options, fragments and passwords are refused before
any SQL call, so connection parameters cannot override the checked target.
They reset fictional seed data in that database. Do not point them at an app
database or a hosted project. `scripts/prepare-local-auth-fixture.sql` permits
this database only to create the minimal SQL permission-test tables; it does
not create provider users or establish Supabase Auth.

Initialize an empty local database with that exact name, apply the minimal auth
fixture, all existing migrations in filename order, then `scripts/seed.sql`.
Run the focused tests with the local PostgreSQL client:

```sh
AMBASSADORS_A2A_RECOVERY_TEST_DATABASE_URL=postgresql://neha@127.0.0.1:54329/ambassadors_a2a_recovery_test \
AMBASSADORS_PSQL=/opt/homebrew/opt/postgresql@16/bin/psql \
npm run test -- tests/server/a2a-recovery.test.ts tests/server/a2a-recovery-persistence.test.ts
```

Lease expiry is controlled by changing the tested task's persisted expiry in
the isolated fixture. There are no real-time expiry sleeps. Runtime tests use
controlled persistence responses and worker boundaries; those tests alone do
not prove SQL fencing or provider authentication. SQL tests exercise the real
claim, advance, cancel and read functions through separate database clients.

## Scenario matrix

| Boundary | Evidence |
| --- | --- |
| Profile checkpoint committed, response discarded | Same-message replay returns version 1 without another checkpoint. |
| Continuation claim committed, client process terminated | A fresh client sees busy until controlled expiry, then reclaims the same task with a newer fence. The abandoned worker cannot commit. |
| Synchronous worker interrupted after profile checkpoint | Reclaim retains version 1 and completes proposals directly at version 2. |
| Cancellation before reclaim | Repeated cancel and original-message replay remain canceled; stale advances cannot create completion telemetry. |
| Cancellation after reclaim | Both the old and reclaimed workers are fenced; replay remains canceled. |
| Foreign customer or organization | Claim, read, advance and cancel deny without changing the owner task. |
| Fresh SDK handler instances | Real handler, executor, service and task-store code skip committed profile/proposal work on replay; a blocked stale executor returns the current durable snapshot. |

The process-termination case kills a harness-owned `psql` client after its claim
commits. It does not kill or restart the running application server. Runtime
handler reconstruction is in-process with scripted database responses; the SQL
cases supply the separate evidence for real durable state and fencing. Final
completion checks count the task message journal, A2A exchange and requested/
completed events, and assert that orders and purchase receipts stay empty.

## Separate follow-on work

- Actual authenticated HTTP prepare/restart/resume verification still requires
  the existing pending local credential approval. These tests do not bypass it.
- A scheduler, periodic claims, lease renewal, retry/backoff policy and autonomous
  orchestration require their own bounded design and approval.
- Live event-bus continuity, deployment/process-manager failure, network
  partitions and host/database outages are not established by this harness.
- Hosted migrations, provider authentication, purchases and new MCP exposure
  are outside this slice.
