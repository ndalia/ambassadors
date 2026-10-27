# Proposed customer-agent MCP contract

Status: proposal for integrator review, not an approved wire contract or a live
capability. No new tool/resource registration, grant, scope, credential, schema,
or hosted write is authorized by this document. Existing delegations retain the
three commerce tools and the allowlisted profile resource only. PR #25 stays
draft; its separate HTTP credential approval is still pending.

## Authority required before exposure

All proposed operations require a new, explicit customer-approved capability
record bound to the existing authenticated delegation. Never infer authority
from `allowPurchases`, a retention consent, request metadata, a task ID, a local
environment flag, or a caller-declared identity. The current delegation DTO and
issuer accept none of these proposed permissions.

| New scope | Explicit resource binding | Permits |
| --- | --- | --- |
| `customer_agent.tasks.read` | Exact first-party task IDs, maximum 20 | Sanitized status and non-executing operation replay lookup |
| `customer_agent.tasks.resume` | Exact first-party task IDs, maximum 20 | At most one deterministic recommendation checkpoint |
| `customer_agent.tasks.cancel` | Exact first-party task IDs, maximum 20 | Cancel recommendation preparation, never a purchase or business action |
| `customer_agent.memory_exports.read` | Exact approved export IDs, maximum 20 | Read only the selected confirmed keys and revisions in that export |

Across the three task scopes, permit at most 20 distinct task IDs per capability
(the union, not 20 new IDs per scope). Export bindings have a separate limit of
20 distinct export IDs. All resource IDs are canonical UUIDs, never credentials.

Each binding is independent: read permission does not permit resume/cancel;
resume/cancel does not permit private memory or proposal reads. A capability
record must contain server-owned ID, delegation ID, tenant, customer, approved
bindings, approval receipt ID, creation/expiry timestamps and revocation state.
It expires no later than the delegation, with a maximum one-hour lifetime.
Memory-export access also expires no later than its retention consent and
export approval. No wildcard task/customer/tenant or implicit future-resource
permission is allowed.

Use server/database time. Future capability and export-approval issue requests
must request 60–3,600 seconds and fail if underlying authority cannot cover
that interval; never extend
an underlying expiry. Only the verified owning customer may approve an export
or capability. Staff and external agents cannot self-approve it.
For a memory binding, require capability expiry no later than the selected
export approval or retention consent, and export approval expiry no later than
retention consent. A shorter-lived capability remains valid; the read view's
`expiresAt` is the effective capability expiry, not the longer approval expiry.

The verified transport principal supplies tenant/customer/delegation identity.
Require equality with every capability, task, export, memory and consent row;
perform these joins in the database, not only in the transport callback. Check
active delegation, capability and profile consent on every discovery/read/call,
including already initialized clients and idempotent retries. Local static
bearers have no persisted delegation ID and receive no proposed capability.
The customer-agent identity must also remain active and match the selected
task/export/memory rows. Disabling it denies these views without deleting
otherwise consented source data.

Capability/export issuance and revocation need a separately approved
first-party customer confirmation contract and durable approval records. They
are not MCP tools and are not implemented in this milestone. Existing grants
must never be upgraded in place or have these permissions added automatically.

## Proposed discovery and exact read DTOs

Register a template/tool only for a freshly authorized capability. Legacy grants
see neither proposed resource in `resources/list` or `resources/templates/list`
and no proposed tool in `tools/list`. Guessing a URI/name cannot enable access.
Resource templates must not enumerate another customer's IDs. Current resources
and commerce behavior remain unchanged.

`ambassadors://customer/tasks/{taskId}` returns only:

```ts
type TaskStatusView = {
  taskId: string;
  kind: 'prepare_recommendations';
  state: 'queued' | 'running' | 'input_required' | 'canceled';
  version: number;
  checkpoint: { step: 'queued' | 'profile_loaded' | 'proposals_ready' };
  createdAt: string;
  updatedAt: string;
};
```

No proposals, rationale, profile, memory, brain revision, consent/receipt
contents, raw checkpoint JSON, event history, lease token or arbitrary metadata
is returned. A2A transport jobs are a separate task family and are not addressed
by this URI or these scopes.

Replace the earlier broad brain-resource candidate with
`ambassadors://customer/memory-exports/{exportId}`. Do not expose
`ambassadors://customer/brain`, a raw brain DTO, or raw memory rows. A customer
must approve the export's exact memory IDs, keys and current revisions in
addition to granting external read access. Only `preferred_styles` and
`preferred_colors` are eligible; each approved value uses the existing bounded,
catalog-supported string-array format. No inferred/free-form/private notes,
profile size/budget, superseded values or unselected memories are eligible.

```ts
type MemoryExportView = {
  exportId: string;
  purpose: 'recommendations';
  expiresAt: string;
  memories: Array<{
    key: 'preferred_styles' | 'preferred_colors';
    value: string[];
    revision: number;
    confirmedAt: string;
    provenance: { kind: 'customer_confirmation'; receiptId: string };
  }>;
};
```

Export approval is pinned, not a standing subscription to future corrections.
The server-owned approval record is exactly the export ID, tenant/customer,
delegation ID, retention-consent ID, one selected current memory ID/revision per
approved key (at most two keys), approval receipt ID, approvedAt/expiresAt and
revocation state. It stores no values. Each value remains at most eight trimmed,
catalog-supported strings of 1–32 characters, matching the canonical memory rule.
The server rechecks the current source row, owner, consent, revision and
content-free confirmation receipt before serializing this projection. Do not
copy values into capability records, export approvals, logs or replay receipts.
`confirmedAt` is the selected confirmation receipt's immutable `createdAt`,
not the memory row time or read time. Its receipt ID must be the memory's
`sourceReceiptId`, joined to the same tenant, customer, agent and retention
consent with kind customer_confirmation, action memory_saved and status persisted.
Query only the selected source rows; do not load a raw brain/profile DTO into
the transport callback and rely on later filtering. No operation may fabricate
a first-party customer principal to bypass the canonical customer-only boundary.

## Proposed task operations

| Proposed tool | Input | Result and effect |
| --- | --- | --- |
| `customer_agent_task_replay` | `{ taskId, operation: 'resume' | 'cancel', idempotencyKey }` | Requires tasks.read; returns current TaskStatusView plus non-content operation receipt metadata only; never executes work |
| `customer_agent_task_resume` | `{ taskId, expectedVersion, idempotencyKey }` | Requires tasks.resume; advances at most one checkpoint using canonical policy; returns TaskStatusView and non-content operation receipt |
| `customer_agent_task_cancel` | `{ taskId, expectedVersion, idempotencyKey }` | Requires tasks.cancel; cancels preparation using canonical policy; returns TaskStatusView and non-content operation receipt |

Replay lookup rechecks current required consent even for a committed operation.
No matching receipt in the exact capability/task/operation/key namespace returns
`isError: true` with code `NOT_FOUND` and a constant unavailable message; it
never searches private first-party receipt keys. The replay *lookup* is a read;
a repeated resume/cancel mutation must additionally match the original action
and expectedVersion fingerprint before it can return the current status.

An operation receipt projection is exactly
`{ id, action: 'resume' | 'cancel', status: 'persisted', createdAt }`.
No external task creation, memory write/confirmation, consent issuance, order,
purchase approval, playbook activation or operator action is proposed.

A resume of queued work loads the consented profile; the next resume prepares
recommendations and enters input_required. It never places an order. Results
stay private even when the server uses currently consented first-party memory
to prepare them. Customer confirmation of any purchase remains separate.
An input_required or canceled task cannot be resumed: return `CONFLICT`. A new
cancel key on an already canceled task also returns `CONFLICT` without another
transition. The same-key replay of a committed cancel remains safe afterward.

Use expectedVersion as an integer from 0 through 2,147,483,647 and a trimmed
8–160-character idempotency key, matching canonical first-party tasks. Under one transaction:
validate current delegation/capability and task ownership, then compare a
receipt scoped to `(tenant, customer, delegation, capability, task, operation,
idempotencyKey)` and its canonical input fingerprint. A committed same-request
retry never executes again and returns the *current sanitized status*, not its
old checkpoint/proposal response. Changed intent with the same key conflicts;
only a new key proceeds to version CAS and current state/consent checks.
Do not let a new capability replay another capability's operation or any private
first-party mutation key.
Final commit must recheck authority expiry/revocation and source revisions in
the write transaction, including when planning/catalog reads happened earlier.

The existing first-party service requires a customer principal. Do not bypass
that rule by constructing a fake customer principal for an external agent.
Future canonical mutation support must accept verified capability authority and
persist the actual external actor/delegation/capability provenance. Reuse the
existing transition/invalidation rules; do not duplicate policy in MCP callbacks.
This actor-aware mutation boundary requires further integrator review before
resume/cancel implementation.

## Consent, correction and errors

- Expired/revoked delegation or capability: deny discovery and all subsequent
  calls/replays. A read never creates consent or extends a lifetime.
- Expired/revoked retention consent: deny the export; scrub source preference
  values and retained value-bearing copies using canonical maintenance. All
  derived proposals and historical replay copies must be invalidated, including
  those for canceled tasks. Preserve only content-free provenance/denial data.
- Expired/revoked export approval: deny its reads and discard any server-cached
  projection. This does not revoke independent first-party retention consent or
  erase the customer's still-consented private source memory.
- Memory correction, replacement consent or selected revision removal: invalidate
  the entire pinned export. Never substitute the corrected/new value. A fresh
  explicit customer export approval is required before sharing it.
- Profile-consent withdrawal: deny reads and execution; customer-owned revocation
  cleanup must remain available through the existing first-party path.
- Task changes: reads/replays use current state. Stale expectedVersion conflicts;
  consent/revision changes invalidate derived proposals before any operation.

Authenticate before looking up a resource. For a registered task/export template,
unknown, foreign or unapproved IDs use the same SDK ResourceNotFoundError
(`-32602` in pinned server 2.3.1), with a constant unavailable message and no
private fields. When the template is unregistered (including the default-off
gate), the SDK returns that error code with `Resource not found: <requested URI>`
and `data.uri`; both echo only the caller-supplied URI. Malformed requests use
SDK invalid-params errors. Unavailable tools are
not registered; guessing them follows the SDK's unknown-tool behavior. For a
registered, authorized tool, execution failures use `isError: true` and a bounded
structured `{ ok: false, error: { code, message } }` with canonical typed codes.
No raw SQL/provider error or sensitive reason appears on the wire. Audit only
non-content IDs, capability/operation, timestamp and typed outcome.
An expired-consent read must commit owner-scoped privacy cleanup before mapping
the denied result to an MCP error; raising inside the cleanup transaction must
not roll the scrubbing back. No value may be serialized on that denial path.

Use `Cache-Control: private, no-store` and fresh authority on later server reads.
MCP has no standard resource cache-control field; SDK hints cannot enforce
revocation. The server cannot erase content already delivered to a client/model.
This contract does not implement the optional MCP Tasks extension.

## Current local acceptance and next bounded slice

Current milestone: review this contract, strengthen official-client *denial*
tests, and reuse isolated persistence tests for canonical consent/owner rules.
No new runtime capability is implemented. Absence of registration is the
production default-off gate; no environment/body toggle bypasses it.

Before any future registration, tests must prove legacy grants cannot discover,
read or mutate; wrong customer/tenant and guessed IDs reveal no data; expired,
revoked or corrected consent invalidates and scrubs; task/replay projections
contain no private memory/proposals; and mutations require independent scopes,
current ownership, idempotency and version CAS. Test simulated capabilities only
behind an explicitly injected local test fixture, never production credentials.

The integrator approved only a test-only read projection and permission resolver.
`customer-agent-read-fixture.ts` requires explicit `enabled: true` and
`NODE_ENV=test`, reloads injected synthetic evidence on each call, and exposes
only discover/status/export projection methods. Production routes/factory do
not import it. Read templates exist only in the test adapter; they are never
registered by production code. The fixture performs no database cleanup,
credential validation/issuance, persistence, replay lookup or mutation. Its
positive tests prove the proposed read model, not real database authorization.
The separate SQL tests prove canonical retention cleanup and tenant isolation.

Next bounded slice: review and model a test-only operation-replay receipt
projection, scoped to capability/delegation/task/action/key, without consulting
first-party keys or registering a production tool. Approval issuance, real
capability storage and positive production exposure still need separate explicit
permission and contract review. Resume/cancel follows the actor-aware mutation
contract; it is not smuggled into the read slice.

Follow-on checklist: customer approval/revocation UX (Person B), production
capability persistence/RLS and transactional enforcement, read-only rollout,
actor-aware task mutations, cross-transport orchestration, scheduler/lease
renewal and crash recovery, bounded retries, external-tool authority, evaluations
and hosted verification. Existing A2A leases/checkpoints do not establish a
long-horizon autonomous scheduler. Renderer/UI ownership stays with Person B.
