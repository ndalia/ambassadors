# Local A2A coordinator test fixture

This document describes an opt-in local test fixture for exercising recovery
around the existing `recommend_and_prepare_cart` A2A job. It does not change the
frozen A2A request, public Task status/checkpoint metadata, Agent Card, route,
delegation scope, or purchase behavior. The A2A checkpoint contract in
[`CHECKPOINTS.md`](./CHECKPOINTS.md) and
[`docs/03_API_CONTRACTS.md`](../../../../docs/03_API_CONTRACTS.md) remains
authoritative.

## Fixture boundary

- The coordinator is off by default and may be constructed only when
  `NODE_ENV === 'test'` and
  `AMBASSADORS_LOCAL_COORDINATOR_ENABLED === 'true'`. It is not imported by
  production routes or started as a timer, worker, or server hook.
- Tests enroll only synthetic synchronous jobs with an explicit fixture
  authority. The scope is `{ orgId: 'northline', customerId,
  fixtureAuthority: 'local_test_only' }`; each work item carries the job ID,
  authority ID, queue revision, organization, customer, canonical checkpoint
  claim, attempt, deadline, and lease duration. The coordinator job binds the
  synthetic organization/customer authority to its task and message; it is not
  a real credential, customer grant, or external principal. The coordinator
  never derives personal-agent identity from customer or task fields.
- A manual `takeDue` call selects at most the bounded batch of eligible sync
  work in `queued` or `profile_loaded`. Checkpointed, `input_required`, canceled,
  failed, completed, and other terminal tasks are not eligible for coordinator
  reopening.
- Selection, lease renewal, and each pre-step and post-step boundary recheck the
  synthetic authority, organization/customer/task ownership, and current base
  profile consent. The fixture does not authorize purchases or read
  customer-agent private memory.

## Bounded execution and recovery

The coordinator backend calls the existing A2A claim and advance operations.
It owns durable due time, attempt count, deadline, lease, and authority binding;
the coordinator owns no separate queue. `queueRevision` fences queue-only
updates separately from the canonical A2A lease fence. The fixture port provides manual
`takeDue`, `inspect`, `reconcile`, `renew`, `advance`, `defer`, `stop`, and
aggregate-only `report` operations. The report exposes ready, leased, retrying,
stopped, and completed queue-row counts; `completed` is not a claim about a
public A2A task. The runner receives a manual heartbeat callback; it does not
schedule timers.

The runner may retry only classified transient failures before a terminal
commit. It is limited to three attempts, a fixed job deadline, and deterministic
backoff of at least `leaseDurationMs * attempt`. If that delay would reach or
exceed the deadline, the queue item stops instead of scheduling another
attempt. Backoff must not let a new worker overlap an unexpired safe lease. On
an uncertain commit, the runner first reconciles from canonical A2A task state;
it does not assume that the previous step failed or replay an old proposal
result. Only fixed safe error codes may be persisted; never persist
`Error.message`.

Test-only lease renewal keeps the existing message, token, fence, and task
version. It can shorten expiry to the earlier of the job deadline and synthetic
authority expiry; it cannot resurrect an expired authority, canceled task, or
terminal task. A new lease acquisition continues to use the canonical fencing
generation. Queue-only `defer` and `stop` do not mutate the canonical A2A task
to `failed` or another terminal state. “Stopped” or “retry exhausted” describes
the coordinator queue; it does not claim that the public A2A task completed,
failed, or was canceled. Production A2A behavior has no lease-renew operation:
interrupted work is recovered only by the explicit retry or continuation
already defined by the A2A contract.

The canonical RPCs use database wall time. The local fixture uses an injected
clock for due work and bounded policy. To exercise expiry without sleeps,
`take_due_jobs` translates fake-clock expiry only on the locked, owned task,
under the canonical message advisory lock and only while its fence matches the
queue's recorded fence, then invokes the real claim RPC. A newer live canonical
lease for the same message remains untouched by a stale queue.
Renewal writes remain confined to this test database; no product renewal RPC
or migration is added.

## Running the local checks

Use only `ambassadors_a2a_scheduler_test` at `127.0.0.1:54329` as `neha`, with
the existing 14 migrations, minimal SQL auth fixture, and fictional seed already
installed. The test helper installs its private `a2a_test_support` schema. Every
helper operation requires test mode, explicit opt-in, and the exact database
URL; query overrides, passwords and fragments are rejected before SQL.

```sh
AMBASSADORS_A2A_SCHEDULER_TEST_DATABASE_URL=postgresql://neha@127.0.0.1:54329/ambassadors_a2a_scheduler_test \
AMBASSADORS_PSQL=/opt/homebrew/opt/postgresql@16/bin/psql \
npm run test -- tests/server/a2a-local-coordinator.test.ts tests/server/a2a-local-coordinator-persistence.test.ts
```

The suite includes 14 coordinator tests and 11 SQL-backed cases: due ordering
and competing claims; renewal/reclaim/stale revisions; bounded retries and
exhaustion; lost-commit replay and exact canonical completion counts; authority
withdrawal during reconciliation; cancellation/profile withdrawal; deadline and
authority expiry; forged bindings; terminal-task exclusion and content-free
queue diagnostics; untouched unenrolled checkpointed tasks; and preservation of
a newer same-message lease acquired outside the queue. Every SQL case
asserts zero orders and purchase receipts.

Independent verification passed the full test command with only this database
configured: 193 passed, 65 skipped. All 25 new cases ran. The other database
suites were not configured for this run. Typecheck and diff check passed.

## Person B presentation proposal

Keep all public A2A Task and request fields unchanged. The fixture's actual
`report` contains aggregate queue counts only. If a later UI proposal chooses to
show per-job coordinator diagnostics, keep them private and non-contractual,
with only task/event IDs, a fixed diagnostic status, event time, and attempt
number. Do not expose prompts, profile values, proposals, arbitrary error text,
grant or lease tokens, or execution metadata. This proposal requires no shared
DTO, first-party endpoint, UI change, or protocol grant.
Existing `messageId` and negotiated checkpoint metadata remain unchanged, as
do first-party `{ kind, idempotencyKey }` and
`{ expectedVersion, idempotencyKey }` requests. Due times, retry/lease policy,
authority bindings and worker leases remain server-side test-support details.

## What this fixture does not prove

The fake clock and local SQL authority/renewal model prove only deterministic
test behavior for the fixture. They do not prove renewal against a real persisted
customer delegation, production authentication, hosted authorization, or an
authenticated HTTP restart journey. The existing recovery harness records the
HTTP restart journey as pending and distinguishes its psql-client termination
case from restarting the application process. A production scheduler,
autonomous orchestration, real-grant lease renewal, or broader retry policy
needs a separate design and approval.
