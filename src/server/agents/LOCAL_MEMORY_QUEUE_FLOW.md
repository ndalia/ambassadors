# Local memory / grant / queue composition — local backend milestones

`local-memory-queue.ts` composes the existing grant-binding RPC, customer-owned
brain RPC, trusted queue adapter and real manual worker orchestrator. It is
constructor-opt-in and NODE_ENV=test only. Construction performs no I/O. There
is no default provider transport, new route, protocol capability, scheduler,
credential issuance, hosted application or UI integration.

## Entry points

The caller supplies trusted LOCAL server adapters for current customer-session
resolution, canonical operation/grant loading, customer/catalog reads and the
existing RPC transport. Neither a browser body nor an external bearer alone is
customer-session authority. The operation loader must read the existing journal,
snapshot and live issuer/grant metadata under owner/tenant scope; it must never
return client-provided input or treat an initial lookup as authorization.
`ambassadors_a2a_check_with_delegation` is called before and after sensitive reads.

The operation reference contains only the already-resolved external principal,
existing task ID and message digest. It cannot supply a price, memory, execution
input, queue owner or alternate customer-agent ID. That ID is derived from the
canonical record and matched to the current customer's brain. The existing
message digest plus immutable limits is the queue's persisted idempotency key.

- `enroll(request, reference, { dueAtMs, deadlineAtMs })`: checks current verified
  customer ownership, live read-only grant and bound journal, base consent,
  operation state, active memory consent/provenance and bounded deadline. Calls
  the canonical idempotent enrollment RPC, then repeats current-authority checks.
- `tick(request)`: derives the customer scope from the freshly resolved session
  and manually claims at most one job. Every step rechecks owner/grant/profile,
  cancellation, current memory consent and canonical version/fence. The existing
  worker supplies renewal, fenced checkpoint commits and exact reconciliation.
- `project(request, reference)`: reads current canonical status and returns only
  a bounded customer-owned review projection. Completed output must be a valid
  version-2 `proposals_ready` artifact. Changed memory/profile during computation
  withholds the projection. Current catalog prices, budget and stock filter stale
  options. Canceled/failed operations return no result or actions.

A post-enrollment authorization failure does not roll back an already-persisted
queue acknowledgement. The method returns a typed denial; the queue is not new
authority, and later execution still rechecks live consent. The tests cover this
case explicitly. Worker stop/defer never fabricate a canonical Task outcome.

## Private-memory and existing-contract boundary

The frozen A2A contract explicitly says this recommendation skill does not read
customer-agent private memory (`docs/03_API_CONTRACTS.md`, A2A replay/checkpoint
section). This module is a distinct first-party/internal customer-session flow;
no A2A or MCP handler imports it. A matching customer session is required in
addition to the existing read-only grant.

The canonical worker uses only the original stored budget/styles and current
delegated profile. **No private memory value is persisted in task input, queue
metadata, checkpoint artifacts, receipts or events.** Fresh memory may reorder
only already-persisted, still-current options in the ephemeral customer review
projection. Its styles/colors are intersected with the original delegated
request/profile; they cannot expand scope. Projection rationale is generic.

Memory consent can change between independent server calls. Existing checkpoint
SQL does not atomically bind a private-memory revision to a commit. This slice
therefore does not persist memory-derived recommendations or claim that atomic
guarantee. A future such change needs a reviewed consent/revision CAS and an
integrator-approved privacy/contract change, rather than a new implicit grant.

## Backend handoff for Viraj — no new public wire contract

`LocalMemoryProjection` is a server-only candidate type, not a modification to
`src/contracts`, the frozen API document, existing task DTOs or A2UI messages.
The review descriptor is read-only; it is not a signed mutation handle and must
never authorize a purchase. A public adapter needs integrator-approved routing
and DTO decisions. Example output from the tested internal `project` method:

```json
{
  "taskId": "existing-task",
  "version": 2,
  "status": "review_required",
  "result": {
    "proposals": [{
      "productId": "tee-black-01",
      "priceCents": 3200,
      "rationale": "A current in-stock option within the approved recommendation budget."
    }],
    "requiresCustomerApproval": true,
    "simulated": true
  },
  "actions": [{"name":"review_recommendations","taskId":"existing-task"}],
  "simulated": true
}
```

At most three current options are returned. No raw memory, provenance, grant or
consent IDs, lease/bearer credentials, queue revision, private history or caller
identity is exposed. Working status has no action; canceled/failed status has no
result. An empty current option set has no review action. All purchases still
require the existing separate customer confirmation and server-side commerce
checks. UI pages, renderer, components, styles and visual design are untouched.

## Evidence and remaining work

The deterministic tests use the real adapter, orchestrator, validators and
ranking with an injected persistence/auth fixture. They test the complete
read/enroll/tick/project sequence, replay, current grant/issuer/session and owner
binding, base/memory consent, cancellation, concurrent memory/profile changes,
server-price/stock filtering, malformed output and private-data exclusion.
The focused run passes **36 tests**; typecheck passes and the full suite
passes **334 tests with 89 skipped** (33 passed / 8 skipped files). This is
**unit integration evidence**, not a new persisted-database or hosted journey. That initial source milestone made no database connection or write. The later authorized rollback-scoped SQL verification below supersedes its unverified-persistence status.

The separately completed queue SQL gate remains valid: 13 actual groups, 164
case assertions, 14 retained events in its isolated database. See
`../protocols/a2a/TRUSTED_WORKER_QUEUE_VERIFICATION.md`. That proof covers queue
SQL, not this new cross-module memory composition.

The concrete owner-authenticated persistence adapter is now implemented in
`local-memory-persistence.ts`; its call contracts are described below. Remaining:
actual PostgREST/provider-session interoperability and a durable restart journey;
an integrator-approved public API registration for the UI; any reviewed atomic
memory-derived persistence; explicit worker runtime/background enrollment policy
and activation; separately authorized hosted/auth/protocol-client verification.
No new credentials, hosted schema, production scope, external communication,
push, merge or deployment is part of this milestone.


## Explicit real persistence adapter (not activated)

`createPersistedLocalMemoryQueueFlow` takes the existing server-resolved
`Request`, clock, and **mandatory** adapters: the selected server Supabase client,
RPC function, configuration guard, `resolvePrincipal`, `getCustomer`,
`getCatalogWithStock`, and customer-owned `getBrain`. It selects no provider,
loads no environment credential, and performs no constructor I/O. It returns
null unless explicitly enabled in a test process. The request stays in an
in-memory closure; session material is never stored or projected. Enrollment,
manual tick and projection reuse the accepted composition unchanged.

Canonical operation loading now performs actual scoped client queries:

| Existing table | Scope and selected content |
|---|---|
| `customer_agents` | Northline + current customer + active; stable agent ID only |
| `a2a_task_messages` | Same org/agent/task/message digest/existing delegation; mode and immutable binding only |
| `a2a_task_snapshots` | Same org/agent/customer/task; mode, version, fence, step, approved input and minimized snapshot |
| `agent_delegations` | Same org/customer/delegation; issuer ID and live read-only grant metadata |
| `auth_bindings` | Same issuer/org/customer/actor, enabled customer role; enabled flag only |

These reads use SELECT already granted to `service_role` in migrations
`20261027003506_customer_agent_memory_tasks.sql`,
`20261027003629_durable_a2a_tasks.sql`,
`20261027014839_durable_a2a_checkpoints.sql`,
`20261026205347_hosted_agent_delegations.sql`, and
`20261026205229_hosted_auth_bindings.sql`. They need no new table, RPC, policy or
grant. An unavailable table/column/permission fails closed; this adapter neither
applies nor repairs schema. `delegation_id` still requires the separately
reviewed existing-grant binding source already applied to the isolated queue
target; its presence on any other target is unverified.

`ambassadors_a2a_check_with_delegation` runs before and after canonical reads;
lookup alone is never authority. Fresh customer-session resolution surrounds
repository and RPC calls. Existing worker RPCs retain the canonical job ID,
queue revision, task version/fence, transient lease token and message binding.
No duplicate idempotency ledger or synthetic task is introduced. The adapter
forwards replay conflicts to the existing fenced worker handling.

Private memory goes through the existing `getBrain(principal)` repository only,
with the freshly resolved matching customer. That repository invokes the
existing customer-owned brain RPC and checks current profile consent. The brain
RPC can scrub expired memory and invalidate affected first-party tasks under
its existing semantics; this is not a new read-only SQL guarantee. That RPC was later executed only inside the authorized rollback-scoped local
SQL fixtures described in `LOCAL_MEMORY_PERSISTED_VERIFICATION.md`. Current catalog/profile reads use the existing
repositories with configuration required, avoiding their unconfigured preview
fallback. All supplied dependencies must refer to the same approved isolated
local target. No default connection or production registration is provided.

## Bounded result/action contract for Viraj

`local-memory-projection.ts` exports `localMemoryProjectionSchema` and its
inferred server-only type. Every projection return is validated: at most three
unique products, positive bounded integer prices, rationale up to 512
characters, at most one review descriptor bound to the same task, explicit
separate purchase approval and `simulated: true`. Unknown fields are refused.
Working/canceled/failed states contain no result or action; an empty review has
no action. The descriptor cannot execute a purchase. This is a backend handoff
candidate; no route, shared DTO, renderer or UI has been changed.

The 37 adapter/projection tests use call-capture doubles to verify exact queries,
filters, repository arguments and RPC forwarding plus denial cases. They do not
implement a database, authenticate a provider session, prove durable replay or
substitute for persisted verification. Together with the original 36 composition
tests, **73 focused tests pass** and typecheck passes. The later authorized local SQL run passes 13 additional cases with real
repository/client mappings and canonical functions in rollback-only fixtures.
See `LOCAL_MEMORY_PERSISTED_VERIFICATION.md` for the exact target, retained audit,
transport/authentication limits, handler behavior and the blocked action CAS.
No credential, hosted change, scheduler, route registration or activation occurred.
