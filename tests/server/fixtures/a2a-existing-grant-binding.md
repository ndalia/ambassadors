# Existing-grant SQL verification

Status on 2026-10-26: **LOCAL SQL PASSED**. This does not prove Supabase provider
Auth, live HTTP interoperability or a hosted deployment.

The user explicitly approved creating a new local-only database, applying the
14 baseline migrations plus the reviewed candidate, and running fictional-data
concurrency tests. The coordinator prepared only
`postgresql://neha@127.0.0.1:54329/ambassadors_a2a_grant_binding_test` and reported
the rollback-only SQL fixture passed. Before this test run, the database identity
and zero users, bindings, grants, tasks, journals, orders and events were
independently confirmed. No existing database was reset or migrated.

The applied candidate source SHA-256 remains
`bd238a1c42d9a4b6ee21e0b9e7806c6094f93e85c79705cead88b4826a630df0`.
Its source remains in `supabase/proposed_migrations/`, outside the migration
runner. It was applied only to this new local test database. The baseline and
candidate were not reapplied by the concurrency suite, and no production source
or schema changes were needed for the tests to pass.

## Reproducible local gate

`tests/server/a2a-existing-grant-persistence.test.ts` runs only when
`AMBASSADORS_A2A_GRANT_TEST_DATABASE_URL` is configured. It checks exact protocol,
host, port, username and database name, rejects password/query/fragment overrides,
verifies the connected server identity and reviewed source hash, and refuses
unexpected mutable fixture state before writing anything. It requires the
already-prepared isolated database; it never creates/applies/resets a database.

Run with Node 24 and only this database variable enabled:

```
AMBASSADORS_A2A_GRANT_TEST_DATABASE_URL=postgresql://neha@127.0.0.1:54329/ambassadors_a2a_grant_binding_test \
AMBASSADORS_PSQL=/opt/homebrew/bin/psql \
npx vitest run tests/server/a2a-existing-grant-persistence.test.ts --bail=1
```

The suite inserts synthetic SQL users with no passwords/sessions and fictional
pre-existing grant metadata whose hash preimages are deliberately not valid
bearers. It never calls issuance or refresh. Interactive PostgreSQL transactions
form the concurrency barriers; `pg_blocking_pids` must show the expected lock
wait before release. Expiry uses PostgreSQL's actual clock, with bounded polling
and worker timeouts. No fixture clock or production lease renewal is used.

Only temporary mutable rows identified by this process's fixture IDs are cleaned
up. Append-only audit events are retained. Repeated runs accept retained audit
events while requiring zero mutable fixture rows at startup. No trigger is
disabled and no TRUNCATE, reset, schema apply, role creation or drop occurs.

## Verified cases

Thirteen tests passed:

1. Grant expires behind a customer advisory lock: new claim denies without state.
2. Grant expires behind a task-row lock: advance denies without transition/events.
3. Revocation commits first: waiting call denies without a journal/task.
4. Completion holds authority first: it commits once; revocation then wins and
   future replay denies. Exactly one exchange/request/completion is recorded.
5. Issuer disable blocks a waiting read; grant provenance and task stay unchanged.
6. Issuer deletion blocks a waiting read, cascades the grant only, and preserves
   the immutable journal UUID/fingerprint and task before fixture cleanup.
7. Cancel wins: stale advance is fenced; repeated cancel is stable.
8. Completion wins: waiting cancel refuses; replay adds no duplicate exchange.
9. A different grant cannot adopt expired queued synchronous work.
10. A different grant cannot adopt expired queued checkpoint work.
11. A new message targeting a canceled task returns terminal refusal without a
    journal insertion or state change.
12. Base-consent withdrawal scrubs completed and active tasks, fences leases,
    marks messages complete and denies subsequent read/replay execution.
13. All eight functions remain SECURITY INVOKER and service-only; PUBLIC, anon
    and authenticated lack EXECUTE, and actual browser-role calls are rejected.

Inventory is compared with the initial snapshot after every test, and all tests
leave zero orders. The focused 13-test run passed; the full suite with only this
DB enabled passed **210 tests, 76 skipped** across **30 passed / 7 skipped files**.
Other database suites remained disabled. Typecheck passed. An initial harness
attempt stopped on a boolean-to-JSON cast typo in the lock observer; it was fixed
before these passing runs. No candidate/production change was needed.

The post-run audit found zero users, auth sessions, bindings, grants, tasks,
journal rows, customer agents, orders, exchanges, mutation receipts, negative
stock rows and active test sessions. Append-only events remain as test evidence.
No credentials, hosted connection, remote Git operation, PR change, deployment,
scheduler or database reset was performed by this verification task.

The next HTTP gate needs a separately authorized, already-valid existing bearer.
Do not issue/refresh one just to unblock it. The hosted verifier issues a temporary
grant, so it is unsuitable unchanged for this restricted existing-grant slice.
