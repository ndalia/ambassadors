# Default-off worker orchestration: local implementation boundary

## Current local status (supersedes the historical checkpoints below)

The isolated worker-queue SQL gate is complete: 13 actual groups, 164 case
assertions, 14 preserved audit events, invoker/service-only ACLs and clean mutable
state. Binding, renewal and the queue pair are applied only to the new local
`ambassadors_a2a_worker_queue_test` target. See
`TRUSTED_WORKER_QUEUE_VERIFICATION.md` for the authoritative hashes and receipts.
The older renewal-only request against the 30-event database is superseded;
that database was never connected or modified for the queue gate. Do not execute
that retired request or infer hosted/application activation from local proof.

The new manual customer-memory/queue composition is described in
`../../agents/LOCAL_MEMORY_QUEUE_FLOW.md`. It adds a default-off source/unit slice
with no new route, protocol capability, private-memory persistence or runtime
activation. The 13 SQL groups do not establish persisted integration of that
new composition.

## Historical source-only checkpoint

This slice is server module code, not an active worker deployment. It is based on
accepted coordinator `be30ed2` / PR #28. Only its deterministic next-checkpoint
and bounded full-lease retry policy were extracted to `coordinator-policy.ts`;
the accepted synthetic authority store, fake clock SQL and test lease mutation
helpers are not imported into the worker. Existing PR snapshots are unchanged.

## Real module integration

`worker-orchestrator.ts` exports a manual `tick` factory. It returns null unless
both `NODE_ENV=test` and an explicit constructor opt-in are present. It creates no
timer, process, route, worker registration or scheduler. Production activation is
not possible merely by setting an environment flag.

The factory accepts clock, trusted storage, authority, checkpoint and local step
adapters. It validates owner scope and grant-bound synchronous work, checks due
and deadline, rechecks lease/authority/consent around computation, serializes
heartbeats and waits for them before committing. Queue stop/defer are fenced CAS
ports and never write canonical task status. Retries are capped at three, use
increasing full-lease backoff, and cannot cross the deadline.

The exported guarded bridge calls the existing `assertA2ACheckpointAuthority` and
`advanceA2ACheckpoint` functions with the original stored principal, message,
version, token and fence. It supports only an existing read-only bound grant in
Supabase mode; it cannot mint authority, accept a caller's identity or fall back
to local credentials. The step port is for local recommendation work, with no
purchase or external-tool adapter supplied.

Every checkpoint commit is reconciled through storage. Lost commit responses do
not trigger immediate re-execution. Continuation requires the exact expected
step/version/state/fence, owner, operation and grant. Unknown or conflicting
reconciliation stops local processing without submitting a stale stop/defer.
Restart recovery must reload canonical state before another step, preserving
completed work. No public DTO, event union, Task wire format or fingerprint is
changed; worker results and reason codes are private server types.

## Test-only adapters and evidence

`tests/server/a2a-worker-orchestrator.test.ts` supplies an in-memory canonical /
queue fixture, synthetic UUIDs, fake clock and pure step functions. Its restart
test recreates the module against the same fake store: it is not a process or
PostgreSQL restart proof. The bridge test mocks checkpoint-service calls; it does
not make HTTP or hosted SQL calls. These fixtures are never selected by runtime
code and cannot substitute for production authorities.

The focused unit run passed 60 tests: 30 worker cases, 16 grant-boundary cases
(including renewal argument/refusal checks), and all 14 accepted coordinator
cases. They cover due filtering, bounded backoff/deadlines, renewal caps/fences,
expiry versus stale lease, revocation, cancellation/profile consent, lost commit
responses with and without progress, exact recovery checkpoints, restart behavior
and lost queue CAS writes. For source revision
`27c3aba18eaf59532bcaf1dc3feaeec020a25d02`, the full unit-only run passed
**228 tests with 89 skipped**, across **30 passed / 8 skipped files**. All DB
configuration was removed. Typecheck, diffcheck and the isolated
`npm run build -- --webpack` passed. These worker-slice checks are separate from
the earlier 13/13 SQL baseline; the renewal SQL and fixture remain unexecuted.

## Historical access proposal and activation gates

`supabase/proposed_migrations/a2a_existing_grant_lease_renewal.sql` is an exact,
UNAPPLIED proposal for the missing `ambassadors_a2a_renew_with_delegation` RPC.
It is SECURITY INVOKER, service-only, and checks the existing issuer/grant/profile,
message binding, version/token/fence, live lease and synchronous nonterminal task.
It caps expiry at the grant, work deadline and 10-60 second lease duration;
renewal changes no checkpoint version, fence, Task status, fingerprint or event.
The server renewal bridge has no fallback if this RPC is absent.

`tests/server/fixtures/a2a-worker-renewal.sql` is PREPARED, NOT EXECUTED. It
checks owner/message/grant mismatch, version/token/fence, deadline and grant caps,
revocation/expiry, profile consent, cancel/scrub fencing and browser permissions.
It uses rollback-only synthetic metadata and no usable credentials. A future SQL
concurrency gate must additionally exercise expiry and cancel/commit contention
while renewal waits on a row lock, using real DB time and transaction barriers.
No database access, schema apply or test-data write occurred for this slice.

A typed queue adapter and candidate RPC source now exist in
`trusted-queue-adapter.ts` and `a2a_trusted_worker_queue_rpcs.sql`. They remain
unregistered and default-off/test-gated. They have since passed the isolated
local SQL gate; current applied-source and verification evidence is in
`TRUSTED_WORKER_QUEUE_VERIFICATION.md`; it supersedes the older single-renewal
DB target request below. No application route or scheduler was added.

Runtime activation therefore needs: separate approval of background enrollment /
invocation semantics (the existing wire contract still requires explicit retries),
review and implementation of durable storage/CAS, approval to apply and verify
the renewal proposal in an isolated database, and explicit activation/deployment
authorization. Until then this module remains default-off and test-gated. No
scheduler, credential issuance, hosted access, remote Git change or purchase is
part of this work. The earlier 13/13 local binding SQL pass and retained 30 events
remain historical evidence for that binding candidate, not this renewal proposal.

## Retired renewal-only request (do not execute)

The renewal proposal SHA-256 is
`032655489f34a8536a50c42753df612110840d5177d5241869be084bafec2df6`.
Proposed order: the 14 baseline migrations, then existing-grant binding candidate
`bd238a1c42d9a4b6ee21e0b9e7806c6094f93e85c79705cead88b4826a630df0`, then this
new renewal proposal. The first two prerequisites already exist on the approved
local database; do not reapply or alter them.

Approval is requested only to apply the new renewal proposal to the existing
`postgresql://neha@127.0.0.1:54329/ambassadors_a2a_grant_binding_test`, then run the
prepared rollback-only SQL fixture and controlled renewal lock-wait tests there.
Reconfirm exact target, source hashes and fixture state before any write. This
is a new service-only permission and RPC, so the earlier binding approval does
not authorize applying it. The proposal and fixture have not been executed.
The fixture observes real DB time for an expired 10-second lease and has a
25-second statement timeout; it never writes a fixture clock or forces lease
expiry. No approval to enable a scheduler or production storage is requested.

Prepared fixture SHA-256:
`dfddc85182bc0a137255cabeef95ec6001233baa89d90f526c096f047c4e7149`.
Its explicit canceled-state checks
read the raw canonical snapshot and require state 5, unchanged version and the
expected incremented fence with no remaining lease. It also covers completed and
actually expired leases, and restored consent cannot resurrect scrubbed work.

The supplied deadline is a trusted internal storage value; this proposal caps a
lease at that value but does not create a durable queue/deadline ledger. The
future storage adapter must enforce the original immutable enrolled deadline.
Clock checks are cooperative boundaries; no timer interrupts a blocked step.
Unknown commit responses reconcile; explicit authorization, input, missing-task,
fence/version conflict and configuration errors remain deterministic refusals.

Final verification for this worker slice: focused **60/60** across three files;
full test command with all DB/Supabase/PostgreSQL configuration removed:
**228 passed, 89 skipped**, **30 passed / 8 skipped files**. All DB-dependent
suites were disabled. Typecheck, whitespace diff check and an isolated
`npm run build -- --webpack` passed after the final bridge/error changes.
No prepared renewal SQL was executed. Apply any future approved proposal in a
single transaction, with source hashes and exact target rechecked first.
