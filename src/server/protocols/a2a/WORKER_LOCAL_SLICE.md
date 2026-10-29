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
`npm run build -- --webpack` passed. At that historical revision, the worker
renewal proposal had not yet been applied. That historical statement is
superseded by the completed local queue verification described below.

## Renewal and queue access: current verified local status

`supabase/proposed_migrations/a2a_existing_grant_lease_renewal.sql` was applied,
with binding and the atomic queue pair, to the new isolated local database
`ambassadors_a2a_worker_queue_test`. The 13-group gate exercised real renewal
expiry, cancellation, consent and revocation contention with database clock and
observed blockers. The applied renewal SHA-256 remains
`032655489f34a8536a50c42753df612110840d5177d5241869be084bafec2df6`.

The RPC is SECURITY INVOKER and service-only, rechecks issuer/grant/profile,
message binding, version/token/fence, live lease and nonterminal synchronous
state, and caps renewal at grant expiry, stored work deadline and lease duration.
The queue-aware wrappers and typed adapter are locally SQL-verified; they remain
unregistered, default-off and unavailable in production mode.

The standalone old-target fixture `tests/server/fixtures/a2a-worker-renewal.sql`
was not run; its checks were superseded by the new queue harness. This does not
mean the renewal candidate is globally unapplied. That legacy fixture's hash is
`dfddc85182bc0a137255cabeef95ec6001233baa89d90f526c096f047c4e7149`.
It must not be used to infer permission to access the old target.

## Retired renewal-only request

The earlier request to apply renewal to `ambassadors_a2a_grant_binding_test`
was superseded by the separately approved creation/application/verification of
`ambassadors_a2a_worker_queue_test`. It was not executed against the prior
30-event database, which remained untouched. There is no pending instruction to
write to that old database. Use `TRUSTED_WORKER_QUEUE_VERIFICATION.md` for exact
applied hashes, failure history and receipts; do not reapply completed stages.

## Remaining runtime boundary

Local durable queue/CAS implementation and SQL verification are complete.
Background enrollment/invocation semantics under the explicit-retry contract,
a production transport and any hosted application, runtime activation or
deployment remain separate decisions. None follows from a local SQL pass or an
environment flag. No scheduler, usable credential, remote Git change or purchase
is authorized by these modules.

Clock checks remain cooperative boundaries; no timer interrupts a blocked step.
Unknown commit responses reconcile; deterministic authorization, input,
missing-task, fence/version and configuration refusals do not retry blindly.
The original worker-only source results above remain historical evidence;
current queue evidence is the 13-group local record. The later memory/queue
composition has its own source/unit evidence and made no database connection or
write during that separate milestone.
