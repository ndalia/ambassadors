# Local memory / grant / queue composition — source-and-test milestone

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
**unit integration evidence**, not a new persisted-database or hosted journey. No database connection or write was made for this composition milestone.

The separately completed queue SQL gate remains valid: 13 actual groups, 164
case assertions, 14 retained events in its isolated database. See
`../protocols/a2a/TRUSTED_WORKER_QUEUE_VERIFICATION.md`. That proof covers queue
SQL, not this new cross-module memory composition.

Remaining: a concrete owner-authenticated local persistence adapter and positive
persisted composition test using already-authorized current consent; an
integrator-approved first-party API adapter for the UI; any reviewed atomic
memory-derived persistence; explicit worker runtime/background enrollment policy
and activation; separately authorized hosted/auth/protocol-client verification.
No new credentials, hosted schema, production scope, external communication,
push, merge or deployment is part of this milestone.
