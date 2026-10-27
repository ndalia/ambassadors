# Trusted worker queue — default-off; local SQL verified

The typed adapter and queue RPCs were applied and verified only in the isolated
local `ambassadors_a2a_worker_queue_test` database: 13 actual groups, 164 case
assertions and 14 retained audit events. All invoker/service-only ACL and cleanup
checks passed. The source remains a proposed migration for other environments;
no background enrollment, scheduler or hosted deployment is activated.

The authoritative applied hashes, failure history and exact scope are in
`TRUSTED_WORKER_QUEUE_VERIFICATION.md`. The existing 30-event grant-binding
database was not connected. Historical design language below does not mean the
completed local SQL gate is still pending. The later memory/queue composition
in `../../agents/LOCAL_MEMORY_QUEUE_FLOW.md` is source/unit-tested only and adds
no protocol memory access or public wire contract.

## Canonical identity and metadata-only schema

Proposed DDL: `supabase/proposed_migrations/a2a_trusted_worker_queue.sql`.
It creates one private schema/table, service-only RLS/access, a due index and an
identity-integrity trigger. The paired `a2a_trusted_worker_queue_rpcs.sql` candidate implements the RPCs.
The private schema must stay absent from PostgREST exposed schemas.

The operation key is tenant + customer-agent + task + message digest + immutable
`a2a_task_messages.delegation_id`. One queue row is unique per journal operation.
Enrollment derives task, customer and delegation from the canonical journal and
snapshot; no client-selected delegation is accepted. Grant UUID is historical
provenance, not authority. There is no grant FK: issuer/grant deletion must not
erase queue provenance or block existing issuer deletion. Parent journal/task
cleanup can cascade queue metadata under the existing retention/reset policy;
this is not authorization to delete anything now.

Persist only due/deadline, attempt/fixed maximum of three, revision, state,
lease duration, last claimed canonical version/fence, timestamps and enumerated
safe error code. No payload, input/profile, artifact, memory, bearer, raw lease
token, copied token hash, free-form error, new authority or grant refresh record.
The original safe execution input remains only in the consent-governed canonical
snapshot. A lease token exists only in worker memory / transient RPC arguments.

The DDL freezes identity, initial deadline, maximum, lease duration and created
at. Its insert trigger checks journal/snapshot consistency and excludes unbound,
completed, non-sync and INPUT_REQUIRED work. It is an integrity check, **not** live
authority or enrollment approval. The RPC source and credential-free adapter tests exist; local SQL compile and
concurrency verification passed. Other-environment application and runtime
activation remain separate decisions; applying the table alone is insufficient.

## Implemented enrollment candidate (local verified, runtime inactive)

The candidate `ambassadors_worker_enroll` SECURITY INVOKER RPC, EXECUTE only for
service_role, would accept a trusted server operation reference and bounded
server-configured due/deadline. It must not accept a delegation ID, caller role,
worker identity, arbitrary payload or tool instruction. It joins the journal,
customer agent and canonical task to derive all identity. Only the existing
read-only grant shape supported by the worker module is eligible.

Under the lock order below, validate live issuer binding, exact journal-bound
active grant, base consent/current profile, sync mode, state WORKING, checkpoint
queued/profile_loaded and incomplete original message. Reject legacy/null binding,
terminal, canceled/scrubbed and INPUT_REQUIRED tasks. Original due/deadline are immutable, limited to five minutes from enrollment
and no later than the current grant expiry; a later shortened grant still wins.
Same-operation/same-limits enrollment is idempotent; changed limits conflict.
No enrollment extends a grant, resets an attempt, changes a fingerprint, steals
an active HTTP lease, starts a task or changes canonical Task status.

The current public contract requires explicit retries. Background enrollment
requires an approved ADR specifying the trusted trigger and customer authority;
service-role access or a queue row alone does not imply that approval.

## Atomic due claim and lock order

Production decisions use `clock_timestamp()`, not an injected/client timestamp.
Order candidates by `(due_at,id)` within tenant/customer scope, using a bounded
read-only discovery scan. Do not first lock a queue then wait for authority/task:
that inverts the canonical guarded transition order.

For each candidate, one proposed service-only INVOKER transaction must:

1. Resolve customer and grant from its existing journal reference without using
   that preliminary read as authorization.
2. Take the existing per-customer authority advisory lock; then issuer binding
   SHARE, bound grant SHARE and profile SHARE using the existing live helper.
3. Take the existing message advisory lock, journal row lock, canonical task row
   lock, then the queue row lock. All queue writers use this same order.
4. Acquire the final queue candidate atomically with `SKIP LOCKED`, rechecking
   current revision/state/due/deadline/attempt after locks. Core pattern:

   ```sql
   select q.* from ambassadors_worker_private.jobs q
   where q.id=:discovered_id and q.org_id=:trusted_org
     and q.revision=:observed_revision and q.state in ('ready','retry','leased')
     and q.due_at<=clock_timestamp() and q.deadline_at>clock_timestamp()
     and q.attempt<q.max_attempts
   order by q.due_at,q.id for update of q skip locked;
   ```

   This template is a design fragment, not an executable prepared RPC. No queue
   row is claimed until all canonical/authority locks and the queue lock exist.
5. If the canonical lease is still live, return no work; queue-only defer to at
   least that lease's expiry without incrementing attempts. Never steal the token.
   Otherwise call the existing bound canonical claim with the original message
   digest, reconstructed minimized canonical input and original journal request
   association/version fields. Do not invent a new message or fingerprint.
6. Only a returned `claimed` sync lease permits queue state=leased, attempt+1,
   revision+1 and recording canonical version/fence. Commit canonical lease and
   queue CAS in the same transaction; rollback both if CAS fails. Return the raw
   lease token once to the worker, never persist it. Replay/busy/terminal is not a
   new attempt and must not be executed.
7. Recheck expiry/deadline after waits and before commit. Locks do not span JS.

`SKIP LOCKED` resolves row contention; it does not promise global FIFO/fairness
when earlier candidates are busy. Deterministic ordering is stable among eligible
unlocked candidates. Per-customer authority locks intentionally serialize short
canonical transitions. Scan bounds and starvation/load behavior need testing.

## Adapter ports and queue CAS

All proposed public RPC wrappers remain service-only SECURITY INVOKER with fully
qualified objects / fixed search path. Browser roles receive no private-schema
USAGE, table access or EXECUTE. Private RLS is defense in depth; the server's
service role remains privileged and must not be supplied to external callers.
No MCP/A2A/public route exposes these enrollment or queue capabilities.

| Existing port | Implemented candidate contract; not SQL-verified |
| --- | --- |
| `takeDue` | The atomic flow above; returns only original bound work, no parallel authority. |
| `inspect` / authority | Fresh canonical ownership, queue revision, version/token/fence, live lease, grant/issuer and base/profile consent. Denial cannot publish output or mark Task failed. |
| `reconcile` | Lock canonical state and queue in order; exact expected checkpoint/version/status/fence, same operation/grant. No-progress may defer only with the fresh revision. New owner/fence or ambiguous state returns a guard without stale writes. |
| `defer` | CAS on job/operation/revision/current canonical version/fence and transient token hash comparison in the canonical table. Bound backoff by three attempts, immutable deadline and live authority. Increment queue revision only; never change Task. |
| `stop` | Trusted queue-only CAS; enumerated code, revision+1, no Task/output/event write. Ended authority may halt an enrolled queue, but does not authorize execution or Task failure. |
| checkpoint `renew` | Queue-aware wrapper validates immutable stored deadline and exact queue/canonical CAS, then calls the separately proposed bound renewal RPC. No token/fence change or resurrection. |
| checkpoint `advance` | Queue-aware wrapper checks stored deadline + queue CAS and all grant/profile/lease gates, calls guarded canonical advance, then records exact progress in the same transaction. Completion is inferred only from the real canonical terminal commit. |

Bare `advanceA2ACheckpoint` does not validate a future queue deadline; the current
server bridge alone is therefore insufficient for durable runtime activation.
Similarly the renewal proposal caps at its trusted deadline argument but cannot
independently verify a deadline in a queue table that does not yet exist. Both
use the new queue-aware wrappers in the separate RPC candidate. Those wrappers
are unexecuted and require the consolidated DB gate before runtime activation. Existing `WorkerStorage` / `WorkerCheckpoints` port shapes can map to
them, but DTO validation/guard mapping and transaction integration need review.

Unknown commit results must reload canonical state before retry. A one-version
advance to a different step is not success. If grant/consent ends during uncertain
commit recovery, preserve canonical history and halt execution; do not fabricate
failed/completed queue outcome using stale data. Handling queue-only terminal
settlement after authority ends requires a reviewed maintenance rule or an
explicit unresolved-state guard; the draft does not grant that maintenance scope.

## Required approvals and tests

Proposed order: 14 baseline migrations; binding candidate; renewal proposal;
queue DDL plus `a2a_trusted_worker_queue_rpcs.sql` in one transaction.
Do not apply the DDL alone or reapply existing prerequisites. The single future
fresh-target/order/seed/ACL/fixture/event-handling plan is
[TRUSTED_WORKER_QUEUE_VERIFICATION.md](./TRUSTED_WORKER_QUEUE_VERIFICATION.md).
No target creation or DB write has been authorized/executed for these candidates.

`trusted-queue-adapter.ts` is actual server source with an injectable RPC transport,
strict operation locators, response/owner validation and manual composition with
the existing worker. It is test-gated/default-off and unregistered. Unit mocks
prove contract/control flow, not durable SQL locks or transaction atomicity.

All new schema/access RPC source needs independent SQL compilation, ACL and
concurrency verification. Background enrollment semantics, migration execution,
activation/deployment, and external effects each require separate approvals.
The 30 audit events in the earlier DB were not read or changed. No SQL was
executed here. Tests below are credential-free and have all DB variables removed.

## Final artifact hashes

See the consolidated verification plan's hash manifest for the exact current
DDL, RPC and fixture sources. The earlier schema-only hash is superseded by the
implementation candidate; the approved grant-binding and renewal hashes remain
unchanged. Do not apply a stale schema-only draft.
