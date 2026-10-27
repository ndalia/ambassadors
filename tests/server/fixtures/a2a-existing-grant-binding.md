# Prepared existing-grant SQL verification

Status: **NOT EXECUTED**. This is preparation for a separately authorized database
verification gate. The SQL fixture is not a Vitest test and cannot auto-run with
`npm run test`.

Use only a newly created, disposable local database named
`ambassadors_a2a_grant_binding_test`. Do not reuse, reset or alter an existing
database or a hosted project. Its minimal local `auth.users` / `auth.sessions`
fixture must be explicitly prepared for that database before the app migrations;
the existing auth fixture script deliberately does not allow this new name.
Apply all baseline migrations and the seed, then the proposed SQL source, only
after approval of those exact writes. No provider Auth credential is needed.
The prepared SQL uses fictional pre-existing grant metadata with hashes having
no known bearer. It never calls issuance or refresh functions.

After the approved setup, run `a2a-existing-grant-binding.sql` with `psql -X` and
`ON_ERROR_STOP=1`. It checks its exact database name before any fixture mutation,
uses a transaction, and rolls back all test changes. It prepares assertions for
same-grant replay, unchanged fingerprints, cross-grant and legacy denial,
immutable binding, owner read/cancel, explicit paused continuation, expired and
foreign grants, revoked authority, audit retention after deletion and zero orders.
It does not prove real Supabase Auth.

Before declaring the SQL gate complete, add deterministic two-session tests:

- Hold the customer advisory lock in session A. Begin a hosted call in B with a
  grant whose real expiry passes while B is blocked. Release A after the expiry;
  B must deny and leave journal, task, events and stock unchanged.
- Revoke first while holding the grant row in A; B waits and then denies. Reverse
  the order with B holding shared authority locks: B may commit once, A then
  revokes, and subsequent calls deny without another transition or event.
- Delete/disable the issuer binding while another call is waiting; verify denial
  and retained journal tombstones without a grant foreign-key cascade.
- Race cancel against advance using transaction barriers. Exactly one transition
  may win; stale token/fence cannot commit after cancellation.
- Exercise new-message rejection for queued/running sync and checkpoint work,
  terminal refusal, profile-consent withdrawal scrubbing, direct browser-role
  RPC denial and no duplicate A2A exchange/request/completion telemetry.

Use bounded worker/transaction barriers and PostgreSQL's actual clock. Do not
copy the local coordinator's fake clock or lease-renewal fixture into production.
No DB lock may span a JavaScript callback.

The next live HTTP gate additionally needs a separately authorized, already-valid
existing bearer. Do not issue or refresh a grant just to unblock it. The current
hosted verification script issues a temporary grant, so it is unsuitable unchanged
for this slice's restricted existing-grant test. Do not infer provider login,
public API deployment, a scheduler or automatic recovery from SQL/unit success.
