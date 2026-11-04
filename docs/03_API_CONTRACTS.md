# 03 — Frozen API contracts (integrator-owned)

The canonical TypeScript definitions for the existing commerce DTOs live in `src/contracts/index.ts`. A returns the specified shapes. B builds strictly against them. Both devs may request a change but cannot modify contracts unilaterally.

All first-party JSON responses use:

```ts
type Result<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; details?: unknown } };
```

The additive [team access review ADR](ADR_TEAM_ACCESS_REVIEW.md) defines the
hosted Manager-only staff roster and exact-version Operator offboarding command.
It preserves the fixed single-workspace authentication model and exposes no
authentication user IDs or credentials.

The additive [merchant source paging ADR](ADR_PAGED_MERCHANT_SOURCES.md) defines
bounded staff catalog/stock source pages while preserving the frozen source
snapshots, mapping metadata and integration receipts.

### Additive authentication ADR — hosted Supabase mode

This integrator-approved contract adds hosted authentication without changing any
existing commerce DTO. `AMBASSADORS_AUTH_MODE=local` permits only loopback local
demo personas. `AMBASSADORS_AUTH_MODE=supabase` disables `/api/v1/demo/session`
and requires a real Supabase Auth user. Login authenticates email and password
through Supabase Auth password sign-in. Before setting cookies, verify the returned
user with Supabase Auth `getUser()` and resolve the current role, actor, customer,
and tenant from the service-only `auth_bindings` mapping. Repeat that verification
and fresh mapping lookup on every authenticated request. The mapping is
authoritative; never accept role, actor, customer, or tenant identity from request
data or unverified token claims.

The hosted principal returned in JSON is:

```ts
type HostedAuthSession = {
  actorId: ID;
  role: 'customer' | 'operator' | 'manager';
  customerId?: ID;
  orgId: 'northline';
  expiresAt: number; // Unix epoch milliseconds, matching the server Principal.
  simulated: false;
};
```

| Endpoint | Body | Returns |
|---|---|---|
| `POST /api/v1/auth/login` | `{ email, password }` | `Result<HostedAuthSession>`; sets hosted auth cookies |
| `POST /api/v1/auth/refresh` | `{}` | `Result<HostedAuthSession>`; refreshes cookies |
| `GET /api/v1/auth/session` | — | `Result<HostedAuthSession>` for the current user |
| `POST /api/v1/auth/logout` | `{}` | `Result<{ signedOut: true }>`; clears auth cookies |

Auth/access/refresh tokens are carried only in cookies and never returned in JSON,
URLs, or logs. Cookies are `HttpOnly` and `SameSite=Strict`. Non-loopback hosted
origins must use HTTPS and `Secure` cookies. For loopback development, cookies may
omit `Secure`, including when `AMBASSADORS_AUTH_MODE=supabase` is used for
backend-only end-to-end tests against real Supabase Auth; this transport exception
does not enable local mock authentication. Require `Origin` to exactly match the configured `AMBASSADORS_APP_ORIGIN`
on every auth mutation (`login`, `refresh`, and `logout`) and every
cookie-authenticated state-changing request. Do not provide public signup or
accept role or tenant selection during login. Keep `SUPABASE_SERVICE_ROLE_KEY`
server-only.

The existing `DemoPurchaseConsent.authorizationToken` remains the scoped purchase
consent credential in the unchanged commerce DTO; it is not an authentication
session token.

### One-time credential delivery

The initial successful DTOs for `POST /api/v1/consents` and
`POST /api/v1/agent-delegations` keep their existing shapes. Return
`authorizationToken` and `token` only in the initial successful response. Never
persist either credential in `mutation_receipts`, events, logs, task state, or
protocol traces. Store only credential digests in their resource records and a
non-secret receipt for idempotency.

Repeating either credential-issuing request with the same idempotency key and the
same request returns HTTP 409 `CONFLICT`, with
`details: { reason: 'CREDENTIAL_ALREADY_ISSUED', receipt: <non-secret metadata> }`;
the receipt must not contain `authorizationToken` or `token`. Reusing a key for a
different request remains `CONFLICT`. This replay exception applies only to
credential-issuing consent and delegation mutations. Existing order and other
mutation replay behavior is unchanged.

If the first response is lost, the credential cannot be recovered by retrying.
The customer must explicitly confirm again with a fresh key to issue purchase
consent, or revoke the existing delegation and issue another with a fresh key.
Add a local database migration that removes any existing raw `authorizationToken`
and `token` fields from credential-issue mutation receipts while preserving
non-secret receipt metadata. This milestone applies migrations and verifies them
locally only; it does not write to a hosted database or change hosted settings.

### Hosted agent delegation

Hosted A2A and MCP requests use a separate persisted, revocable customer
delegation, not a Supabase auth/session token. Issue and revoke grants with:

```ts
type AgentDelegationIssue = {
  id: ID;
  customerId: ID;
  allowPurchases: boolean;
  expiresAt: string; // ISO 8601 timestamp.
  token: string; // Opaque external-agent credential, not a Supabase JWT.
};
```

| Endpoint | Body | Returns |
|---|---|---|
| `POST /api/v1/agent-delegations` | `{ allowPurchases?: boolean, expiresInSeconds: number, idempotencyKey }` | `Result<AgentDelegationIssue>` |
| `POST /api/v1/agent-delegations/:id/revoke` | `{ idempotencyKey }` | `Result<{ id: ID, revoked: true }>` |

These routes require an authenticated hosted `customer` principal. Derive the
customer and `northline` tenant from the verified session; accept neither in the
request. `allowPurchases` defaults to `false`; `expiresInSeconds` must be an
integer from 60 through 3600. Only the owning customer can revoke a grant.
The server stores only a token digest on the delegation record, with RLS and
service-role-only access. Present the token on protocol requests as
`Authorization: Bearer <token>`. Apply the one-time credential-delivery rule
above: the initial response contains the opaque token, and mutation receipts
contain only non-secret delegation metadata. Never put the token in logs.

Check the delegation's digest, owner, expiry, revocation state, tenant and scope
on every hosted A2A/MCP request. `allowPurchases: true` only permits invoking the
purchase capability; each purchase still requires separate fresh product-scoped
customer consent and the existing customer budget/atomic commerce checks. Add no
delegation budget field. In local mode, retain the existing environment-configured
demo agent token for regression compatibility; hosted protocols must use persisted
delegations.

### Customer-owned agent memory and resumable tasks

This additive first-party API stores one durable agent per customer, explicit
recommendation-memory consent and provenance, and resumable deterministic
recommendation tasks. All routes require an authenticated `customer` principal;
derive customer and actor identity from that principal and reject caller-supplied
identity. Each mutation requires an `idempotencyKey`. First-party JSON responses
use the existing `Result<T>` envelope.

```ts
type CustomerAgent = {
  id: ID;
  customerId: ID;
  status: 'active';
  createdAt: string;
};

type MemoryConsent = {
  id: ID;
  agentId: ID;
  purpose: 'recommendations';
  expiresAt: string;
  revokedAt?: string;
};

type CustomerMemory = {
  id: ID;
  agentId: ID;
  key: 'preferred_styles' | 'preferred_colors';
  value: string[];
  revision: number;
  consentId: ID;
  provenance: {
    kind: 'customer_confirmation';
    actorId: ID;
    receiptId: ID;
  };
  supersedesId?: ID;
  createdAt: string;
};

type CustomerBrain = {
  agent: CustomerAgent;
  profile: Customer;
  memories: CustomerMemory[];
  revision: number;
};

type CustomerTask = {
  id: ID;
  agentId: ID;
  customerId: ID;
  kind: 'prepare_recommendations';
  state: 'queued' | 'running' | 'input_required' | 'canceled';
  version: number;
  checkpoint: {
    step: 'queued' | 'profile_loaded' | 'proposals_ready';
    brainRevision?: number;
    proposals?: PersonalAgentResponse;
  };
  createdAt: string;
  updatedAt: string;
};
```

| Endpoint | Body | Returns |
|---|---|---|
| `POST /api/v1/customer-agent/bootstrap` | `{ idempotencyKey }` | `Result<CustomerAgent>`; one agent per customer |
| `GET /api/v1/customer-agent/brain` | — | `Result<CustomerBrain>` |
| `POST /api/v1/customer-agent/memory-consents` | `{ purpose: 'recommendations', expiresInSeconds, idempotencyKey }` | `Result<MemoryConsent>` |
| `POST /api/v1/customer-agent/memory-consents/:id/revoke` | `{ idempotencyKey }` | `Result<MemoryConsent>` |
| `POST /api/v1/customer-agent/memories` | `{ consentId, key, value, supersedesId?, idempotencyKey }` | `Result<CustomerMemory>` |
| `POST /api/v1/customer-agent/tasks` | `{ kind: 'prepare_recommendations', idempotencyKey }` | `Result<CustomerTask>` |
| `GET /api/v1/customer-agent/tasks/:id` | — | `Result<CustomerTask>` |
| `POST /api/v1/customer-agent/tasks/:id/advance` | `{ expectedVersion, idempotencyKey }` | `Result<CustomerTask>` |
| `POST /api/v1/customer-agent/tasks/:id/cancel` | `{ expectedVersion, idempotencyKey }` | `Result<CustomerTask>` |
| `GET /api/v1/customer-agent/tasks/:id/surface` | — | `Result<{ taskId: ID, expectedVersion: number, messages: A2UIMessage[] }>` |
| `POST /api/v1/customer-agent/tasks/:id/actions` | `{ idempotencyKey, message: A2UIActionMessage }` | `Result<CustomerTask>` |

`A2UIMessage` means the official A2UI v0.9.1 `createSurface` and
`updateComponents` message schema, restricted to `Text`, `Column`, and `Button`.
Use the official schema as the wire format rather than defining a second envelope.

`expiresInSeconds` for memory consent must be an integer from 60 through
2,592,000. A memory write requires an active, unexpired recommendation consent
owned by the current customer. Accept only the listed memory keys. Derive
`provenance.actorId` and `receiptId` server-side; when `supersedesId` is supplied,
it must identify the current value for the same customer, agent, and key. The
`receiptId` identifies a persisted, non-commerce customer-confirmation receipt,
not an order `ActionReceipt`. Memory updates append a revision instead of
overwriting provenance; only the current, unrevoked revision is exposed in the
active brain.

Granting a new recommendation-memory consent replaces any earlier unrevoked,
unexpired recommendation-memory consent for the same customer and agent. Under
the agent lock, retire each prior consent by setting its `expiresAt` to the
retirement time, scrubbing its preference values and removing those values from
memory-write replay receipts. Preserve only content-free consent and memory
provenance, and emit an `agent_memory_consent_superseded` event with non-content
identifiers. A new consent carries no prior values; the customer must enter and
confirm preferences again. Increment the brain revision and invalidate
proposals/checkpoints tied to the retired consent. Replaying the prior grant's
idempotency key returns the same consent ID with `expiresAt` updated to its
retirement time; replay never restores prior memory.

Explicit revocation also scrubs stored preference values and memory-write
receipt values, preserves only non-content consent/provenance metadata, and
increments the brain revision. An authenticated customer may revoke an existing
customer-owned memory consent after base profile consent is withdrawn, provided
the customer's agent identity already exists. This cleanup action returns the
existing `MemoryConsent` shape with `revokedAt`; it does not restore profile or
brain/task reads, permit new consent or memory writes, create or advance tasks,
execute recommendations, or authorize purchases. Those operations remain
subject to active base profile consent and their existing authorization rules.

`advance` performs at most one deterministic checkpoint per request and requires
an exact `expectedVersion`; stale task versions return `CONFLICT`. Memory or
consent changes invalidate proposals made against an older `brainRevision`; do
not serve or act on those proposals. A task that reaches `proposals_ready` enters
`input_required`. It does not place an order or grant purchase authority. Any
purchase still requires separate fresh consent through the existing commerce
contract.

For task advance, cancel, and A2UI action mutations, first enforce customer and
task ownership, then look up the idempotency receipt and compare its request
fingerprint before checking task-version or surface freshness. A same-key,
same-request replay returns its stored non-secret `CustomerTask` outcome. A
same-key, changed-request replay returns `CONFLICT`. Only a new key proceeds to
compare-and-swap and action-handle validation; a new key against an old task
version or surface returns `CONFLICT` without executing the action.

The task surface uses the official A2UI `v0.9.1` message schema and supports only
`createSurface`/`updateComponents` messages containing `Text`, `Column`, and
`Button`. A button's server-issued action handle is bound to its customer, task,
surface, component, and task version. The action endpoint accepts only the
`resume_task` and `cancel_task` actions in the DTO below; map them to the same
version-checked task transitions. Reject unknown components, actions, stale
versions, or handles not present on the current task surface, and recheck the
customer/task/action binding at execution time. Resolve `sourceComponentId` only
against the server-issued binding for the current surface; never trust a client
supplied action target.

```ts
type A2UIActionMessage = {
  version: 'v0.9.1';
  action: {
    name: 'resume_task' | 'cancel_task';
    surfaceId: ID;
    sourceComponentId: ID;
    timestamp: string;
    context: { taskId: ID; expectedVersion: number };
  };
};
```

Persist customer-agent task state and checkpoints so first-party API reads and
deterministic advances resume after a server restart. Existing A2A and MCP routes
remain official protocol adapters around shared domain and policy services; the
customer-agent task and checkpoint routes in this ADR are first-party JSON API
routes. The bounded local A2A implementation persists terminal task snapshots.
Live event-bus updates remain deferred. The first-call behavior of the existing
synchronous A2A skill remains unchanged. `SendMessage` replay handling below
applies in both synchronous and checkpointed modes; only the optional
checkpoint-control extension adds explicit checkpoint continuation and resume.
The local harness uses the existing local demo authentication and agent token;
this contract adds no external credential and does not authorize hosted
execution, grants, or billing.

### Customer-agent outreach draft (additive ADR, 2026-10-28)

`GET /api/v1/customer-agent/tasks/:id/outreach` returns
`Result<CustomerOutreachDraft>` as defined in `src/contracts/index.ts`.
It requires the owning customer session, active profile consent, and a current
`input_required` / `proposals_ready` task. Stale, canceled, or incomplete tasks
cannot produce outreach. The server derives the message and analysis from the
persisted recommendation proposal and authoritative customer/catalog data;
the caller supplies no recipient, price, identity, or message body.

This is a read of a prepared SMS draft. It performs no provider call, queues no
send, and reports `state: 'draft'` with `delivery.state: 'not_configured'`.
Provider acceptance or delivery must never be inferred from this draft.

### Local Telegram delivery and A2UI (additive ADR, 2026-10-28)

The local-only Telegram sender sends a server-generated message and interactive
controls to one configured private chat. The same chat may represent Maya,
Jordan and Priya. Callers cannot override the bot, chat, or message body.

| Endpoint | Input | Returns |
|---|---|---|
| `GET /api/v1/notifications/telegram/status` | — | `Result<LocalTelegramConnectionStatus>`; configuration metadata only |
| `GET /api/v1/customer-agent/tasks/:id/outreach/telegram/preview` | — | `Result<LocalTelegramPreview>`; exact text, buttons and canonical A2UI messages |
| `POST /api/v1/customer-agent/tasks/:id/outreach/telegram/send` | `{ expectedVersion, idempotencyKey }` | `Result<LocalTelegramReceipt>` |
| `GET /api/v1/customer-agent/tasks/:id/outreach/telegram/delivery?receiptId=:receiptId` | — | `Result<LocalTelegramReceipt>` |

Require local authentication mode, the exact configured loopback origin, an
owning authenticated customer, and `AMBASSADORS_LOCAL_TELEGRAM_ENABLED=true`.
Mutations require matching Origin. Validate current consent, task version and
brain revision. Reserve a durable send before provider I/O; one reservation per
customer/task/version prevents duplicate sends. Replays return the same receipt;
changed requests conflict. Ambiguous outcomes never resend automatically.

The Bot API's successful response maps to `accepted`, never delivered or read.
Provider message IDs and chat IDs stay server-side; the browser sees a masked
chat and a local receipt. Receipt storage survives commerce resets.

The existing canonical A2UI v0.9.1 Text/Column/Button surface is rendered in the
web workspace and adapted to Telegram text and inline keyboard buttons. Button
handles are opaque, signed, expiring and bound to the exact chat, outbound
message, customer, task, version, component and action. Only the existing
`resume_task` and `cancel_task` transitions are permitted. Purchase approval
remains separate. The next task checkpoint produces a fresh card and new handles.

A local polling worker calls `POST /api/internal/telegram/poll` with an
environment-only worker credential. This route accepts only the exact loopback
origin in local mode and rejects browser sessions without that worker credential.
It derives task/customer ownership from persisted outbound bindings, validates
the existing A2UI action, and uses canonical task transitions. Durable provider
update offsets and task idempotency receipts protect replay across restarts.
No public webhook or hosted service is required.

### Commerce read endpoints

### Customer context, reasoning, and storefront (additive ADR, 2026-10-28)

The integrator-approved types are exported from `src/contracts/index.ts`.
These additive routes do not change the frozen commerce or task-action contracts.

| Endpoint | Input / result |
|---|---|
| `POST /api/v1/customers` | `CustomerContextInput` → `Result<CustomerContextView>`; staff only |
| `GET /api/v1/customers/:id/context` | `Result<CustomerContextView>`; staff or owning customer |
| `PUT /api/v1/customers/:id/context` | `CustomerContextInput & { expectedRevision }` → updated view; staff only |
| `GET /api/v1/customer-agent/tasks/:id/reasoning` | `Result<CustomerTaskReasoning>` |
| `POST /api/v1/customer-agent/tasks/:id/reasoning` | `{ expectedVersion, idempotencyKey }` → saved reasoning |

Context mutations use revision checks, explicit profile/model consent and durable
idempotency receipts. A context edit increments the customer brain revision;
old task proposals cannot be committed as current. Ranking is deterministic from
styles, colors, budget, sale and stock. Completed orders add preference signals
and exclude recently bought items. OpenAI receives only the authorized context
and eligible catalog candidates, writes explanations, and cannot set prices or
authorize purchases. Model calls reserve a task/version slot before provider I/O;
unknown outcomes are not retried automatically.

`/api/v1/customers/:id/agent/*` is a trusted staff adapter for the corresponding
first-party bootstrap, brain, task, reasoning and Telegram endpoints. It derives
tenant and operator identity from the staff session and checks the selected
customer in the database. It never mints purchase consent or changes the staff
cookie. Dynamic customer IDs are issued only after a database ownership check.

`/shop/:customerId` uses `/api/portal/*` and the separate HttpOnly
`ambassadors_portal_session` cookie scoped to `/api/portal`. Session selection is
local-only and checks an existing, consented customer. Catalog, context, consent,
order and preference routes derive customer identity from that cookie. Explicit
one-item consent and the existing canonical order function determine every
purchase. Orders return `PortalOrderResult`; follow-up failure never rolls back
an already committed order. Contact choices are `proactive`, `transactional`, or
`none`. Promotional cards require `proactive`; order confirmations allow
transactional messages and always respect `none`.

The Telegram shopping surface adds `explain_product`, `choose_product`, and
`more_options` to a separate A2UI v0.9.1 producer. Signed callback bindings retain
the exact owner, task/version, product and action. Product cards use current
server prices and saved explanations; a card without reference imagery remains
a functional text card. A choice records interest and does not create an order.

### Local workflow policies (additive ADR, 2026-10-28)

`GET /api/v1/workflows` returns `Result<WorkflowWorkspace>` for staff: the
`purchase_confirmation` and `personalized_followup` definitions, persisted
24-hour activity, contact-preference counts and evidence-based proposals.
`PUT /api/v1/workflows/:id` accepts `{ expectedRevision, enabled, idempotencyKey }`
and returns `Result<WorkflowDefinition>`. Only a manager may apply a change.
Revisions and receipts prevent stale or duplicate updates. Proposals use saved
signals and do not activate themselves. These rules govern actual post-purchase
behavior in the local storefront; they do not claim hosted automation support.

`POST /api/v1/workflows/promotion_recommendations/run` is retired by the durable
manual customer experiences ADR below. It returns `NOT_CONFIGURED` with the new
endpoint and performs no foreground effects. Historical manual-run receipts remain
readable through existing activity and outcomes.

`GET /api/v1/workflows/shipment_recovery/preview?customerId=:id` returns
`Result<ShipmentRecoveryPreview>` for staff. It uses the customer's actual latest
completed order and current eligible recommendations, prioritizing the bought
item's color and shared styles. Suggested goodwill prices are computed server-side
as a proposed ten-percent reduction. This explicit shipment-delay scenario does
not claim a live carrier event, send a message, issue a coupon or alter checkout
prices. A missing purchase returns `state: 'needs_purchase'`.

### Commerce read endpoint table

### Durable purchase workflow jobs (additive ADR, 2026-10-28)

The integrator approves `WorkflowJob`, `WorkflowJobEvent`, `WorkflowJobList` and
`WorkflowJobDetail` in `src/contracts/index.ts`. Existing commerce DTO fields stay
unchanged. `PortalOrderResult.workflowJobs` is optional and contains the durable
job decisions associated with the completed purchase receipt; queued work does
not populate `confirmation` or `outreach` as accepted or failed.

| Endpoint | Input / result |
|---|---|
| `GET /api/v1/workflow-jobs` | Optional `customerId` and `state`; latest bounded jobs as `Result<WorkflowJobList>`; staff only |
| `GET /api/v1/workflow-jobs/:id` | `Result<WorkflowJobDetail>`; staff only |
| `POST /api/v1/workflow-jobs/:id/retry` | `{ expectedVersion, idempotencyKey }` → `Result<WorkflowJobDetail>`; manager only, safe recovery classes only |
| `POST /api/v1/workflow-jobs/:id/cancel` | Same versioned input/result; manager only, cancelable jobs only |
| `GET /api/portal/workflow-jobs?customerId=:id&orderId=:id` | Owner-bound `Result<WorkflowJobList>`; expected customer must match portal cookie |

In the local enabled slice, an action-receipt trigger enqueues workflow decisions
in the same transaction as commerce. Installation performs no historical
backfill. Every workflow/receipt pair is unique, including replayed purchases and
orders completed by an operator or another commerce adapter.
Rules disabled at purchase time, withdrawn profile consent and ineligible
contact preferences create permanent `skipped` decisions. Enabling a rule later
does not retroactively contact customers for those receipts.

A private local worker claims bounded jobs with leases and fencing. Every
checkpoint and completion verifies ownership and expiry; source customer and
receipt are resolved server-side. Current consent, contact policy and workflow
configuration are checked before external effects. Stable job-derived keys
reuse committed database work. Interrupted provider work becomes
`needs_attention` unless an authoritative saved outcome proves completion; it is
never blindly replayed. `accepted` means provider acceptance, not delivery or
engagement. Cancellation prevents subsequent effects and cannot retract a send
already accepted by a provider.

Staff reads expose sanitized correlation IDs, state, steps, versions and events;
lease credentials, raw provider payloads, secrets and message content stay
server-side. Retry eligibility comes from the server, not the browser. The
legacy synchronous flow remains available only when both database and web feature
flags are disabled and the receipt has no durable job decisions. Existing jobs
retain dispatch ownership across flag changes; mismatched flags fail explicitly
instead of silently falling back to an inline send.

### Customer-owned Telegram connections (additive ADR, 2026-10-28)

The integrator approves `TelegramContactPurpose`, `TelegramContact`,
`TelegramConnectionWorkspace` and `TelegramLinkIssue`. This slice remains local:
the existing portal cookie identifies the customer and every route additionally
requires the displayed `customerId` to match it. Mutations retain same-origin
checks. DTOs never contain chat IDs, private Telegram names, phone numbers,
challenge digests, bot tokens or recoverable destinations.

| Endpoint | Input / result |
|---|---|
| `GET /api/portal/telegram?customerId=:id` | `Result<TelegramConnectionWorkspace>`; pending metadata is visible only to its originating browser |
| `POST /api/portal/telegram/links` | `{ customerId, purpose, expectedContactRevision: number \| null, idempotencyKey }` → `Result<TelegramLinkIssue>` once |
| `POST /api/portal/telegram/links/:id/confirm` | `{ customerId, expectedContactRevision: number \| null, idempotencyKey }` → `Result<TelegramConnectionWorkspace>` |
| `POST /api/portal/telegram/contacts/:id/revoke` | `{ customerId, expectedRevision, idempotencyKey }` → `Result<TelegramConnectionWorkspace>` |
| `POST /api/portal/telegram/contacts/:id/purpose` | `{ customerId, purpose, expectedRevision, idempotencyKey }` → `Result<TelegramConnectionWorkspace>` |

Issuance creates a 32-byte base64url challenge, stores only its digest and expires
it after ten minutes. A dedicated random HttpOnly, SameSite=Strict cookie scoped
to `/api/portal/telegram` binds the browser; persist only its digest. This binding
survives ordinary portal cookie rotation. Same-key issuance replay returns
`CONFLICT` with reason `CREDENTIAL_ALREADY_ISSUED` and non-secret pending metadata;
the deep link is neither persisted nor returned twice. Changed input or browser
binding with the same key conflicts. A fresh issuance supersedes earlier pending
challenges without changing an active contact.

Only a matching private `/start` proof from the same Telegram sender/chat may
verify a live challenge for the configured bot. Verification cannot activate a
contact. The originating browser must explicitly confirm the verified challenge,
with current customer and contact revision, before activation. First proof wins;
same-chat replay is harmless and a different chat cannot replace it. Expired,
superseded, group-chat, mismatched-sender and unbound `/start` messages cannot bind
an identity. The existing single update cursor processes starts and callbacks.

Contacts have monotonic revisions across relink, purpose changes and revocation.
There is at most one active customer-linked owner of each bot/private chat.
Only explicit local `shared_demo` records for Maya/Jordan/Priya may share the
configured demonstration recipient. Labels are generic: “Your connected private
Telegram chat” or “Workspace Telegram chat.” Revocation never restores a global
recipient fallback. Effective permission intersects contact purpose, current
customer messaging preference, profile consent and workflow policy; connecting
does not change those preferences.

Jobs, send receipts and callback bindings snapshot contact identity and revision.
Current bindings are checked before model/provider effects and callback mutations.
Relink, revoke or purpose change invalidates old pending work instead of retargeting
it; historical accepted receipts remain historical evidence. Existing unbound
queued jobs are explicitly skipped. Installation performs no implicit migration
of arbitrary customers into the configured recipient.

### Shipment-delay goodwill offers (additive local ADR, 2026-10-28)

The integrator approves the additive `RecoveryCase`, `RecoveryOffer`,
`RecoveryCaseDetail`, `RecoveryCaseList`, `CustomerRecoveryOffer` and
`PortalRecoveryOffers` types. Existing ordinary consent and order request DTOs
stay unchanged. `WorkflowJob.workflowId` additionally accepts
`shipment_recovery_offer`, with optional `sourceOfferId` and
`sourceOfferVersion`; its existing order/receipt/run IDs identify the original
completed purchase. `ruleRevision` is one for the initial fixed goodwill policy.

| Endpoint | Input / result |
|---|---|
| `GET /api/v1/recovery-cases` | Optional `customerId`; staff `Result<RecoveryCaseList>` |
| `POST /api/v1/recovery-cases` | Operator `{ orderId, delayEvidence, idempotencyKey }` → `Result<RecoveryCaseDetail>` |
| `GET /api/v1/recovery-cases/:id` | Staff `Result<RecoveryCaseDetail>` with current eligible same-color matches |
| `POST /api/v1/recovery-cases/:id/proposals` | Operator `{ productId, expectedVersion, idempotencyKey }` → `Result<RecoveryCaseDetail>` |
| `POST /api/v1/recovery-offers/:id/decision` | A different manager `{ decision: 'approve' \| 'reject', expectedVersion, reviewNotes, idempotencyKey }` → `Result<RecoveryCaseDetail>` |
| `POST /api/v1/recovery-offers/:id/revoke` | Manager `{ expectedVersion, reviewNotes, idempotencyKey }` → `Result<RecoveryCaseDetail>` |
| `GET /api/portal/recovery-offers?customerId=:id` | Cookie owner must equal expected customer; `Result<PortalRecoveryOffers>` |
| `POST /api/portal/recovery-offers/:id/consents` | `{ customerId, expectedVersion, idempotencyKey }` → existing `Result<DemoPurchaseConsent>` |

The operator reports a delay against an explicit completed order; the server
derives its customer and receipt. One recovery case is allowed per original
order, with idempotent repeated reporting. Its evidence is an operator report,
not a claimed carrier integration. Proposals select a current eligible same-color
product, quantity one, a fixed ten-percent discount (rounded to integer cents)
and a fixed expiry twenty-four hours after proposal creation. Catalog price and
product scope are snapshotted. Reject, revoke or expiry permits a new proposal;
approved or redeemed scope cannot be silently edited. Staff decisions require
CAS, idempotency and persisted audit evidence; proposal and approval actors differ.

Approval atomically queues one notification per offer/approval version. It uses
the existing durable worker and contact revision fences, with proactive contact
permission because the message promotes an additional purchase. Revocation,
expiry, redemption, changed scope or contact invalidates pending notification
work; ambiguous sends never blindly replay. Notification is not purchase consent.
The local message directs the customer to their separate storefront; do not
advertise a phone-accessible loopback checkout URL.

The storefront shows the original delayed item, proposed item, catalog price,
discounted total and expiry. Customer DTOs omit staff evidence and review notes.
The customer explicitly approves a new one-item simulated purchase. The special
consent endpoint derives product and price server-side and binds the scoped token
to this offer/version. Canonical commerce resolves that binding under locks,
revalidates current owner, consent, budget, approval, expiry, product snapshot and
online stock, then atomically saves one discounted order/receipt and redemption.
Ordinary consent has no offer binding and retains existing behavior. No caller
supplies a discount; catalog prices never change. Replays return the saved result;
two concurrent redemptions cannot consume an offer or stock twice.

Discounted orders are online-only in this first slice. Missing stock returns a
typed stock conflict with the whole attempt rolled back, rather than creating a
discounted pending store-fulfillment order. Original orders are neither cancelled
nor replaced by the additional purchase. All storage/commerce extensions install
only through the guarded loopback setup; this ADR does not authorize a hosted
schema or production payment rollout.
First-party recovery APIs additionally require
`AMBASSADORS_RECOVERY_OFFERS_ENABLED=true`; the local launcher enables it only
after installing the matching private schema and queue implementation. Clients
hide unavailable recovery surfaces on `NOT_CONFIGURED` while retaining the
existing shipment-recovery preview.

### Customer reply intake (additive local ADR, 2026-10-28)

The local Telegram poller may record private text replies to an exact accepted
bot message. Both customer-linked and shared workspace chats require
`reply_to_message.message_id`; ordinary unthreaded text never selects a customer.
Resolve exactly one persisted source across recommendation introductions, product
cards, order confirmations and recovery-offer deliveries, using bot digest, chat
hash and provider message ID. Recheck the source contact's active ID, revision,
purpose and customer consent. A redeemed or expired offer can still be the source
of a support reply. Accepted introduction evidence remains valid if a later card
failed. Reject ambiguous, foreign, revoked, group or non-text input. Deduplicate
both provider update ID and incoming message ID before advancing the poll cursor.

| Endpoint | Contract |
|---|---|
| `GET /api/v1/customer-replies?customerId=:id` | Staff `Result<CustomerReplyList>`; optional selected-customer filter |
| `POST /api/v1/customer-replies/:id/review` | Operator `{ status: 'reviewed' \| 'resolved', notes, expectedVersion, idempotencyKey }` → `Result<CustomerReply>` |

`CustomerReply` contains immutable `text` (1–4096 characters), the customer,
`source: { kind, id, referenceId }`, `status`, `version`, `receivedAt`, and nullable
`reviewNotes`, `reviewedBy`, `reviewedAt`. Source `id` identifies our receipt;
`referenceId` identifies its task, order or offer. The DTO omits provider message
IDs, chat identifiers, hashes and contact credentials. Notes are 10–2000
characters. Allow open → reviewed/resolved and reviewed → reviewed/resolved;
resolved is terminal. Exact mutation replay returns its saved receipt; a changed
payload or stale version conflicts. Persist each operator transition in audit.

Raw replies are untrusted content, stored only in a private local schema with
service-role RPC access. Intake does not send an acknowledgment, run a model,
change contact choices, alter purchases, or automatically save preferences. The
operator can copy a reply and open the existing customer-context editor for a
separate explicit CAS save. This inbox is distinct from fulfillment exceptions.
Require local mode and `AMBASSADORS_CUSTOMER_REPLIES_ENABLED=true`; the launcher
enables it after installing the matching schema. This does not authorize a hosted
rollout or a staff reply composer.

### Operator Telegram responses (additive local ADR, 2026-10-28)

An Operator can author one support response to an incoming customer reply,
including a reviewed or resolved reply. Response delivery is independent of case
review, preferences, models and commerce. Managers inspect read-only.

| Endpoint | Contract |
|---|---|
| `GET /api/v1/customer-replies/:id/response` | Staff `Result<CustomerReplyResponseWorkspace>` |
| `POST /api/v1/customer-replies/:id/response` | Operator `{ text, expectedReplyVersion, idempotencyKey }` → `Result<CustomerReplyResponse>` |

Preserve the submitted plain text (1–4096 characters, nonblank). Queue creation
checks the incoming reply's version. Later review changes do not invalidate the
queued text or mutate the incoming reply. A unique source-reply binding permits
one response per incoming message: exact command replay returns the original
enqueue receipt; changed replay conflicts, and a new key cannot bypass an
existing response, including an unknown outcome. There is no retry/edit/cancel
API in this bounded slice; every outcome stays visible. A customer's next message
creates the next incoming turn.

Customer and destination derive exclusively from the source reply's immutable
contact snapshot. Require current customer consent, message preference other than
`none`, and the same active contact ID/revision/purpose/bot/chat. Either contact
purpose permits this transactional support reply; relinking never retargets an
old response. Check at enqueue, reservation and immediately before the provider
request. Do not send marketing, attachments, cards, model-generated content or
an unthreaded fallback. Telegram receives plain text with `reply_parameters`
targeting the persisted incoming message ID and
`allow_sending_without_reply: false`. Verify returned chat/message/target before
recording acceptance.

Use a private outbox with fenced leases and a separate immutable send reservation.
An expired unreserved lease may safely resume; a reserved ambiguous outcome moves
to `needs_attention` and never automatically sends again. Persist exact late
acceptance against the original reservation owner/fence without granting a lease;
current-lease completion or recovery reconciles that evidence. The public DTO
contains the human text, IDs, status, author, timestamps and a safe reason code;
it omits provider message IDs, destinations and credentials. Private command
receipts and audit follow the source customer on reset. Public events omit text.

The existing authenticated worker endpoint accepts one strict optional selector,
`queue=customer_reply`; no selector retains purchase behavior. The same supervised
daemon alternates the two fixed queues to avoid support starvation. It processes
one response per selected support cycle. Enable sending only in the local inbox
and durable-worker environment with `AMBASSADORS_OPERATOR_REPLIES_ENABLED=true`.
The launcher enables it after installing the matching private schema unless
explicitly disabled. GET retains existing delivery history while sending is off.

An accepted response becomes a valid reply-intake source with
`source.kind='operator_reply'`, `source.id` equal to the response ID and
`referenceId` equal to the original incoming reply ID. The usual exact bot/chat
and current-contact checks apply, so shared chats remain customer-specific.

### Investigation of uncertain responses (additive local ADR, 2026-10-28)

A Manager may acknowledge one investigation of an uncertain operator response.
This records human review only: delivery stays uncertain, the original reservation
and one-response limit remain, and no resend, acceptance, case resolution or
preference change is authorized.

`CustomerReplyResponseWorkspace.review` contains a separate version (0 or 1),
unreviewed/acknowledged status, nullable private notes/reviewer/time, and
server-derived `canAcknowledge`/finite `blockedReason`. A Manager-only
`POST /api/v1/customer-replies/:replyId/response/review` accepts
`{ expectedReviewVersion: 0, notes, idempotencyKey }` and returns
`Result<CustomerReplyResponseWorkspace>`. Notes are trimmed, 10–2000 characters.
One acknowledgment is immutable; there is no edit or reopen action in this slice.
Exact command replay returns its saved snapshot; changed payload or a second
acknowledgment conflicts. The client refreshes the workspace after acknowledgment
because provider evidence may have advanced independently.

Require the existing response, original send reservation, persisted uncertain
state, no accepted/failed evidence, and unreviewed version zero. Serialize against
provider settlement using the same evidence advisory lock before the response
row lock. Terminal proof committed first causes a conflict; genuine proof arriving
after acknowledgment remains valid and reconciles delivery without erasing the
historical review. Review remains available to a local authorized Manager when
Telegram/sending is disabled or the contact is revoked. Private review and command
receipts follow their response/customer on reset; public events omit notes.

Public response-workspace reads project known accepted/failed evidence immediately
without waiting for job reconciliation. Private claim/guard DTOs and worker lease
semantics remain unchanged, and GET does not mutate state. A Manager is never
offered acknowledgment of a known outcome. Finite review blocks are
`MANAGER_REQUIRED`, `OUTCOME_KNOWN`, `NOT_UNCERTAIN`, `ALREADY_ACKNOWLEDGED`.

The operations dashboard counts only unacknowledged uncertain outcomes in its
actionable attention. A separate `acknowledgedResponseUncertainty` backlog count
retains reviewed uncertainty visibly; terminal provider proof removes both
uncertainty buckets. Labels say “Manager reviewed; send outcome still unknown”
and never imply delivery or success.

### Relationship outcomes (additive local ADR, 2026-10-28)

`GET /api/v1/outcomes` returns staff-only `Result<RelationshipOutcomes>` for the
whole workspace. Require the local configured database; unavailable storage must
not become fabricated zero counts. A single SQL snapshot anchors `asOf` and the
inclusive 24-hour window `[windowStart, asOf]`.

Period counts use distinct persisted source IDs and authoritative timestamps:

- Sales `completedOrders`: completed orders joined to their canonical action
  receipt, using receipt creation time, including later store completion.
- Marketing `promotionsAccepted`: exact manual-run/accepted-parent receipt
  binding with accepted initial-card evidence, using the parent acceptance time.
  `followupsAccepted` uses full linked acceptance evidence, including the durable
  exact required-card proof after interrupted wrapper settlement. Required-card
  evidence determines the time; unrelated later cards and job recovery timestamps
  do not move an outcome into a new period. An introduction alone is insufficient.
- Support `repliesReceived`: incoming receipt time; `repliesResolved`: distinct
  incoming IDs with a resolution audit in the window; `operatorRepliesAccepted`:
  immutable accepted provider evidence, even before job reconciliation;
  `recoveryPurchasesCompleted`: an exact redeemed offer/order/action-receipt join
  using receipt creation time. Recovery purchases also appear in Sales: do not sum
  categories into an invented total or completion percentage.

Current backlog is separate from period totals: open/reviewed incoming replies,
queued/running operator responses, unresolved response outcomes requiring
attention, current proposed unexpired recovery offers, and pending/in-progress
fulfillment exceptions. Known accepted or
failed response evidence removes pending/uncertain backlog even if job state has
not reconciled. Historical results and backlog remain readable while sending is
disabled; current contact revocation does not erase historical acceptance.

Return at most five attention items with safe kind, source/reference IDs,
customer identity, current status, nullable reply status, safe reason code and
creation time. They contain no message text, notes, provider destinations or
credentials. Client actions derive allowlisted routes and select the exact
customer and incoming turn, including a resolved turn with a response issue.
Fulfillment attention items open the exact case in the existing exception inbox;
their `referenceId` is the case ID, `replyStatus` and `reasonCode` are null.
Legacy dashboard labels must describe their purchase-only scope and service
elapsed-time estimate accurately. Existing workflow signal fields retain their
wire shape while acceptance/failure counts use saved delivery receipts rather
than duplicate events or missing wrapper-settlement events.

### Zapier customer preferences (additive local ADR, 2026-10-28)

Zapier is the first merchant integration layer. This slice updates four explicit
preference fields for an existing customer, then the normal context/ranking reads
reflect the saved result. It neither creates customers nor imports commerce facts.

| Endpoint | Contract |
|---|---|
| `GET /api/integrations/zapier/customers/:id/revision` | Dedicated Bearer token → `Result<ZapierCustomerRevision>`; exact existing customer and revision only |
| `POST /api/integrations/zapier/customer-updates` | Same token; `{ eventId, customerId, occurredAt, expectedRevision, patch }` → `Result<ZapierCustomerUpdateReceipt>` |
| `GET /api/v1/integrations/zapier?customerId=:id` | Staff `Result<ZapierCustomerSource>` with enabled/configured booleans, relative endpoint paths, revision and recent safe receipts; never the token |

`patch` is nonempty and strict: only `preferredStyles`, `preferredColors`, `size`,
and `budgetCents`, with the existing context limits/normalization. Consent,
messaging preference, name, notes, history and organization are not writable.
Identity is fixed server-side to Northline's `zapier_customer_updates` connection;
the native customer ID must match an existing customer in that workspace.
Require a dedicated random server token of at least 32 characters with a
constant-time comparison, the local feature flag, local mode and loopback guards.
Reject browser-originated integration calls; this is a server-to-server surface.

An immutable private ledger keys events by connection and event ID. Compute the
canonical fingerprint from all validated request fields in SQL. Exact replay
returns its saved receipt; a changed replay conflicts. Lock customer then profile.
Persist `ignored_stale` for source times at or before the applied watermark;
persist `conflict` for a revision mismatch, an event older than a newer manual
profile edit, or a future source timestamp. No conflict changes the watermark or
profile. Use timezone-bearing source `updated_at`, normalized to UTC millisecond
precision; do not substitute Zap execution time. An explicit preceding revision
read is supported; never automatically re-read and force a conflicted event.

Applied events bump the profile and brain revision once, preserve unrelated
fields and channel permission, and save a receipt with the applied field names.
The receipt contains IDs, status/reason, expected/current revision, applied field
names and source/receipt/application timestamps. It contains no raw patch values,
notes or secret. Public audit events contain metadata only. Staff see receipts
beside the existing customer editor; incoming changes do not replace an unsaved
browser form. The current relationship view reads current recommendations.

The local launcher installs the private schema, but enables this adapter only
when its feature flag and dedicated token are configured. Verify it through local
HTTP first. Cloud Zapier delivery requires a separately deployed authenticated
endpoint; this ADR does not authorize exposing the local persona dashboard.

### Telegram feedback and explicit refreshed picks (additive local ADR, 2026-10-29)

Extend the existing local Telegram shopping adapter with four explicit actions:
`feedback_more_like_this`, `feedback_not_for_me`, `feedback_clear`, and
`show_updated_picks`. Choose this remains interest only. Saving or clearing a
vote performs no model or recommendation-message call; the callback receives a
short confirmation. Show updated picks is a separate customer request for a new
current task, real model reasoning and ordinary product cards. Never fabricate a
ready model receipt or relax purchase consent.

Each new action is bound to an accepted child message, exact customer/product,
task/version, current verified private contact, and displayed feedback revision.
The existing opaque signed callback handle remains within 64 bytes. New actions
require `expectedFeedbackRevision` in their canonical A2UI context and persisted
callback binding; old actions keep their existing compatibility. Card metadata
adds optional `feedbackRevision`, `feedbackValue`, and `keyboardRows` for old-card
compatibility; the new server-generated controls always have those values.

Use compact rows: Why this/Choose this; More like this/Not for me;
Clear feedback/Show updated picks; optional More options. At most three products,
seven buttons per product, four rows, two buttons per row, 48 A2UI components and
28 Column children. Validate exact row membership, unique button/source IDs and
all action bindings. The staff preview renders the actual canonical card content
and rows read-only; customer actions happen through their signed Telegram card.

Private callback command receipts deduplicate bot update and callback-query
identity and preserve original results. SQL derives owner, product and vote from
the stored callback. A new vote requires the original current scope, or a narrow
continuation from this exact card's last successful vote whose saved feedback and
brain revisions still match current state. Replay is checked before rejecting
the task made stale by its own vote. Clear can follow that card's own vote;
intervening portal/other-card/context changes conflict. No general stale-task
bypass is permitted. Global permission/contact/expiry checks still apply.

Show updated picks validates an accepted historical source as a new request,
checks current profile consent, matching optional memory-grant identity and
proactive contact permission, then
captures current feedback/brain revisions. A private refresh command stores its
source/contact snapshot, stable task/model/message keys, phase, lease owner/fence
and outcome. Its deadline is the earlier of the source callback expiry and fifteen
minutes after the request. Repeated clicks for the same interaction/revision return that saved
command. It is drained independently of the Telegram cursor through the existing
workflow worker's strict `queue=recommendation_refresh` selector; no model work
is added to the 15-second polling endpoint and no fake order ID is introduced.

The worker creates a canonical fresh task and uses `generateTaskReasoning` plus
the normal Telegram sender. Matching ready reasoning and accepted parent/child
evidence are reused after interruption. A reserved model/send outcome with no
proof becomes needs_attention and cannot be replayed with a new key. Changes to
captured revisions, consent, contact or permission before final authorization
stop the command. Current Telegram enablement, configured token identity and
contact binding are verified before model execution as well as delivery. Expired
requests start no new effect. Already authorized/in-flight effects retain their actual
outcomes. Acceptance requires the complete required-card evidence, not merely an
intro or wrapper event.

Private RPCs are `ambassadors_local_telegram_feedback_apply`,
`ambassadors_local_telegram_feedback_refresh_request`, and narrowly scoped refresh
claim/guard/checkpoint/finish/list functions. SQL/server owners agree exact
arguments before implementation. Public staff-only
`GET /api/v1/customers/:id/telegram-feedback-refreshes` returns
`Result<TelegramFeedbackRefreshList>` (latest 20 metadata-only records), never
recipient details, keys, callback handles, model prompts or provider credentials.
The shared command DTO is in `src/contracts/index.ts`. The worker uses existing
authorization and supervised round-robin execution. No hosted channel rollout,
MCP/A2A expansion or autonomous preference extraction is implied.

### Recommendation explanation identity (internal provider repair, 2026-10-29)

The private model response pairs each rationale with an opaque reference supplied
for that candidate. Require the complete exact reference set with no duplicates,
unknown or missing references, then restore server-owned order, product identity
and prices. The introduction uses the same bound top-candidate rationale as its
card. Reject a rationale that names a different supplied candidate's full catalog
name after Unicode/case/punctuation normalization. This bounds the observed
identity mismatch; it does not establish general factual verification of prose.
Known invalid bindings settle as a failed model result with a finite safe error
category, while uncertain provider outcomes retain existing recovery semantics.
The public persisted reasoning DTO is unchanged. Existing historical receipts
are preserved, never silently regenerated or rewritten.

### Explicit recommendation feedback (additive local ADR, 2026-10-29)

This local first-party slice makes explicit customer votes influence storefront,
staff-profile and customer-agent task recommendations. It does not reinterpret
Telegram selections as votes and does not change saved style/color preferences,
profile revision, notes, memories, consent, message choice or purchase authority.
Fresh local campaign previews also apply these saved votes using the real
authenticated staff principal. External A2A ranking remains separate work.

Actual shipment-delay recovery matching also uses the canonical recommendation
snapshot and its saved feedback. Exact rejected products are excluded from fresh
matches and proposals; liked items contribute the existing deterministic feedback
score and explanation. Same-color, online-stock, budget, original-item and prior
purchase exclusions still apply at the discounted quote. This extends ranking,
not purchase policy: existing approved offers and their separate consent flow are
unchanged. No endpoint or DTO changes are required.

- `GET /api/portal/recommendation-feedback?customerId=...` returns
  `Result<RecommendationFeedbackWorkspace>` for the exact storefront cookie owner.
- `POST /api/portal/recommendation-feedback` accepts
  `{customerId, productId, value: 'more_like_this'|'not_for_me'|'clear',
  expectedFeedbackRevision: nonnegative integer, idempotencyKey}` and returns
  `Result<RecommendationFeedbackWorkspace>`.
- `GET /api/v1/customers/:id/recommendation-feedback` is staff read-only and
  returns the same safe workspace shape.

SQL RPCs are `ambassadors_local_recommendation_feedback_get(p_org,p_actor,p_customer)`
and `ambassadors_local_recommendation_feedback_set(p_org,p_actor,p_product,p_value,p_expected_revision,p_key)`.
The mutation derives the owner from the customer cookie and permits only current
catalog products and a consented customer. One latest vote per customer/product
prevents click accumulation. Clear removes that current vote while preserving
the private command receipt. Replay returns its original saved snapshot without
another effect; stale revision or changed replay conflicts. Repeating the same
current vote with a new key is a no-op, with no revision/brain bump.

Lock order is command replay → customer → feedback revision → customer agent.
An effective change atomically increments the feedback revision and, if an agent
already exists, its brain revision exactly once. It does not eagerly invalidate
or lock every task, bootstrap an agent, run a model or send anything. Existing
brain revision checks reject stale task advancement and reasoning settlement.
Affected reasoning and Telegram SQL paths must explicitly acquire the customer
lock first to keep lock order coherent.

Ranking uses current canonical catalog attributes. Exact `not_for_me` items are
excluded from these first-party candidate sets; their colors/styles are not
treated as disliked. Positive similarity contributes the maximum across liked
anchors, never a sum: 4 for same category, 4 for same color, 4 for any shared tag;
an exact liked item receives 12. `factors.feedback`/`scoreComponents.feedback` is
always 0..12, defaulting to zero. Deterministic ties and all existing per-path
budget, stock and purchased-item eligibility rules remain intact. Explanations
name the actual matching attributes and saved anchor. Clearing all votes restores
the baseline. `CustomerContextView.feedbackRevision` identifies the ranking's
feedback snapshot so clients cannot label older recommendations as current.

Every recommendation intro, photo or card provider call must perform a mandatory
fresh task-version/brain-revision authorization immediately before dispatch,
including manual and durable paths after reservation. Feedback committed before
that authorization denies stale dispatch with zero provider calls. An already
authorized/in-flight call cannot be retracted; preserve its actual outcome and
never retry an ambiguous send. This is a final-authorization boundary, not an
absolute wall-clock guarantee across the database/provider network gap.

Customer controls use explicit votes and a visible Clear list (including hidden
items). Unknown writes retain the original vote, revision and key; conflicts
refresh and require another explicit choice. Reordering/hiding waits for saved
feedback and a matching ranked-context read. Staff see saved votes and the
numeric feedback factor but cannot submit feedback for a customer.

### Customer reapproval for pending fulfillment (additive local ADR, 2026-10-29)

An expired approval does not authorize an Operator to complete a pending store
fulfillment. The owning customer can explicitly approve the existing item,
quantity, and unchanged total again. This local-only addition leaves canonical
order resolution and its price, budget, consent, stock, receipt and learning
checks unchanged; it never creates a second order or fulfills by itself.

- `GET /api/portal/fulfillment-approvals?customerId=...` returns
  `Result<FulfillmentApprovalList>` for the storefront cookie owner only.
- `POST /api/portal/fulfillment-approvals/:caseId` accepts
  `{customerId, expectedConsentReference: UUID, approved: true, idempotencyKey}`
  and returns `Result<FulfillmentApprovalReceipt>`.
- `GET /api/v1/cases/:caseId/purchase-approval` is staff-readable and returns
  `Result<FulfillmentApproval>`. It grants no approval mutation authority.

The shared view and token-free receipt are defined in `src/contracts/index.ts`.
`canApprove` describes customer eligibility, never staff authority. The current
consent row ID is a non-bearer CAS reference; no raw token or token hash is
returned. Only an expired, correctly scoped consent already reserved to the
original run is replaceable. Missing or inconsistent bindings stay blocked.
Catalog price must still equal the order's unit price; this slice does not
reprice orders. Product, quantity and amount are server-derived throughout.

SQL RPCs are `ambassadors_local_fulfillment_approvals(p_org,p_actor)`,
`ambassadors_local_fulfillment_approval_get(p_org,p_actor,p_case)`, and
`ambassadors_local_fulfillment_reapprove(p_org,p_actor,p_case,p_expected_consent,p_key)`.
The mutation derives the owner from the customer principal, locks case → order
→ old consent → customer → product → store inventory consistently with canonical
resolution, then revalidates scope, price, budget, the $100 store policy and
stock. It inserts a new 15-minute consent with a random hash and
`used_run_id=original run`, updates only the order's consent pointer, and records
a non-secret issuance receipt plus metadata-only event. The old grant stays
immutable. Approval itself changes no stock, case/run state, action receipts,
learning traces, workflow jobs, or messages.

Exact replay returns the original saved issuance receipt even after expiry or
resolution, without extending authority. Changed payload or a competing stale
CAS conflicts. Clients hold the original request on uncertain failure, refresh
after success/conflict/replay, and require a new explicit customer confirmation
before any later renewal. The Operator sees current approval state and a link
to the exact customer/case; only the customer storefront can reapprove.

### Commerce read endpoints (continued)

| Endpoint | Returns | Owner |
|---|---|---|
| `GET /api/v1/customers` | `Result<Customer[]>` | A |
| `GET /api/v1/customers/:id` | `Result<Customer>` | A |
| `GET /api/v1/catalog` | `Result<Product[]>` | A |
| `GET /api/v1/dashboard` | `Result<DashboardMetrics>` | A |
| `GET /api/v1/cases` | `Result<HumanCase[]>` | A |
| `GET /api/v1/runs/:id` | `Result<AgentRun>` | A |
| `GET /api/v1/playbooks` | `Result<Playbook[]>` | A |
| `GET /api/v1/campaigns/:id/recommendations?customerId=:customerId` | `Result<RecommendationSet>` | A |

### Persisted campaign recommendation reads

`GET /api/v1/campaigns/:id/recommendations?customerId=:customerId` is an additive, read-only route returning the existing `Result<RecommendationSet>`.

Require an authenticated Northline session. Customers may read only their own `customerId`, and only after the campaign status is `sent`. Operators and managers may read saved recommendations for customers in their Northline tenant, including previews for draft campaigns. Derive role and tenant from the authenticated principal; never accept either from request parameters.

Return only the persisted recommendation snapshot for the campaign/customer pair, preserving its stored ranking order and `generatedAt`. A read must not create a preview or re-rank against current catalog or customer data. Return `NOT_CONFIGURED` when the demo database is unavailable; do not fall back to seeded fixtures. Return `UNAUTHORIZED` for requests outside the customer/staff scopes above, including cross-tenant reads, customer requests for another customer's ID, and requests for a campaign that exists but is not yet sent. Return `NOT_FOUND` (HTTP 404) when an otherwise in-scope lookup has no saved campaign/customer snapshot.

`Recommendation.reason` remains part of the existing DTO. Persist the generated reason with internal ranking provenance for new previews; do not change the public DTO. For older snapshots, derive an explanation only from stored ranking factors. If the stored row lacks enough data, use a reason that explicitly says the original explanation was not captured. Never reconstruct a historical reason from current catalog or customer data.

#### C28 ADR: saved feedback in fresh local campaign previews

New local previews read the target customer's validated feedback through the
existing staff-authorized first-party helper. Exact `not_for_me` products are
excluded; positive feedback uses the existing bounded deterministic scoring.
Campaign candidate eligibility otherwise stays unchanged. Feedback read or
configuration failures prevent saving a preview; they never fall back to ignoring
votes. Supabase authentication mode retains its existing ranking behavior until
feedback storage supports that runtime.

An empty ranking is a valid saved result, including when every candidate has been
rejected. It returns the same `RecommendationSet` shape with `recommendations: []`
and does not mean the campaign has launched. The workspace displays a no-matches
state. Malformed saved rows remain errors.

Feedback changes affect the next explicit preview. Previously saved draft and
sent snapshots, historical reads, launch behavior and purchase authorization are
unchanged. This adds no wire fields, feedback-write authority, model call or send.

### Mutations (all return persisted IDs and receipts)

| Endpoint | Body | Returns |
|---|---|---|
| `POST /api/v1/campaigns/preview` | `{ campaignId, customerId }` | `Result<RecommendationSet>` |
| `POST /api/v1/campaigns/launch` | `{ campaignId, idempotencyKey }` | `Result<CampaignLaunchReceipt>` |
| `POST /api/v1/consents` | `{ customerId, productId, maxPriceCents, idempotencyKey }` | `Result<DemoPurchaseConsent>` |
| `POST /api/v1/orders` | `{ customerId, productId, qty, authorizationToken, idempotencyKey }` | `Result<OrderAttempt>` |
| `POST /api/v1/cases/:id/resolve` | `{ operatorId, resolution, storeId, evidence, idempotencyKey }` | `Result<HumanCase>` |
| `POST /api/v1/playbooks/:id/approve` | `{ approverId, decision, notes, idempotencyKey }` | `Result<Playbook>` |
| `POST /api/v1/simulations/retry` | `{ customerId, productId, qty, authorizationToken, idempotencyKey }` | `Result<OrderAttempt>` |

All prices are read server-side from the catalog. Never accept client-supplied prices, arbitrary user role strings, unverified business permissions, or caller-supplied agent principal. `authorizationToken` is scoped, expiring consent for simulated purchases. Mint it only after an explicit confirmation by a local mock customer in local mode or an authenticated `customer` principal in hosted mode. Derive the customer from the session and require the existing body `customerId` to match it; scope consent to that customer, product, maximum approved amount, and expiry. Never let staff or an external agent mint consent. Use the authenticated server principal to derive operator and approver identity; demo strings must be allowlisted and server-validated.

### Status / error codes
`NOT_CONFIGURED`, `NOT_FOUND`, `INVALID_INPUT`, `UNAUTHORIZED`, `CONSENT_REQUIRED`, `INSUFFICIENT_STOCK`, `STORE_FULFILLMENT_RULE_MISSING`, `APPROVAL_REQUIRED`, `CONFLICT`, `IDEMPOTENCY_REPLAY`, `INTERNAL_ERROR`.

### A2A protocol (separate from first-party JSON API)

- `GET /.well-known/agent-card.json` returns official A2A Agent Card schema.
- A2A server uses the official `@a2a-js/sdk` and a supported transport, e.g. `/api/a2a` (do not represent this as a custom first-party `Result<T>` endpoint).
- Sample skill: `recommend_and_prepare_cart` with customer-delegated preferences and budget; returns options and proposed mock purchase requiring approval.
- Agent identity is derived from authenticated transport; unauthorized requests cannot access customer history or place orders.
- In hosted mode, every A2A/MCP request must present an active persisted customer delegation; local mode retains the environment-configured demo agent token. Delegation purchase scope never replaces separate, fresh customer consent.

### A2A checkpoint-control extension (approved local-only ADR)

This approved, local-only extension adds explicit checkpoint continuation to
`recommend_and_prepare_cart`. Implement the wire behavior after this ADR merges.
The first-call behavior and request body of the existing synchronous skill,
commerce DTOs, and delegation scopes remain unchanged. It adds no hosted
database work, credentials, or authorization scope.

Use `urn:northline:a2a:checkpoint-control:v1`. Declare it in
`AgentCard.capabilities.extensions` with `required: false`, so clients that do
not opt in can continue using the synchronous skill:

```json
{
  "uri": "urn:northline:a2a:checkpoint-control:v1",
  "description": "Optional checkpointed execution of recommend_and_prepare_cart; clients explicitly resume each persisted checkpoint.",
  "required": false
}
```

#### Negotiation and metadata

For checkpointed `SendMessage`, the client sends the URI in the HTTP
`A2A-Extensions` header; the pinned SDK client helper is
`withA2AExtensions('urn:northline:a2a:checkpoint-control:v1')`. The server gates
on `ServerCallContext.requestedExtensions`. The Next.js route parses the header
with the SDK's `Extensions.parseServiceParameter()` and passes it into the
context. The message must also list the URI in `Message.extensions` and put its
control object under `Message.metadata[URI]`. Metadata alone never activates
the extension. After accepting checkpoint control, call
`ServerCallContext.addActivatedExtension()` and return
`context.activatedExtensions` in the HTTP `A2A-Extensions` response header.

If neither the URI in `Message.extensions` nor URI-keyed control metadata is
present, use the existing synchronous path, even if the client advertised
support in the header. If either per-message marker is present, require the
Agent Card declaration, the request header, the matching message extension, and
valid URI-keyed metadata. Reject partial or invalid opt-in; never silently fall
back to synchronous execution.

Use only namespaced metadata; do not add fields to core A2A objects:

```ts
type CheckpointControl = {
  executionMode: 'checkpointed';
  expectedVersion?: number; // positive safe integer; omitted only on initial SendMessage
};

type CheckpointTaskMetadata = {
  checkpoint?: 'profile_validation' | 'proposals';
  checkpointVersion: number; // non-negative safe integer; 0 means no checkpoint committed
};

Message.extensions = ['urn:northline:a2a:checkpoint-control:v1'];
Message.metadata['urn:northline:a2a:checkpoint-control:v1'] = CheckpointControl;
Task.metadata['urn:northline:a2a:checkpoint-control:v1'] = CheckpointTaskMetadata;
```

The URI is also advertised in the Agent Card. `GetTask` remains the standard
read of the current durable A2A task; checkpointed tasks carry the metadata
above. The first-party handler must not expose profile values or private-memory
contents in that metadata.

#### Checkpoint lifecycle

1. The initial checkpointed `SendMessage` has no caller-supplied `taskId` or
   `contextId`, uses the existing validated skill intent, and omits
   `expectedVersion`. The server creates both IDs and acquires a short
   server-side execution lease. Before the first checkpoint commits, the task
   is `TASK_STATE_WORKING` with `checkpointVersion: 0`. On commit, the server
   validates against the authenticated delegation's consented profile (and
   requires any body `customerId` to match the principal), persists
   `profile_validation` at version 1, and returns `TASK_STATE_INPUT_REQUIRED`.
2. A continuation uses the returned `taskId` and `contextId`, the same
   normalized skill intent, a new `messageId`, the URI in `Message.extensions`,
   and `expectedVersion` equal to the current `checkpointVersion`. A successful
   compare-and-swap advances one checkpoint: `proposals` at version 2 and
   `TASK_STATE_COMPLETED`.

`TASK_STATE_INPUT_REQUIRED` pauses execution until the client explicitly sends
the continuation. Each valid new checkpointed `SendMessage` advances at most
one checkpoint. The continuation produces proposals only; it does not create
an order, mint purchase consent, or replace separate customer approval.
Committed checkpoint work never resumes automatically.

`CancelTask` uses the standard A2A request and does not require an extension
field or `expectedVersion`. For a checkpointed task, lock the task row,
increment its internal lease-fencing generation, and persist
`TASK_STATE_CANCELED`. This prevents an in-flight worker holding an older fence
from committing. Cancellation does not advance `checkpointVersion`. A repeated
cancel returns the current canceled task without another fencing-generation or
checkpoint-version change.
Completed, failed, or rejected task cancellation returns `TaskNotCancelableError`
(`-32002`); canceled tasks cannot restart. After replay lookup, a new
`messageId` sent to a terminal task returns `UnsupportedOperationError`
(`-32004`); a new attempt needs a new task ID.

Checkpointed mode supports non-streaming `SendMessage` only. A valid,
negotiated checkpoint request sent through SDK `sendMessageStream` / JSON-RPC
`SendStreamingMessage` returns `UnsupportedOperationError` (`-32004`) before
creating a replay record or acquiring a lease. Existing synchronous SSE
streaming remains supported and keeps its current first-call event sequence.
Apply the same `messageId` deduplication to synchronous SSE sends; a replay hit
emits one current `Task` snapshot event and closes the stream. Keep the Agent
Card's existing `streaming: true`. Push notifications remain out of scope.

#### Replay, leases, and errors

Apply `SendMessage` deduplication in both the default synchronous and
checkpointed modes. The first synchronous call returns exactly as before. Scope
replay records to organization, authenticated customer, and the digest of
`messageId`. Fingerprint canonical safe JSON of this validated caller request:

```ts
type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

type SendMessageFingerprint = {
  mode: 'synchronous' | 'checkpointed';
  skill: 'recommend_and_prepare_cart';
  input: JsonValue; // validated, normalized skill input; finite numbers only
  taskId: string | null; // caller-supplied value, null when omitted
  contextId: string | null; // caller-supplied value, null when omitted
  expectedVersion: number | null; // null for synchronous and initial requests
};
```

Use deterministic JSON encoding with sorted object keys after skill validation;
reject non-JSON values. Discard the canonical JSON after computing a digest;
persist only that digest and a digest of `messageId`, not the raw fingerprint
input. Exclude `messageId` from
the fingerprint because it is the replay key. Do not fingerprint server-
generated task or context IDs. A same-ID, same-fingerprint retry after commit
returns the current durable task without advancing or returning an old proposal
snapshot. While its lease is active, a same-ID retry returns the current task
snapshot. If an operation is still uncommitted and its lease expires, only an
explicit retry with that same ID and fingerprint may resume it; there is no
scheduler. Lease duration is server-private and bounded. Re-acquiring a lease
increments the internal fencing generation so an expired worker cannot commit.

Check authorization and task ownership before replay lookup. Compare the
fingerprint and lease under a lock on the replay key; when a task exists, lock
its row in the same transaction before comparing checkpoint version or
committing a transition. A committed same-ID, same-fingerprint replay returns
the current Task before terminal-state checks. Reusing an ID with changed mode,
input, caller-supplied task or context ID, or `expectedVersion`, or sending a
valid but stale `expectedVersion`, returns the conflict below without changing
task state.

Malformed metadata, missing or partial negotiation, or an invalid version uses
the SDK's `RequestMalformedError`, which maps to JSON-RPC `-32602` (the SDK does
not export an `InvalidParamsError` class). Its `error.data` is the standard
SDK-generated `google.rpc.ErrorInfo` with `reason: 'INVALID_PARAMS'`; include
this string-valued metadata:

```ts
type CheckpointErrorMetadata = {
  extensionUri: 'urn:northline:a2a:checkpoint-control:v1';
  extensionReason:
    | 'EXTENSION_NOT_NEGOTIATED'
    | 'INVALID_CHECKPOINT_CONTROL'
    | 'CHECKPOINT_CONFLICT';
  expectedVersion?: string;
  currentVersion?: string;
};
```

Reserve JSON-RPC `-32010` for this local SendMessage replay/checkpoint contract's
`CHECKPOINT_CONFLICT`, including synchronous-mode message-ID conflicts. It
covers stale versions, an active lease claimed by a different message ID, and
same-ID/different-fingerprint requests. With the pinned SDK, emit it using
`JsonRpcRequestMalformedError` with `envelopeCode: -32010` and
`metadata: { extensionUri: URI, extensionReason: 'CHECKPOINT_CONFLICT' }`.
The SDK serializes the custom envelope code and an `ErrorInfo` whose base reason
is `INVALID_PARAMS`; clients identify the extension conflict through
`error.data[].metadata.extensionReason`. For a stale version, include
`expectedVersion` and `currentVersion` as strings. Do not expose task details in
the error. Its wire shape is:

```json
{
  "code": -32010,
  "message": "Checkpoint conflict",
  "data": [{
    "@type": "type.googleapis.com/google.rpc.ErrorInfo",
    "reason": "INVALID_PARAMS",
    "domain": "a2a-protocol.org",
    "metadata": {
      "extensionUri": "urn:northline:a2a:checkpoint-control:v1",
      "extensionReason": "CHECKPOINT_CONFLICT",
      "expectedVersion": "1",
      "currentVersion": "2"
    }
  }]
}
```

Unknown and foreign task IDs both use `TaskNotFoundError` (`-32001`). Malformed
versions use `-32602`; only valid but stale versions use
`CHECKPOINT_CONFLICT`.

Implement this as a decorator of the SDK's `A2ARequestHandler`. It wraps all
`SendMessage` and default synchronous `sendMessageStream` calls for replay/lease
handling, validates checkpoint opt-in before default-handler task history
mutation, and applies fenced row locking when canceling a checkpointed task.
Delegate unrelated methods to the existing handler. Keep JSON-RPC parsing and
serialization in the official SDK transport. Derive customer identity from the
verified existing local delegation, use only its allowlisted profile, and do
not read customer-agent private memory. This recommendation flow creates no
order and mints no purchase consent.

For restart recovery, persist only the minimal validated profile-dependent
execution input in the owner-scoped job record:

```ts
type PersistedRecommendationInput = {
  budgetCents: number;
  preferredStyles: string[];
};
```

Each value must already pass the existing delegation checks (`budgetCents` is
within the delegated budget and every style is in the delegated profile).
Derive organization and customer from the authenticated delegation and keep
them in the existing owner scope, not in this payload. The intent and
`customerApprovalRequired: true` are constants, not persisted input. Persisted
A2A `Task.history` must redact the original JSON parts and metadata; do not put
the canonical fingerprint or raw skill input in the message journal. On base
profile-consent withdrawal, invalidate active leases, cancel every nonterminal
task, and scrub execution input, history content, and proposal artifacts for
all task states, including terminal snapshots. Retain only non-content task
IDs, status, checkpoint version, owner scope, timestamps, and replay digests.

### MCP tool interface

Use official MCP SDK when exposing actual MCP tools. Keep business logic in `src/server/tools/` and reuse it in both first-party API and MCP adapter. First tools: `catalog_search`, `inventory_check`, `create_simulated_order`. Do not advertise custom REST as MCP.

### Agreement between A and B
A posts sample JSON per endpoint by Day 1 AM. B maintains centralized `src/lib/api-client.ts`; never hardcode response field names in components. If endpoints aren't implemented yet, B uses frozen fixtures *marked demo only*, then switches to API on availability.

### Merchant purchase events through Zapier (additive local ADR, 2026-10-29)

`POST /api/integrations/zapier/order-events` accepts an existing mapped customer
and catalog product with `{eventId, kind:"order.completed", externalOrderId,
customerId, productId, quantity, paidTotalCents, currency:"USD", occurredAt}`.
Use the existing server-only local integration Bearer credential and loopback/no
Origin protections, but a separate `AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED` gate.
The stable `eventId` is the ingest idempotency key within the server-owned northline
connection. No caller may select organization, identity, contact, discount, policy
or provider destination. Bound IDs to 160 characters, quantity to 1..100, reported
total to 0..100,000,000 cents, and future event tolerance to five minutes.

Return `Result<ZapierOrderEventReceipt>`. Exact event replay returns its saved
receipt; changed replay conflicts. A second event for the identical external order
returns one existing fact and its notification decisions. Changed customer, product,
quantity, reported amount, currency or purchase time conflicts; event time more than
five minutes ahead records a conflict receipt without a fact. Merchant-reported
amount is history, never a catalog quote, budget allocation or purchase consent.

One private atomic transaction stores the immutable event receipt and purchase
fact, invalidates an existing customer agent through exactly one brain revision
increment, and saves separate confirmation/follow-up decisions. If no agent exists,
leave it absent; a later canonical bootstrap reads the recorded purchase history. It never
inserts canonical orders, runs, commerce receipts or consents, and never decrements
inventory. Event, external-order and customer lock ordering must serialize replays
and races. All new private tables are service-only and participate in demo reset
through explicit foreign keys/cleanup.

History joins merchant facts with canonical history by purchase time, marks imported
rows `source:"merchant_reported"`, and uses the private fact UUID as history orderId
with the external merchant ID separately displayed. Canonical rows may omit source
for old callers; readers treat that as ambassadors_checkout. Fresh task purchase
signals must include imported facts even when the optional local context-layer flag
is disabled. Shipment recovery must select only canonical history. Existing simulated
sales/outcome metrics must not count imported facts as completed checkout receipts.

Private notification decisions capture the source fact, bot identity and exact
verified contact revision. Events older than fifteen minutes update history but
produce immutable skipped notifications. New notifications expire at purchase time
plus fifteen minutes; repeated events cannot renew that deadline. Current profile
consent, message preference, transport configuration and contact binding are checked
at enqueue and before every provider effect. Transactional-only permits confirmation,
never model-backed promotional follow-up. Use PROMOTIONS_DISABLED for this
preference and MESSAGING_DISABLED for opt-out; actual binding failures retain
CONTACT_CHANGED. Revoked/unbound/opted-out contacts get no message. Ingest supplies
current server-derived transport readiness and bot digest only through private RPC
arguments, excluded from replay fingerprints. Disabled transport captures immutable
skipped decisions instead of deferring sends until re-enable. Disabling the ingest
gate does not erase recorded purchase signals.

A strict `queue=merchant_order` selector in the existing supervised worker drains
one private notification at a time. Use stable task/model/send keys, leases and
fences; reserved uncertain provider outcomes require attention, never blind retry.
A follow-up reuses canonical task/reasoning/card services and requires the saved
model receipt plus introduction and all exact initial product-card acceptances.
A confirmation has its own immutable provider reservation/receipt, transactionally
recorded before a final state transition. Historical complete acceptance can
reconcile after expiry/contact withdrawal without starting another effect.
Accepted confirmation replies use additive source kind merchant_order_confirmation,
exact saved message/contact binding and the existing human review/response loop.

Staff-only `GET /api/v1/customers/:id/merchant-orders` returns
`Result<ZapierOrderSource>` (at most twenty purchases/events and forty notification
decisions). Show recorded source facts, merchant-reported amounts and the two
independent outcomes; no fake orders or arbitrary sales counters. Manager setup
uses placeholders and current customer mapping, with no credential disclosure.
This is a local adapter; no cloud Zapier connectivity or hosted exposure is claimed.

### Manager investigations for automation attention (additive local ADR, 2026-10-29)

Extend the existing human-investigation pattern to three closed source kinds:
purchase_workflow (canonical durable jobs), telegram_refresh, and
merchant_notification. Keep operator-response investigation in its existing inbox.
No provider call, retry, resend, cancellation, policy change or execution-state
transition is authorized by this investigation.

Staff-only GET /api/v1/automation-reviews accepts optional customerId and
filter=unreviewed|reviewed|all, default unreviewed. Return
Result<AutomationReviewList>: scoped counts before the fifty-item bound, matching
total, and oldest matching records first. Missing customerId means all customers
in the server-owned organization; a supplied customer must exist. GET
/api/v1/automation-reviews/:sourceKind/:sourceId returns Result<AutomationReviewItem>.
Expose metadata, saved review and exact proven outcome only, never contact IDs,
recipient details, lease secrets, prompts or provider credentials.

Manager-only POST /api/v1/automation-reviews/:sourceKind/:sourceId/acknowledge
accepts {expectedSourceVersion,expectedReviewVersion:0,notes,idempotencyKey}. Require
trimmed notes of ten to two thousand characters, exact current source version,
current needs_attention state, no previous review for the current phase and no
known terminal provider outcome. Reads and review remain available when transport is disabled. The actor,
organization, customer and source identity are derived from the authorized source.
Return only Result<AutomationReviewReceipt>, immutable and replayable. Clients GET
current source/evidence after recording or recovering this command; a saved replay
receipt must not mask a later known outcome.

One service-only review table uses exactly one of three nullable source foreign
keys, matching the kind, uniqueness per source and review phase, and cascade reset
ownership. Command
receipts reference the review. Notes/commands are immutable; public audit contains
source IDs and review identity without notes. Acknowledgment changes no source
state, lease, checkpoint, retry eligibility or provider receipt. Serialize reviews
per source and respect existing settlement lock ordering; current proof is checked
before acknowledgment. A subsequent late proof may control the read projection
while preserving the prior investigation record.

Use each source's exact historical proof. Strengthen the existing canonical
follow-up helper/checkpoint first: saved ready model receipt with exact organization,
customer, task/version and stable job reasoning key; required cards equal the first
at most three candidateRationales IDs; all those accepted children belong to its
exact introduction/contact/task scope. Do not require today's policy, contact or
brain for already-authorized historical effects. Partial/missing card proof stays
unconfirmed. Recognize only exact definitive failure; failed wrappers do not prove
that all child effects are known.

Preserve recorded state separately from effectiveOutcome. In particular, old
accepted records without captured binding proof are shown as recorded accepted but
verification unavailable, never backfilled or promoted to a proven acceptance.
Acknowledgment eligibility remains limited to current needs_attention. Default
attention excludes acknowledged uncertainty for the current phase. Reviewed retains
all acknowledged sources, including later known outcomes; reviewedAttention counts
only current acknowledged uncertainty. All activity keeps actual recorded/known
outcomes visible.

The Workflows page adds this review panel without replacing existing rules or job
controls. Default scope follows the selected customer, with an explicit all-customer
view. Operator reads; Manager acknowledges. Lost/unknown writes retain original
notes, versions and key across within-page source/filter/customer/role switching,
without displaying another source's draft. GET polls never overwrite notes, and
explicit post-write/conflict reads must not be dropped behind an in-flight poll.
No confidential investigation notes enter model reasoning or public events.

A workflow can recover an uncertain model result and then encounter a distinct
delivery problem. Investigation is scoped to a server-derived closed reviewPhase:
delivery when deliveryStarted, otherwise reasoning when modelStarted, otherwise
preparing. Existing phase acknowledgments must not hide a later phase needing
review. No caller chooses the phase; expected source version and phase are read
atomically. Current review.version is zero or one per phase. Item and receipt expose
reviewPhase; item.reviewHistory contains all immutable phase receipts including
current, at most three. Reviewed filters sources with any history, while needsReview
and reviewedAttention use only the current phase. Preserve and recover old-phase
unknown commands with their original body/key; an old receipt cannot acknowledge
new-phase work or substitute for its current GET.

The shared metadata projection uses attempt:null for Telegram refreshes, which do
not persist an attempt counter. Do not invent zero or derive a counter from lease
fences. Other source families retain their recorded attempt count.

### Merchant catalog updates through Zapier (additive local ADR, 2026-10-29)

`POST /api/integrations/zapier/catalog-updates` accepts strict JSON
`{eventId,productId,occurredAt,expectedRevision,patch}`. The patch is nonempty
and contains only `priceCents` (integer 1..1,000,000), `isSale` (boolean), or
`tags` (at most 12 strings, each trimmed/lowercased, 1..40 characters, deduplicated
and sorted). Product IDs map to existing canonical products. Names, colors,
categories, artwork, stock, customers, consent and caller-owned authority fields
are rejected. Reuse the local loopback/server-only bearer boundary with a separate
default-off `AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED` capability.

`GET /api/integrations/zapier/catalog/:productId/revision` returns
`ZapierCatalogRevision` under that same integration boundary. Revision is the
product's integration source revision, not a stock revision. `eventId` is the
mutation idempotency key. Exact normalized replay returns its immutable receipt;
changed payload with the same event ID conflicts. The receipt follows
`ZapierCatalogUpdateReceipt`; `appliedFields` contains only fields whose canonical
values actually changed. A newer accepted no-op advances revision and watermark,
has empty appliedFields, and leaves agent brains unchanged.

Source timestamps must carry a timezone and normalize to UTC milliseconds. An
event at or before the last accepted source time is ignored_stale with
SOURCE_EVENT_NOT_NEWER. Expected revision mismatch, future event time or drift
from the saved canonical product fingerprint produces a durable conflict with
REVISION_MISMATCH, EVENT_TIME_IN_FUTURE or CATALOG_DRIFT. Never automatically rebase
a conflicting event. Check exact replay before current state/policy projection.
Fingerprint the canonical product metadata, excluding inventory; initialize
existing baselines once without overwriting them on reinstall. A product-insert
trigger may initialize the baseline for newly seeded products without touching
agent brains. Reads do not initialize or mutate state.

`GET /api/v1/catalog-source` is local staff-only and returns `ZapierCatalogSource`:
current products sorted by name/ID, at most 200, total before that bound, each
with source revision and last accepted source time, plus the newest twenty
global integration receipts. Configuration readiness is boolean; never return
the credential. The endpoint and revisionEndpointTemplate are safe setup metadata.
History stays readable when ingest is disabled. The global Catalog page shows
current values and bounded source history; Managers also see a placeholder setup
template for the selected exact product ID. Operators have read-only access.

An effective catalog change updates the product and increments every existing
customer agent's brain revision once in the same transaction, invalidating old
recommendation authority through existing guards. Preserve tasks, model/delivery
receipts, saved profiles, votes, purchases, inventory, messaging and consent. Do
not eagerly rewrite task snapshots or initiate provider calls. Already authorized
provider effects retain their true outcomes; later dispatch uses current guards.

For this bounded local workspace, take the customers table EXCLUSIVE lock first to
exclude concurrent customer insertion and profile-edit table-lock upgrades, then
all tenant customers FOR UPDATE in ID order before product/private source/agent locks. Existing canonical writers
take customer locks before agents/products. Do not acquire a customer lock after
holding product or agent locks. This broad invalidation transaction is explicitly
local; a hosted catalog needs a separately designed scalable revision fence.
Canonical checkout and pending fulfillment keep their existing current-price,
consent and stock checks. Absolute stock imports require independent source and
local-consumption reconciliation and are outside this contract.

### Durable manual customer experiences (integrator-approved additive ADR, 2026-10-29)

Agent Lab and Workflows submit the same persisted customer command. The integrator
approves `CustomerExperienceReason`, `CustomerExperience`, and
`CustomerExperienceList` in `src/contracts/index.ts`; existing historical
`manual_runs` remain intact. No caller-supplied entry point, actor, agent, price,
contact, task or provider key is accepted.

| Endpoint | Input / result |
|---|---|
| `POST /api/v1/customer-experiences` | Strict `{customerId,idempotencyKey,expectedActorId}` → `Result<CustomerExperience>` |
| `GET /api/v1/customer-experiences` | Optional `customerId`; newest 50, `total` before bound → `Result<CustomerExperienceList>` |
| `GET /api/v1/customer-experiences/:id` | `Result<CustomerExperience>` |

All routes require authenticated local staff and a server-derived organization
and actor. Mutations require exact same origin. Reads remain available when
transport is disabled. The deprecated
`POST /api/v1/workflows/promotion_recommendations/run` returns `NOT_CONFIGURED`
with migration guidance and performs no task/model/message work. Its old
terminal-only response contract is retired for execution.

Enqueue checks exact actor/key replay before current policy and persists disabled
or ineligible decisions. Under the customer lock, check profile consent and
proactive messaging before canonically resolving a missing agent; never grant
consent. Capture brain, feedback and optional memory-grant identity, exact verified
contact/revision/purpose/bot identity, stable command-derived task/model/delivery
keys, and a fifteen-minute deadline. A different key cannot create another command
while this customer has queued/running/unresolved needs_attention work; return
CONFLICT with reason CUSTOMER_EXPERIENCE_ACTIVE and commandId. The same key always
resolves the same persisted command, including terminal decisions.

The existing supervised worker adds the strict queue selector `manual_experience`.
Private RPC prefix `ambassadors_local_customer_experience_` has:
`enqueue(p_org,p_actor,p_customer,p_key,p_transport_enabled,p_bot_digest)`,
`list(p_org,p_actor,p_customer default null)`, `get(p_org,p_actor,p_id)`,
`claim(p_owner,p_lease_seconds)`, `guard(p_id,p_owner,p_fence)`,
`checkpoint(p_id,p_owner,p_fence,p_checkpoint)`, and
`finish(p_id,p_owner,p_fence,p_state,p_reason)`. Claim mirrors C11: command,
owner/fence/leaseExpiresAt, contactId/contactRevision/contactPurpose/botDigest,
taskKey/reasoningKey/deliveryKey, and strict checkpoint fields taskId/taskVersion,
reasoningReceiptId/deliveryReceiptId/requiredProductIds/modelStarted/deliveryStarted.
Persist an actual attempt counter; lease fences are not attempts.

Resume safe canonical task preparation using stable keys. After modelStarted,
reuse only a genuine exact ready receipt bound to the saved task/version and
reasoning key; an unknown provider outcome never authorizes another model call.
A late ready result can return to work only before deliveryStarted, within the
original deadline and unchanged captured/current policy and transport context,
using the same command and effect keys. Before each new effect recheck current
consent, messaging, brain/feedback/memory, contact, bot and transport. After
deliveryStarted, reconcile the introduction and every required initial card
against saved reasoning/task/contact/keys. Partial or unknown sends stay
needs_attention without resend. Complete historical proof takes precedence over
later expiry, contact changes or revocation. Accepted means provider acceptance,
not customer delivery or engagement; record the actual acceptance time.

Public DTOs expose only sanitized metadata with a closed nullable reason-code
union, recorded state separately from exact effectiveOutcome, and no contact,
lease, provider credentials or raw chat content. Manager investigations extend C13
with sourceKind manual_experience and workflowId customer_experience, preserving
phase-scoped immutable notes and late-proof projection. Investigation grants no
retry or resend authority. Proven promotion outcomes count once at actual
acceptance timestamps. Install the new schema before investigations and outcomes.
Both UI entry points restore persisted status after reload, retain a submission
key after transport uncertainty, and provide no new-attempt bypass while work is
active or unresolved. Existing task inspectors remain read-only for these managed
commands. No commerce, profile, inventory, messaging preference or consent change
is implied by this command.

### Merchant stock adjustments (integrator-approved additive ADR, 2026-10-29)

The integrator approves `StockLocation`, `ZapierStockRevision`,
`ZapierStockAdjustmentReceipt`, and `ZapierStockSource` in `src/contracts/index.ts`.
This local-only integration applies explicit signed stock movements to existing
product/location mappings. It does not accept absolute inventory snapshots.

- `POST /api/integrations/zapier/stock-adjustments`: strict `{eventId,productId,
  locationId,occurredAt,expectedRevision,adjustment}`. Event IDs are trimmed 8–160
  characters; locations are `ONLINE` or `SF-STORE`; adjustment is a nonzero integer
  from -1,000,000 to 1,000,000; expectedRevision is a nonnegative int32; occurredAt
  is an ISO timestamp with offset. Returns `Result<ZapierStockAdjustmentReceipt>`.
- `GET /api/integrations/zapier/stock/:productId/:locationId/revision` returns
  `Result<ZapierStockRevision>` with current canonical quantity. Both integration
  routes use the existing local loopback bearer-token boundary, with dedicated
  `AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED=true` capability.
- `GET /api/v1/stock-source` requires local staff and accepts no query parameters.
  It returns `Result<ZapierStockSource>`: at most 400 canonical mapped rows, total
  before bound, and the latest 20 receipts. Managers can inspect mapping templates;
  no browser stock mutation or token disclosure is introduced.

Each canonical inventory quantity change, including a purchase, increments the
private inventory revision through a trigger. Zero-change writes do not. Apply
under customer → product → inventory → private revision lock order, with event
advisory locking and an EXCLUSIVE customer-table fence before row locks. The
local catalog ingester uses the same fence, preventing profile-edit lock upgrades
from deadlocking with either ingestion path.
Compare expectedRevision against that current inventory revision. Successful
adjustments add to current quantity, advance revision exactly once, and invalidate
existing agent brains once. Never replace canonical quantity from a source snapshot.

Persist immutable receipts for applied and conflicting events. Exact normalized
event replay returns its original receipt; event ID reuse with different normalized
payload is CONFLICT. Revision mismatch, event time over five minutes in the future,
negative resulting quantity, and int32 overflow return conflict receipts with
REVISION_MISMATCH, EVENT_TIME_IN_FUTURE, INSUFFICIENT_STOCK, or QUANTITY_LIMIT.
Conflict quantities remain equal and revision is the current observed revision.
Missing product/location mappings return NOT_FOUND and create no inventory row.
Applied receipts bind before/after quantities, delta, requested/current revisions,
and timestamps. Older source timestamps are valid for distinct movements: do not
drop additive events solely by occurrence order. lastSourceAt is the greatest
accepted source timestamp. After a conflict, reconcile the source movement before
submitting a new event ID with a refreshed revision; never blindly retry deltas.

SQL RPCs: ambassadors_local_zapier_stock_adjustment(p_org,p_event_id,p_product,
p_location,p_occurred_at,p_expected_revision,p_adjustment),
ambassadors_local_zapier_stock_revision(p_org,p_product,p_location), and
ambassadors_local_zapier_stock_source(p_org,p_actor). Installation is guarded to the
existing local demo database and is repeatable without rebasing revisions. No
provider calls, consent changes, payments, new products, or remote deployment.

### Storefront availability (integrator-approved additive ADR, 2026-10-29)

`GET /api/portal/catalog-availability?customerId=:id` returns
`Result<PortalCatalogAvailability>`. Require the portal customer cookie and exact
expected customer match; missing, duplicate, or additional query parameters are
INVALID_INPUT. Use the configured canonical database and fail NOT_CONFIGURED
rather than returning fixture stock when unavailable. Existing `/api/portal/catalog`
continues returning `Product[]` unchanged.

The snapshot contains server-derived customerId, checkedAt, and one row per
catalog product with productId, onlineAvailable and storeAvailable booleans from
current ONLINE/SF-STORE quantities greater than zero. No quantities, inventory
revisions, merchant event IDs, receipts, or provider data are exposed. A snapshot
is informational and does not reserve stock or grant purchase authority.

The storefront refreshes availability with its existing guarded refresh cycle and
discards late responses for a previous customer/session. Show online availability,
store availability, out of stock, or an explicit unknown/unavailable state.
Store stock does not promise pickup or immediate fulfillment: existing policy and
operator-review rules still apply. A failed availability read clears eligibility
for new checkout rather than presenting an old snapshot as current.

Disable new purchase entry for known unavailable or unknown availability. Preserve
an already open checkout's item, amount, confirmation and idempotency keys while
refreshing. The canonical server still decides current stock at submission.
Crucially, a saved attempt with orderSubmitted=true remains recoverable with its
original keys even if availability is now zero or unknown: the previous attempt
may have consumed the last unit. Label that action as checking the previous order;
never start a fresh purchase to recover an uncertain outcome. Do not hide historical
orders, rewrite existing consent, or introduce a client-side authority bypass.

### Reply-linked customer context (additive local ADR, 2026-10-29)

`GET /api/v1/customer-replies/:id/context` returns
`CustomerReplyContextWorkspace` for local staff. It separates the stored reply
ID/version, current five editable profile values and revision, immutable prior
application receipt, and current eligibility. Managers inspect; only Operators
apply. History remains readable when reply intake or Telegram transport is off.

`POST` on that path accepts strict
`{expectedReplyVersion,expectedContextRevision,patch,idempotencyKey}`. A nonempty
patch may contain only preferredStyles, preferredColors, size, budgetCents and
notes, with existing context normalization and limits (12 preferences of at most
40 characters, trimmed/lowercased; size 1..12; budget 0..1,000,000 cents; replacement
notes trimmed and at most 2,000 characters). Customer identity, name, consent and
message preference are derived/preserved, never accepted in this input. Existing
notes are not truncated; omitted values remain unchanged even if legacy notes
exceed the replacement limit.

The Operator explicitly reviews immutable message evidence and a before/after
diff. No model or automatic preference parser runs. Appending a reply observation
to notes is an explicit draft action requiring final review. Applying context
does not review, resolve or change the incoming reply. Resolved replies remain
usable evidence, with the current reply version participating in CAS.

The server derives customer and contact from the persisted incoming reply. Its
customer must remain consented and the exact incoming contact ID/revision/purpose
must still be active. Contact checks do not require transport to be enabled or
permission to send promotional messages; this command edits context and sends
nothing. Existing AMBASSADORS_CUSTOMER_REPLIES_ENABLED gates fresh applications.
SQL receives that server-derived boolean, excluded from the replay fingerprint.
An exact replay returns its saved receipt before current policy/feature checks.

One immutable application is allowed per reply. The fingerprint binds actor,
reply, both expected revisions and the full normalized submitted patch. Changed
replay, a different key after an application, stale reply/context revisions, or
an entirely unchanged patch is denied without effects. Serialize on command
advisory lock, then reply FOR SHARE, contact FOR SHARE, customer FOR UPDATE,
profile/agent. Recheck the unique reply application after the serialization
locks. This ordering is compatible with existing reply response enqueue, which
locks the reply before checking contact/customer policy.

The private receipt and allowed context changes commit atomically, incrementing
profile and agent brain revisions once using the existing context-save semantics.
Implement the restricted partial write directly if necessary to preserve omitted
legacy values; do not weaken canonical validation or change unrelated context
mutations. Receipt patch/previousValues contain only effectively changed fields,
with previous/resulting context revisions, captured reply version, actor and time.
Public events contain source/receipt/customer IDs and changed field names only.
No reply text, notes or preference values go into public audit metadata.

Private RPCs are ambassadors_local_reply_context_get(p_org,p_actor,p_reply) and
ambassadors_local_reply_context_apply(p_org,p_actor,p_reply,p_expected_reply_version,
p_expected_context_revision,p_patch,p_key,p_enabled). POST returns the immutable
receipt; current context is read separately through GET. Block reasons are
OPERATOR_REQUIRED, ALREADY_APPLIED, CONSENT_WITHDRAWN, CONTACT_CHANGED and
FEATURE_DISABLED. No new permission, consent, purchase, vote or messaging action
is granted. Existing manual context editing can correct later mistakes while
this source-linked receipt remains historical.

Keep an unknown write's original body/key in a page-owned in-memory journal keyed
by reply and customer, across role/customer/reply selection. No sensitive drafts
in localStorage. On full reload, GET recovers an existing committed application;
the database's unique reply application prevents fresh-key duplicate application.
Do not silently adopt newer revisions after a conflict: show refreshed current
values and require explicit review before another apply.

### Storefront saved order outcomes (integrator-approved additive ADR, 2026-10-29)

`GET /api/portal/order-requests` accepts exactly one each of `customerId`,
`productId`, and `orderKey`, and returns `PortalOrderRequestOutcome` in the existing
result envelope. The current portal customer must match; local-only and consent
guards remain in force. The key is a correlation identifier, never purchase
authority. No consent, order submission, workflow dispatch, provider call, lease,
or business event is performed by this read.

A private service-role RPC `ambassadors_local_portal_order_outcome` with
`p_org,p_customer,p_product,p_key` reads one database snapshot. Resolve the exact
organization/order_attempt mutation receipt and canonical order key, verify both
customer and product and their run/order binding, then expose only recorded run
state plus current order/run state, canonical total and optional action receipt.
The original `needs_human` response remains historical if an operator later
completes the order. Missing both records returns null recordedState/current;
partial or inconsistent proof fails closed. Never infer that an absent result
means the original request cannot still commit. No raw mutation payload, consent
token, notes, or provider data is returned.

Before either storefront purchase path submits its original order POST, retain
only `{customerId,productId,orderKey}` in tab-scoped sessionStorage. Save no consent
object, authorization token, name, profile data, price snapshot or response body.
Bound the journal and validate its exact shape; storage failure prevents a new
submission rather than silently dropping recovery. Existing callers may omit the
optional journal callbacks; both storefront purchase paths supply them.

After reload, saved requests offer a read-only check even if the product was
removed or its price/stock changed. An unconfirmed request blocks a fresh
storefront purchase of that product across regular and goodwill-offer paths;
there is no discard/new-key bypass. A recorded result can clear its matching
journal entry and display the current saved outcome. Refresh current history,
availability and approvals separately. Cookie/customer changes and late responses
cannot install another customer's result. This slice recovers recorded outcomes;
it does not resume genuinely unrecorded commands or retain approval authority.

## C19 ADR: local worker liveness and queue facts

Integrator-approved additive contract: `GET /api/workflows/health`, staff-only,
no query, returns `WorkerHealth` in the existing result envelope. This local-demo
extension fails closed when storage is unavailable; it never returns fixtures.
Server configuration determines enabled state per queue. A single database
snapshot supplies asOf, raw queued/running/needs_attention counts, oldest queued
created_at, and expired leases (running with missing or elapsed lease_until).
Expired leases are a subset of running. No identities or message data are exposed.

An authenticated loopback-only `POST /api/internal/workflows/heartbeat` accepts
strict `{processId: UUID, sequence: positive integer, stopped: boolean}`. A process
uses a fresh UUID per boot and sends independently every 15 seconds, including
while a dispatch request waits. Server timestamps are stored only for increasing
sequences; exact replay of the current sequence retains the timestamp. Older
sequences are rejected as stale. Only the current observation is retained per
process. A stopped process cannot revive.
The internal heartbeat is an idempotent current observation keyed by processId+sequence,
not a business action. No job, lease, event, provider, or purchase is changed.

The staff response counts fresh non-stopped processes within 45 seconds. Status is
disabled when the local durable worker is disabled, unknown with no observation,
reporting with at least one fresh process, otherwise stale. lastSeenAt is historical.
Reporting proves process liveness only; it does not prove queue dispatch progress,
message delivery, or successful fulfillment. Per-queue poll progress is deferred.
There are no poll-completion health writes, so late dispatch completion cannot
replace newer observations. GET never refreshes health. No controls are added.

Heartbeat also accepts required nullable `lastDispatch`:
`{queue,outcome,errorCode}` with the closed WorkerQueueId enum, outcome
idle|processed|error, and errorCode HTTP_ERROR|TIMEOUT|INVALID_RESPONSE|TRANSPORT_ERROR
only for error (otherwise null). It includes an integer `dispatchSequence` that
increases only for completed client observations (zero with null dispatch).
Storage stamps observedAt only when that sequence increases; repeated heartbeat
snapshots preserve it. Staff GET returns the latest process's lastDispatch.
Worker validates HTTP200 envelope ok:true plus boolean data.processed; malformed
JSON/envelope is INVALID_RESPONSE. The visible dispatch result is distinct from
liveness and business success. No request/provider bodies or raw errors are saved.

## C21 ADR: bounded stock-ingress validation diagnostics

Integrator-approved additive local extension. After assertZapierRequest succeeds
for stock_adjustments, POST /api/integrations/zapier/stock-adjustments records only
AppError INVALID_INPUT thrown by strict query/body/schema validation BEFORE the
applyZapierStockAdjustment call. The domain call is outside this catch. No 403,
404, 409, 500, disabled integration, or unauthenticated attempt is recorded here.

Each safe record is StockIngressDiagnostic: database-generated UUID and receivedAt,
fixed capability stock_adjustments, stage validation, reason INVALID_INPUT and
HTTP status 400. No payload, header, arbitrary identifier, exception, SQL detail,
or caller time is accepted or stored. A separate private RPC appends and prunes
under one serialization lock, retaining at most the latest 20 total records.
Append takes no caller parameters and returns the saved diagnostic. The recorder
validates that receipt before returning its ID. These are bounded best-effort
observations, not immutable business receipts or a complete traffic audit.

Only a confirmed saved record adds X-Ambassadors-Diagnostic-Id to the existing
400 response. An unknown/failed append preserves the original 400 without that
header. It never changes stock, revisions, orders, receipts or provider state.

GET /api/workflows/stock-ingress-diagnostics accepts no query, requires Operator
or Manager, and returns StockIngressDiagnostics in the existing result envelope.
The fixed limit is 20, entries newest first, timestamps server-derived, no fixtures.
Unavailable storage fails closed rather than returning an empty list. Staff history
is explicitly bounded and best effort. UI offers inspection and existing mapping
setup guidance only; no retry, resend, or mutation is added.

## C22 ADR: explicitly close an unrecorded local checkout

Integrator-approved additive local-only extension. PortalOrderRequestOutcome now
has required closure:null|{id,closedAt}. A closed projection has recordedState and
current null. Closure UUID/time are an immutable receipt; checkedAt is a fresh
observation, not the immutable receipt. GET order-requests remains read-only and
returns own closure before inspecting a foreign canonical order with the same key.
Own closure plus own order/mutation is inconsistent and fails closed. No fixture
fallback. Missing/partial proof never establishes closure.

POST /api/portal/order-requests/close accepts strict
{customerId,productId,idempotencyKey}. idempotencyKey IS the original saved orderKey,
not a new operation key. Signed portal customer and exact same-origin mutation
checks are required; supplied customer must match the server-derived customer.
The private RPC ambassadors_local_portal_order_close(p_org,p_customer,p_product,p_key)
accepts only that authenticated scope. The closure PK(org,customer,key) is this
mutation's idempotency identity. Same target/product returns the same own closure;
changed product conflicts. The existing three-field browser journal stays intact.

The close RPC is VOLATILE and explicitly rejects isolation other than READ COMMITTED.
Acquire the exact existing global order_attempt advisory lock before proof reads.
Then read own closure first (validate product and own-state consistency); otherwise
read fresh canonical proof in a separate post-lock query. Foreign/wrong-product
proof denies; partial/inconsistent proof fails closed. Known recorded orders of
any state return verified existing outcome, without cancellation or a new receipt.
Only absence of BOTH canonical order and order_attempt mutation can insert an own
closure. Timestamp it after lock/proof. Emit one safe closure-created event with
closure/customer IDs only, never caller product text, raw orderKey or consent.
Product binding remains in the private receipt. Replays add none.

Canonical ambassadors_order preserves existing committed replay BEFORE the new
fence. After replay-null and before any fresh resource/policy/consent effects,
reject fresh work outside READ COMMITTED, then reject an own-customer closed key
across products with CONFLICT and fixed detail
REQUEST_ABANDONED. Ignore foreign-customer closures. This fence applies to all
adapters and direct canonical RPC, including retry, local/delegated agents and
recovery offers. Local bootstrap/reinstall must preserve the final canonical gate.
Closures are permanent; no age-based release or operator acknowledgement bypass.

GET and close replay own closure even if another customer later commits under the
same global key, without exposing that foreign proof. Own closure cannot be used
to preempt another customer's as-yet-unrecorded key. The service-role trust boundary
is unchanged. Closure neither revokes nor consumes approval, and grants no purchase
authority. No hosted availability or consent-revocation claim is made.

Only verified known outcome or verified own closure may retire the exact saved
customer/product/orderKey. Unknown read/close, timeout or malformed response stays
blocked. Closure clears matching regular AND goodwill in-memory attempts and old
consent, resets confirmation, and never initiates another checkout. A later purchase
requires a fresh checkbox, consent and order key. All immutable close receipt state
is kept separate from current order inspection. No generic cancellation is added.

The post-wait snapshot requirement follows PostgreSQL's
[function volatility rules](https://www.postgresql.org/docs/17/xfunc-volatility.html)
and [READ COMMITTED command snapshots](https://www.postgresql.org/docs/17/transaction-iso.html).
The mutation's checkedAt must be refreshed after the post-lock proof query; an
outer statement_timestamp may predate a closure committed during the lock wait.

The AgentEvent type allowlist adds checkout_request_closed. Map and render that
literal without relabeling it as another event. Closure events have no purchase
run and must not increment purchase attempts, orders, completions, or A2A metrics.

Live C22 installation must commit local-portal-order-outcomes.sql and
local-shipment-recovery.sql atomically. Compose one explicit transaction from
both reviewed owners, removing only their single exact top-level begin;/commit;
delimiter lines (assert those counts first), keeping both local database guards,
and execute with ON_ERROR_STOP. Two separate owner commits expose a window where
closure can be recorded before the canonical fence exists. Fresh bootstrap starts
the server only after all owners are installed, so its ordered installers are safe.

## C26 ADR: durable customer order status and receipts

Integrator-approved additive local-only read. GET
/api/portal/order-history?customerId=... requires the signed portal customer and
exactly one matching customerId query; no other query is accepted. Return
PortalOrderHistory with server asOf, fixed limit20, total owned canonical orders,
and newest20 entries ordered requestedAt/orderId descending. Every entry reuses
the verified current order projection plus productId, current catalog productName
(or null), canonical quantity and requestedAt. No orderKey, authorization token,
contact, merchant external ID or another customer's evidence is returned.

Private ambassadors_local_portal_order_history(p_org,p_customer) obtains one
coherent snapshot. For each selected canonical order, use the existing C20 proof
reader with the internally stored key and product, and require a known, matching
current order. Partial/inconsistent order/run/action-receipt proof fails closed;
never skip corrupt selected rows and pretend the list is complete. Empty is a
verified zero-order result, distinct from unavailable storage. Customer consent,
local configuration and exact identity checks apply. The RPC is service-role only.

This lists existing Ambassadors simulated orders across their normal adapters,
including requests awaiting human assistance. It does not invent delivery status,
cancel or retry an order, generate consent, or reinterpret merchant-reported
purchase facts. Current product names are labels; canonical totals and receipts
remain historical proof. Existing checkout/journal/closure behavior is unchanged.
The storefront refreshes visible current-customer status without writes and ignores
late responses after customer changes or unmount. Missing storage has no fixtures.
All actions are read-only; no providers, events or arbitrary metrics are generated.

## C29 ADR: local external-agent feedback personalization

Integrator-approved local-only extension; no HTTP endpoint, external feedback
resource, grant capability, request field, fingerprint or A2A DTO is added.
A service-role-only internal RPC ambassadors_local_a2a_feedback_get(p_org,p_customer)
reads the private feedback workspace for a currently consented local customer.
Its arguments come only from the transport-verified ExternalAgentPrincipal.
It is trusted-server customer scoping, NOT active-lease authorization. Never cast
the agent to a first-party customer/staff Principal or fabricate p_actor.
Existing request/delegation authority checks and canonical lease/version/fence
checks remain responsible for execution authority. Hosted mode does not call this
local dependency or change its previous recommendation behavior. In local mode,
missing configuration/RPC, malformed workspace or foreign ownership fails closed;
there is no baseline fallback on storage failure.

Read feedback only for fresh proposal generation, after the profile checkpoint's
pause path. Full catalog products supply feedback anchors; candidates retain the
existing delegated budget/current-stock filtering and authorized profile inputs.
Requested styles remain ranking inputs, not a new hard product-tag policy.
Positive weights are a generation snapshot, with no feedback-revision CAS claim.
All disliked candidates produce a valid empty proposal array, not a fallback.

Local wire rationales are constructed separately from private ranker reasons:
short ordinary candidate-fit/budget/availability text, 1..300 Unicode characters.
Never serialize raw votes/workspace/revision/scores or liked-anchor names, even
inside a truncated explanation. Check both emitted artifacts and persisted task
snapshots. No order or purchase approval is created.

The guarded local feedback SQL owner overrides ambassadors_a2a_proposals_valid
only after auditing all execution callsites. Preserve every existing output-shape,
price, budget, stock, uniqueness and empty-array check, then reject any exact
proposed product currently marked not_for_me by that customer. Canonical advance
already acquires customer FOR SHARE through validate_job_input before task locks;
the feedback writer obtains customer FOR UPDATE first. No additional vote-row
locks or reversed lock order are added. Fresh finalization must use READ COMMITTED
because the writer need not update the customer tuple and an older repeatable-read
snapshot can miss the vote. Non-READ-COMMITTED fresh proposals fail closed.

Terminal reads, committed same-message replay and refusal of new work on a
terminal task do not consult current feedback or re-rank history. No feedback
state is added to replay fingerprints. Apply the extension only through guarded
local scripts after canonical migrations; no hosted rollout is claimed. Real
canonical two-connection tests must establish both writer/finalizer lock orders
and the old-snapshot counterexample before claiming concurrent exclusion safety.

## C30 ADR: named campaigns through the durable experience queue

This additive local staff capability creates and queues a named, explicit
audience through the existing customer-experience worker. The internal name is
organizational text only; it is not a message template or model instruction.
Legacy Fall Edit previews, simulated launch receipts and their routes remain
unchanged and are not reinterpreted as messaging evidence.

- `POST /api/v1/queued-campaigns` accepts exactly
  `{name, customerIds, idempotencyKey, expectedActorId}`. Trimmed name length is 1–120, without
  control characters. Require 1–10 unique valid customer IDs; normalize their
  order. Return `Result<QueuedCampaignReceipt>`.
- `GET /api/v1/queued-campaigns` accepts no query and returns
  `Result<QueuedCampaignList>`, with newest 20 campaigns and the exact total.
- `GET /api/v1/queued-campaigns/:id` accepts no query and returns
  `Result<QueuedCampaignDetail>` for the exact campaign.

Derive staff actor, organization, transport readiness and bot digest on the
server. `expectedActorId` is a required Operator/Manager precondition, populated
from the saved journal's actor. Reject a mismatch with the authenticated actor
before inspecting transport or calling an RPC. It grants no authority; the RPC
actor still comes from the session. This prevents a shared cookie changed in
another tab from replaying the same key under another staff identity.
Creation is one transaction: parent request lock, normalized replay
comparison, full audience validation, then canonical customer-ID-order calls to
the existing enqueue function with distinct server-derived child keys. Any
invalid or active/unresolved member aborts every parent/child/event write.
Ordinary policy skips remain recorded members. Do not lock existing command
rows while holding customer locks. Queueing authorizes the existing worker to
personalize and send eligible messages after commit; the HTTP action performs
no model or provider call.

The immutable creation receipt stores the original customer-to-command mapping.
Exact replay returns that receipt before current eligibility checks; changed
payloads conflict. Current outcomes are separate read snapshots, never rewritten
creation receipts. Private parent/member tables use service-only RLS and grants,
immutable records, restrictive command/customer references and a real organization
FK so canonical reset truncation clears the entire graph. Reinstall preserves
identity. Names and audience text do not enter model/provider inputs or public
event metadata.

Reads verify every original member against command organization, actor, customer,
UUID and derived key; missing or contradictory proof fails the complete bounded
read. Use the existing safe customer-experience DTO and effective provider proof
in one coherent snapshot. UI counts prioritize `effectiveOutcome`, partition the
exact audience, and never equate queued work or Telegram acceptance with reading,
delivery or purchase. Reads neither enqueue nor reconcile state.

The client saves initiating organization/actor plus the exact normalized body and
key before submission. An unknown response freezes new submission and retains
that request across reloads. Recovery requires the same actor, body and key;
role switching, malformed responses and unavailable storage cannot clear the
journal or create a fresh request. Member rows have inspection links, not resend
or unrelated manual-experience controls. A new campaign is a separate explicit
action. No dispatcher, draft CRUD or new hosted rollout is introduced.

## C31: recommendation explanation sources and observed freshness

Fresh first-party context, task and recovery recommendations distinguish styles
present before purchase enrichment from styles inferred from recorded purchases.
Purchase affinities use current canonical catalog tags; missing catalog entries
do not infer styles from product names. Overlapping styles belong to the original
preference once. This internal metadata changes explanation prose only, without
changing public DTOs, scores, feedback factors, ordering, eligibility or profiles.
Task rationales retain the canonical 500-code-point bound. Historical task and
receipt reads keep their stored explanations; external A2A public prose is unchanged.

Conversations records a client-observed successful ranking check time only after
customer/scope validation. Pending or failed reads retain the prior snapshot and
time, explicitly labeled as checking or unavailable. The timestamp describes a
completed client read, not a server snapshot version or provider delivery.

## C32 ADR: manual experience recovery stays bound to its staff actor

The integrator approves the required `expectedActorId` precondition on manual
customer-experience submissions, using the same `operator_demo | manager_demo`
values as named campaigns. Existing command DTOs and SQL replay identities remain
unchanged. The server compares the expected actor with the authenticated principal
before transport inspection or persistence. A mismatch returns 403/UNAUTHORIZED
with safe detail `{reason:'WORKSPACE_ACTOR_CHANGED'}`. It grants no authority; the
RPC actor still derives from the authenticated session.

The client sends the initiating persona associated with its existing durable
persona/customer request-key journal. Cookie-only role changes in another tab
cannot reinterpret that saved key under another actor. On mismatch, retain the
original key, block a fresh request and direct staff to switch away and back to
the original role before recovery. Existing journals contain only the key; their
storage-key persona supplies the expected actor without migration. No automatic
resubmission, provider action, new SQL state or replacement request key is added.
After an uncertain original submission, failed recovery attempts also retain the
key on definitive errors: rejecting this attempt does not settle the original
outcome. Only a verified successful replay clears that unresolved recovery key.
This also applies when a stale tab adopts a key already stored by another tab,
even if its visible button still describes a fresh request.

## C33: reply context to a separate customer experience

The Operator reply-context panel may compose the existing customer-experience
control after a saved context receipt has been verified against the exact reply
and customer. This is a separate explicit workflow, not a side effect of saving,
reading or recovering context. Managers inspect the context evidence without
this new entry point. Current-context loading or read failure blocks the action.

Use the existing actor-bound enqueue body, durable request-key recovery, command
history and outcome guards unchanged. The manual command does not acquire a new
reply-source field or claim that its receipt is bound to the context application.
It uses current authorized context when processed, which can differ from the
historical application: separately customer-confirmed agent preferences retain
their existing precedence. Contact, consent, promotion policy, stock, budget and
freshness checks remain server-owned. Saving context neither changes reply review
status nor grants permission to send. No wire contract or SQL change is added.

## C34 ADR: selected Operator recommendation preview

The integrator approves additive local `GET /api/v1/customers/:id/recommendation-preview`,
with no query parameters, available only to an authenticated Operator at the
configured local origin. Manager, customer and anonymous access are denied;
hosted execution is explicitly unsupported. Return `Result<CustomerRecommendationPreview>`:
customer identity, server completion `checkedAt`, profile/brain/feedback revisions,
effective styles and colors with independent `profile | customer_confirmed`
sources, and at most ten existing recommendation/product/factor entries. The UI
shows the first three as an observed preview, not a promised or reserved delivery.
Do not expose raw memory/consent IDs, provenance receipts, unrelated memories,
notes or contact details.

A service-role-only pure reader accepts the authenticated staff actor and exact
customer. Independently validate organization, Operator identity, customer consent
and any existing agent's active status. Read the profile and applicable memory in
one snapshot. Use the latest active, unexpired recommendation-memory consent and
its active preference memories, matching execution. Missing agent/consent/key
falls back to that profile field; a present empty array remains an intentional
override. Expired/revoked/superseded memory is omitted without scrubbing,
bootstrapping, locking for mutation, emitting events or invalidating tasks.

Share effective-preference selection and purchase/history/feedback/stock ranking
composition with fresh task execution, preserving existing feature-flag behavior,
eligibility, ordering and task-rationale bounds. Purchase-derived tags remain
separate from confirmed preferences. Generic context/profile responses, storefront
ranking, historical task/receipt cards and external A2A projection remain unchanged.
Any preview read failure surfaces as unavailable; never silently substitute the
profile edit and call it an execution preview.

Fetch memory-bearing previews only for the selected Operator customer. Reject
late selection/persona responses; pending or failed reads may retain a dated
previous preview without claiming current success. Other customer cards and
Manager views remain explicitly profile-based. Concurrent changes after an
observation can change future execution; preview grants no authority and existing
send/consent/freshness checks still run. Merely viewing creates no task, model,
message, grant or persistent preview receipt.

Conversations defers the legacy brain/task/surface/reasoning/outreach inspection
chain until an explicit, customer/persona-scoped inspection action. Closing it or
changing scope stops further polling and rejects late chained responses. Existing
historical details remain explicitly accessible with their receipt/version proof;
merely collapsing rendered components is insufficient to prevent their effects.
This preserves the existing canonical inspection behavior without invoking its
agent initialization or expiry normalization merely to render a fresh preview.
Explicit-action busy guards survive inspector closure or a scope switch until
the original request actually settles. Unmounting a delivery panel must not
release a still-pending send or enable another workflow through a different key.
This is an in-page pending-request guard, not new reload durability or a global
legacy-provider reconciliation protocol.
Use the existing local-origin guard for Next.js requests: URL and Host must both
remain loopback and the Host-derived origin must match configuration. A normalized
internal `localhost` URL may differ from the configured `127.0.0.1` spelling;
optional browser Origin and fetch-site evidence still must be same-origin. A
public URL with a forged loopback Host remains denied.

## C35 ADR: customer-initiated Telegram promotion pause

The integrator approves additive Telegram-only `pause_recommendations`, displayed
as "Pause recommendations" on the first visible product card only when its
server-resolved contact is currently verified `customer_linked`. Unsupported
shared-demo cards omit it. The source component is `pause-recommendations-0`.
More-options follow-up pages retain their existing controls; the original
accepted first card remains the durable preference control.
Keep existing task/product/feedback action authority unchanged; the new action
is not accepted through a generic web shopping/task mutation endpoint.

Only this one-way action gets an issuance-time-plus-30-day signed expiry. All
other callbacks retain their existing one-hour/session bound. The fixed signed
packet and MAC binding remain unchanged, and SQL independently caps registration
by action. Replay never renews expiry. The longer pause window must never become
a customer principal or reusable task/shopping authority.

Dispatch pause before generic proactive-preference, task/brain/feedback freshness
or principal-creation logic. Require exact accepted child-card/message evidence,
signed registered handle, current bot/chat binding, explicit private nonbot sender
equal to chat, current verified linked contact ID/revision/purpose and customer
consent. Generic product resolution explicitly excludes pause. A dedicated
service-only binding reader and atomic apply derive the customer from evidence;
they accept no arbitrary target customer or preference.

Map proactive to transactional; transactional and none remain unchanged. Never
change consent, memory, contact purpose or purchases, and never enable order
updates for a customer who chose none. Re-enable remains an explicit storefront
choice. Serialize the handle and the canonical preference setter's exact advisory
key before the customer row; validate the current contact under a compatible row
lock, without task/agent locks. Fresh apply requires READ COMMITTED.

Persist one immutable private receipt per bot/registered handle, including source
child, before/after preference, context revisions, changed/no-op and first callback
identity. Different Telegram callback IDs for the same handle recover the original
receipt. Revalidate live source/contact/expiry before returning a receipt; an
already-consumed handle never writes again, even after storefront re-enable.
Acknowledgement distinguishes a saved new choice from an already-processed
historical request. Ack failure does not undo or repeat the preference write.
Reuse the canonical setter only for proactive-to-transactional, preserving its
single preference event; private pause receipts provide channel/source provenance
without altering the existing event contract or adding no-op change counters.

Retain at most seven callbacks/four rows per card and 48 A2UI components. One
additional first-card button fits normal one/two/three-card production sets.
Explicitly reject the new pause-plus-More-options single-card combination rather
than silently emitting an eight-callback layout; existing surfaces without pause
keep their prior behavior. No live phone delivery is required for verification.

## C36 ADR: transactional shipment-delay support updates

The integrator approves additive durable job kind `shipment_delay_update`, with
optional `sourceCaseId` and `sourceReportVersion` in WorkflowJob. The reported
version is 1 and is independent of the case's later current version. Existing
purchase rule definitions remain unchanged. Automation review accepts this job
kind. CustomerReply.source.kind also adds `shipment_delay_update`: its source ID
is the accepted delay-delivery receipt, and referenceId is the recovery case.
No HTTP report input, consent or offer-approval authority changes.

An AFTER INSERT trigger on recovery cases, installed with workflow jobs after
recovery storage, atomically creates one delay job for a newly reported case.
The report, job, audit/event and idempotent report receipt commit or roll back
together. Exact report replay and a different key for an existing case enqueue
nothing. Installation/reinstallation performs no historical backfill. Enforce
one delay job per organization/case and validate its canonical completed order,
matching action receipt/run/customer and original snapshot. Protect original
report identity, source order/receipt/run, snapshot, evidence, actor and time from
updates; normal offer-pointer/version/time transitions remain allowed.

The deterministic notice contains only customer/item context from the original
reported fact and the recorded delay. Exclude private operator evidence, ETA,
alternative products, prices, discounts, recommendations and purchase actions.
Use plain Telegram sendMessage, no agent task or model call. A dedicated delay
delivery table preserves the existing promotional receipt constraints.

Both proactive and transactional preferences permit this order update; none and
withdrawn consent block it. Capture the original contact ID/revision/purpose and
require its current bot/configuration binding; never retarget after relinking.
Existing promotional offer guards stay proactive and independently governed by
manager approval. A policy-disabled notice is a visible skipped job, not a failed
delay report. Worker shutdown preserves queued work without provider effects.

Use existing lease/fence/checkpoint lifecycle with explicit delay branches in
claim, guard, proof, receipt linking and reconciliation. Reserve in job, then
customer/policy/contact, then delivery order. Settle in job then delivery order,
checking the original reservation owner/fence/key/fingerprint/source/contact but
not requiring a still-current lease. Save late accepted evidence after lease loss
or cancellation without authorizing another send. Require READ COMMITTED for
fresh effect authorization/reservation. Reconcile accepted proof before current
policy; ambiguous outcomes never automatically resend. Unknown workflow kinds
fail closed before any recommendation task/model path. Purchase dispatch must
aggregate only purchase kinds so later delay jobs do not alter purchase replay.

Internal reserve/settle RPCs are
`ambassadors_local_shipment_delay_delivery_reserve` and
`ambassadors_local_shipment_delay_delivery_settle`. Bind job/owner/fence,
case/report version, org/customer, stable key `job-<jobId>-shipment-delay`, message
fingerprint and exact contact/bot/chat evidence. Their private receipt has id,
jobId, caseId, reportVersion, contactId/revision/purpose, status, messageId,
providerStatus, errorCode, createdAt, updatedAt and optional newlyReserved.

Accepted-message reply attribution matches exact bot/chat/message evidence from
the delay receipt, even if wrapper job state is canceled or uncertain. Preserve
unique-source and current-contact checks; operator responses reuse the saved
incoming reply's exact customer/contact/thread binding. No chat-only attribution.

Local rollout is source first, then SQL with worker claims/effects paused and no
active jobs or report/enqueue traffic, then resume.
Verification uses mocked providers and canonical disposable PostgreSQL, including
real report/reservation races and reset boundaries. No live customer delay report
or Telegram delivery is required to verify the slice.

## C38 ADR: merchant shipment-delay events through Zapier

The integrator approves local authenticated
`POST /api/integrations/zapier/shipment-delay-events` with strict body
`{eventId, kind:"shipment.delayed", externalOrderId, occurredAt}`. Event IDs have
the existing bounded source-ID rules; timestamps normalize to UTC milliseconds.
Organization is server-owned. Derive customer and product from the existing
merchant purchase fact for that organization/external order. Reject extra
customer, product, price, discount, contact, destination or consent fields.
`AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED` is a separate, default-off ingest
capability using the existing private integration credential and local/origin
boundary. As with existing adapters, this flag gates new ingestion; current
global transport and customer policy govern previously recorded decisions.

No canonical order/run/action receipt, inventory change, purchase consent,
recovery case or discount authority is created or inferred. Imported facts remain
excluded from canonical recovery choices. Support one logical delay per purchase
fact for this slice; this is not a general shipment-status or multi-package API.

Persist immutable logical delays and immutable event receipts separately, with
one `shipment_delay_update` notification in the merchant queue. That workflow
literal is shared with canonical delay jobs, but authority is queue-specific:
merchant notifications require their own `source_delay_id`, never a case ID.
Old merchant notification kinds have no delay source. Original delay time,
purchase/customer source, notification contact/bot and deadline are immutable.
Use neutral unused recommendation fields and create no brain/feedback revisions,
memory, task or model state.

Lock delay-event namespace, then the existing merchant-order advisory key, then
the derived customer. Never acquire an existing notification row while holding
that customer lock. Exact event replay returns the original saved receipt before
current configuration/timing checks; changed payload under the same key conflicts.
An unknown purchase fact returns private NULL and no event/delay/decision writes;
the service responds 409 CONFLICT with details
`{reason:"PURCHASE_FACT_REQUIRED",retryable:true}`. The same payload may be retried
after order.completed has been recorded.

For a known purchase, reject delay times before purchase or more than five minutes
in the future with immutable conflict receipts. A valid delay has a fixed deadline
of original occurredAt plus 24 hours, an integrator-approved product choice.
Older valid events are recorded with a skipped REQUEST_EXPIRED decision. A new
event ID with the same normalized order/time returns duplicate_delay and the
original notification/deadline. A changed time for an already recorded delay
returns DELAY_SCOPE_CHANGED; no duplicate or replay renews messaging eligibility.
Logical delay, notification, event receipt and ingest audit commit atomically.

ZapierShipmentDelayEventReceipt includes id/eventId/externalOrderId, derived
customerId/purchaseFactId, status recorded|duplicate_delay|conflict, reason
DELAY_SCOPE_CHANGED|EVENT_TIME_IN_FUTURE|DELAY_BEFORE_PURCHASE|null, delayId,
notificationId, occurredAt, receivedAt and expiresAt. Successful/duplicate receipts
have IDs/deadline and null reason; conflict receipts have a reason and null
delayId/notificationId/expiresAt. MerchantShipmentDelay includes id/customerId,
purchaseFactId/externalOrderId/productName, occurredAt/receivedAt/expiresAt and
notificationId. MerchantOrderNotification adds optional sourceDelayId (null or
absent on old kinds). The staff ZapierOrderSource projection adds optional
shipmentDelays metadata (enabled/configured/endpoint), up to 20 delays and 20
event receipts. Existing purchase notification-ID arrays retain their two-kind,
max-two contract even after delay notifications exist.

Reuse the merchant queue's owned reservation and append-only evidence for the
two transactional text kinds: purchase_confirmation and shipment_delay_update.
Keep existing purchase RPC compatibility. Delay dispatch returns before all
recommendation/model work, renders only factual plain text from the original
merchant fact, and uses current consent, preference other than none, exact
contact/bot binding, global transport and the original unexpired deadline.
Unknown kinds fail closed. Fresh delay effect authorization/reservation requires
READ COMMITTED. An existing reservation never authorizes another send. Late
accepted evidence uses original reservation authority, remains recoverable after
lease/policy/deadline changes, and is considered before current policy.

Accepted delay replies add source.kind merchant_shipment_delay_update. The source
ID is the original reservation UUID and referenceId is the logical delay UUID;
match exact bot/chat/provider message and retained contact evidence independently
of wrapper state. Existing inbox and operator-response threading stay generic.
Automation review remains sourceKind merchant_notification and distinguishes this
shipment workflow in its validation, source projection and labels.

Verification uses canonical disposable storage and controlled providers. Cover
purchase/delay arrival and event races, missing-fact retry, changed/repeated IDs,
deadline immutability, source timing, atomic failure, policy/identity withdrawal,
no recommendation effects, unknown outcome, late acceptance, reply/operator
threading, unchanged purchase replay and reset ownership. No real cloud Zap,
public tunnel or live Telegram delivery is required for verification.

## C39 ADR: a separate Telegram request for fresh recommendations

The integrator approves `request_fresh_recommendations`, signed action code 11,
with source component `fresh-recommendations-0`. For verified `customer_linked`
contacts, replace the first product card's `Show updated picks` slot with
`Get fresh recommendations`. Shared-demo controls and the other cards retain
their existing behavior. This request-only handle lasts at most 30 days from
issuance; all purchase, selection and feedback controls keep their existing
authority and expiry. Preserve the existing surface and callback size limits.

Resolve and consume this purpose through a dedicated branch before generic
shopping authorization. Require a valid signature, exact accepted child/message,
bot/chat/customer and current verified contact revision, private non-bot sender
equal to chat, and the registered action/source. Do not create an expired
shopping principal or grant consent. Fresh admission requires current customer
consent, proactive messaging permission and an active customer agent, but not
the old task's ranking revisions. Capture current feedback/brain/memory authority
under the customer lock; read time after lock waits. The new processing deadline
is `min(handle expiry, consumption time + 15 minutes)` and cannot be renewed.
Callback intake queues only; reuse the existing checkpointed refresh worker.

Private RPCs `ambassadors_local_telegram_feedback_fresh_resolve` and
`ambassadors_local_telegram_feedback_fresh_request` use the existing bot/chat/
handle binding and, for consumption, exact message/callback/update identifiers.
The resolver returns the dedicated registered binding without a displayed
feedback revision. Consumption returns `{outcome,customerId,childReceiptId,
command}`, with outcome `requested`, `already_requested` or `request_in_progress`.
The in-progress outcome has a null command and does not consume the unused handle.

Persist separate immutable consumed-handle and callback/update receipts. Exact
transport replay recovers its saved result; changed source under the same
callback/update conflicts. A consumed handle always recovers its original command
despite later context revisions. Preserve legacy `(source_id,feedback_revision,
brain_revision)` uniqueness only for origin `feedback_refresh`, including legacy
lookup/conflict targets. New commands have origin `fresh_request`. Admission
allows at most one unresolved new-origin request per customer across handles;
legacy short controls and separately authorized workflows are outside this
bound. This is not an account spending limit. Serialize admission on the customer
row with nonlocking outstanding-request reads, preserving request-to-customer
worker lock order and historical replay before fresh policy checks.

The staff command DTO adds optional `origin`, `expiresAt`, and nullable
`disposition` for backward compatibility. A disposition contains `id`, `commandId`,
`customerId`, `actorId:"manager_demo"`, `originalReasonCode`, `originalStep`,
`originalVersion` and `createdAt`. Manager-only local same-origin
`POST /api/v1/customers/:id/telegram-feedback-refreshes/:commandId/release`
accepts only `{expectedVersion,idempotencyKey}` and returns `{command,disposition}`.
The private release RPC also binds organization, actor and customer. Only a
new-origin `needs_attention` request without a live lease can be released. Lock
request then customer, append the immutable disposition, fence stale owners and
prevent future processing while releasing the outstanding-request slot. Replays
recover the same disposition; changed payload under the same key conflicts.
Fresh release requires READ COMMITTED after historical replay, so an old
transaction snapshot cannot conceal provider acceptance committed meanwhile.

Release sends nothing, creates no retry or replacement cards, and does not claim
an uncertain message failed or was retracted. Original-owner late evidence stays
recordable; accepted proof must reconcile before disposition policy and remains
visible. A consumed handle remains consumed. If no unused handle exists, the
customer can reply to an accepted bot message and an operator can explicitly
start a new customer experience after reviewing the uncertainty. Investigation
acknowledgment alone does not release a request.

Verification must include old-session versus dedicated expiry, exact identity
and current-policy denials, current-context capture, handle and transport replay,
cross-handle admission races, blocked-handle reuse, legacy uniqueness separation,
fixed deadlines after lock waits, manager role/version/idempotency, disposition
versus worker/admission races, late acceptance and zero automatic resends.

## C40 ADR: discover and release blocked customer requests globally

The integrator approves additive filter `blocked_requests` on the existing staff
automation investigation list. A matching row is a new-origin Telegram fresh
request with raw `needs_attention`, no saved release disposition and no accepted
delivery proof. Include acknowledged uncertainty, confirmed failure and a live
lease; the last remains visible with release disabled. Compute one materialized
projection and shared predicate for `counts.blockedRequests`, matching `total`
and the oldest 50 returned rows, scoped to the organization and optional customer.
The count precedes the limit. Preserve all existing filter and count meanings.

`AutomationReviewItem` adds optional nullable `freshRequest` metadata, populated
only for `telegram_refresh` with origin `fresh_request`. It contains `expiresAt`,
nullable existing `TelegramRecommendationRequestDisposition`, `canRelease` and
nullable `releaseBlockedReason`. Reasons are `MANAGER_REQUIRED`,
`OUTCOME_ACCEPTED`, `NOT_UNCERTAIN`, `LIVE_LEASE` and `ALREADY_RELEASED`.
Derive eligibility in the same read snapshot as source version/outcome: a Manager,
raw needs-attention state, no live lease, no disposition and no accepted proof.
Confirmed failure and processing-deadline expiry do not themselves prevent
release. Missing metadata never enables release. Disposition identities must
match source/customer, retain the Manager actor, and precede current source
version. Do not change the private `sources()` return signature to add metadata.

The list count is additive and optional for older responses. A client must show
unavailable support rather than interpreting a missing count as zero. The new
filter provides a separate discovery queue; phase acknowledgment remains an
independent evidence review. Release removes a row from blocked requests, while
Needs review/Reviewed/All retain their existing membership and history. Late
accepted proof removes it from blocked requests immediately, before wrapper
reconciliation, and takes precedence over release/uncertainty copy.

Global investigation detail reuses the existing C39 Manager release endpoint,
binding the selected source customer, ID and version even in an all-customer
view. Use exactly `telegram-request-release-<id>-<version>` as in Agent Lab,
explicit review, original recovery parameters and a separate release journal.
The saved mutation result is historical: refresh canonical detail/list afterward,
fence earlier polls, and never overwrite newer accepted evidence with that old
receipt. Source/customer/persona changes discard late display updates without
reissuing a new command. Acknowledgment and release cannot share pending bodies.

Worker health remains raw queue facts. Explain that raw needs-attention counts
include released requests whose earlier outcome is unresolved. This slice adds
no provider action, retry, issuer, dispatch or purchase authority.

## C42 ADR: disjoint transactional and recommendation dispatch lanes

The integrator approves four fixed selectors on the authenticated local internal
workflow run endpoint:

| Selector | Family | Allowed workflow kinds |
| --- | --- | --- |
| `purchase_transactional` | Canonical | `purchase_confirmation`, `shipment_delay_update` |
| `purchase_recommendation` | Canonical | `personalized_followup`, `shipment_recovery_offer` |
| `merchant_transactional` | Merchant | `purchase_confirmation`, `shipment_delay_update` |
| `merchant_recommendation` | Merchant | `personalized_followup` |

The existing no-query canonical dispatch, `merchant_order` selector and other
three queue selectors remain supported. Preserve the strict single-query selector
and local Bearer boundary. Each selector maps to a fixed family/lane pair; no
caller chooses customer, workflow, price, contact, receipt key or authorization.

Each family has one private common claim implementation. Preserve the existing
two-argument public claim RPC and default 120-second lease as an all-lane wrapper.
Add separately named `ambassadors_local_workflow_jobs_claim_lane` and
`ambassadors_local_merchant_order_claim_lane`, requiring owner, lease seconds and
lane `transactional` or `recommendation`. Reject null/unknown lanes; do not add
optional overloads of existing RPC names. Common validation rejects null lease
seconds. The internal all-lane marker is private compatibility behavior.

The lane predicate constrains every mutation-bearing scan: canonical unbound
cleanup, expired/uncertain recovery and queued selection; merchant recovery,
including checked-at updates, and queued selection. Preserve ordering, limits,
row locks, IDs, attempts, leases/fences, checkpoint/receipt keys and accepted-proof
before current-policy reconciliation. A transactional call must leave opposite
lane rows and events unchanged. Generic and lane claims share the same row locks
and cannot grant one live claim twice.

Processors validate their optional internal lane before claiming, then validate
the returned workflow classification before customer/task/model/provider work.
Retain initial workflow/source/contact identity across subsequent guard and
checkpoint results. Unknown future workflow kinds require explicit classification.
No replacement jobs, new provider keys, consent, retries or policy changes are
introduced. Effect-specific isolation and uncertain-outcome guards stay intact.

The worker replaces its two mixed-family loops with these four lanes, producing
six independent serial loops, or seven when replies are enabled. It never runs
generic family loops alongside them. C41 lifecycle and heartbeat ordering remain.

Keep `WorkerQueueId` and five raw queue aggregates unchanged. Add `WorkerDispatchId`
containing the five legacy identities and four new lane identities, and widen only
last-dispatch/heartbeat validation, storage allowlist and labels. Raw purchase and
merchant counts aggregate their two lanes; do not add duplicate lane rows. One
last completion is not per-lane progress. Client-observed HTTP concurrency is not
a provider-concurrency or spending limit, and shared database/transport contention
can still affect latency.

Rollout selects compatible server source first, installs claim wrappers/lane RPCs
and the expanded heartbeat allowlist, then restarts only the verified supervised
worker onto lane scheduling. Pause effects and verify idle queues and unchanged
business receipts around the upgrade; preserve the existing launcher and private
configuration. Upgrade/reinstall must retain active leases and historical proof.

## C43 ADR: latest completed observations per dispatch identity

Integrator-approved additive local extension. The current single `lastDispatch`
can hide a repeated error when another lane completes idle before the heartbeat.
Retain at most nine latest completed observations per process, using the existing
closed `WorkerDispatchId` identities. This is neither a dispatch event log nor a
retention bound for the existing process history.

Modern heartbeat bodies add required `observations`, an array of exact
`{queue,sequence,outcome,errorCode}` objects. Completion sequences reuse the global
`dispatchSequence`: unique positive safe integers, with maximum equal to that
counter and its entry matching `lastDispatch` after removing sequence. Zero
requires an empty array and null last dispatch. IDs are unique, at most nine, and
outcome/error combinations retain their existing finite validation. Snapshot
entries when constructing the heartbeat; shutdown-aborted requests create no
completion. A held first request therefore has no observation.

Use separately named `ambassadors_local_worker_heartbeat_v2` with six required
arguments (`p_process,p_sequence,p_stopped,p_dispatch_sequence,p_dispatch,
p_observations`) and `ambassadors_local_worker_health_v2()`. Preserve the old
five-argument heartbeat, its lack of defaults, and the exact old health JSON shape.
The API accepts a strict union of legacy and modern bodies, routing each to its
own RPC without dropping observations. Install SQL before the compatible API,
then restart the supervised worker with a fresh process UUID.

A nullable persisted observations column distinguishes legacy null from modern
empty-array support. A process UUID cannot change formats. Canonicalize entries
by queue before replay comparison. Row serialization retains stopped finality.
Exact current-heartbeat replay changes no timestamps. A newer heartbeat may
advance liveness while preserving all completion timestamps. Omission, regression
or equal-sequence mutation is rejected. Every new or changed entry must exceed
the previously persisted global completion counter; unchanged entries retain their
exact payload and server-observed time.

Staff health retains all existing fields and five raw queue aggregates, adding
`selectedProcess` (nullable; optional in the TypeScript DTO for older API readers):
`{id,stopped,lastSeenAt,dispatchSequence,observationMode,observations}`. Mode is
`legacy` with null observations or `per_dispatch` with an array of completed
entries plus server `observedAt`. Select one process by existing
`last_seen_at desc,id` ordering; its last dispatch and metadata share that scope.
Never combine observations across process boots. Aggregate activeProcesses and
reporting status retain their original meaning: another process can be active
while the selected newest process is stopped. Display that process's own status
separately.

Only completed identities are listed. Missing identities establish neither idle
nor failure; older entries do not describe currently in-flight requests. Legacy
workers retain explicitly labeled single-observation visibility. A failed read
labels retained data historical. Dispatch processed still means claimed/handled,
not delivery or fulfillment success. No message, URL, token, response body or raw
exception is accepted in the observations. This slice changes no queue policy,
provider action, consent, commerce authority, alerting or scheduling.

## C44 ADR: persisted review of a workflow enable suggestion

Integrator-approved additive local extension. A Manager can record **Keep paused
for revision N** for a deterministic enable suggestion. This suppresses only that
suggestion, not a future revision. It does not pause a rule, change its revision,
modify queued work, send a message, or prevent later explicit activation. Existing
workflow activation and its mutation contract remain unchanged.

`POST /api/v1/workflows/:id/proposal-decisions` is Manager-only, mutation-protected
and local-origin guarded, with no query parameters. The closed workflow ID is
purchase_confirmation or personalized_followup. Its strict body contains only
`{expectedRevision,idempotencyKey}`; revision is a positive PostgreSQL integer.
The action, organization, actor, proposal identity, evidence and scope are derived
server-side. The stable UI key is
`workflow-keep-paused-${workflowId}-r${expectedRevision}`; recovery never substitutes
a new key. Return `WorkflowProposalDecision` in the existing result envelope:
`{id,proposalId,workflowId,expectedRevision,decision:'kept_paused',
actorId:'manager_demo',scope:'organization',createdAt,
evidence:{asOf,periodHours:24,completedPurchases,permittingCustomers}}`.

The service-only `ambassadors_local_workflow_proposal_decide` accepts exactly org,
actor, workflow ID, expected revision and key. Authorize first, then exact saved
mutation replay before current-state checks. New work requires READ COMMITTED
and the same rule-row lock used by activation. One immutable decision exists per
organization/workflow/revision/action. Another key for that same saved decision
returns its original receipt and saves key replay without another decision/event.
A new decision requires a still-paused exact revision and the current deterministic
proposal predicate. Derive the necessary purchase and permission aggregates in
one fresh query after acquiring the rule lock, anchored with clock_timestamp so
a lock wait cannot freeze the evidence window before the wait. Insert the decision,
mutation receipt and one event atomically. Reinstall preserves receipts; the
organization foreign key participates in the existing reset cascade.

Evidence is organization-wide and observational. Completed canonical purchases
in the last 24 hours and customers whose current consent/message preferences
permit the category are separate populations. They need not overlap. Counts do
not prove contact availability, recipient eligibility at dispatch, delivery,
conversion improvement or a learned performance effect. Store no customer identity
or arbitrary browser-supplied evidence in these decisions.

The workspace response adds optional `proposalDecisions` for older readers; the
new server always supplies `{asOf,matching,history}`. History contains the latest
20 immutable receipts. Matching is independent of that history bound: after
reading rules and signals, the server requests decisions for the exact rule
revisions it read. The new service-only read RPC
`ambassadors_local_workflow_proposal_decisions(p_org,p_revisions)` accepts at most
two unique exact `{id,revision}` entries with closed workflow IDs and positive
integer revisions. It returns matching full receipts even if those receipts have
left history or the live rule has since advanced. Suppress proposals using exact
identities from matching and history. Signals remain independent aggregate
observations; POST always rechecks its locked rule and fresh evidence.

The UI keeps proposal-decision state separate from activation. Verify receipt
identity before confirming, retain locally confirmed exact decisions against late
reads, fence refresh generations/role scopes, and distinguish a historical receipt
from current rule state. A lost response stays unconfirmed until exact replay or
canonical matching/history readback confirms it. Late failures cannot overwrite
that recovered receipt. Operator views can read decisions; only Managers record
them. Selecting a customer does not scope these organization-wide rules.

Roll out the new SQL before API/UI selection. Verify decisions and races in a
canonical disposable database; primary rollout adds no decision and changes no
business row. No provider/model/purchase action is needed for this slice.

## C45 ADR: attributed workflow proposal activation and terminal outcomes

Integrator-approved additive local extension. Applying an enable suggestion uses
its own Manager command, with saved evidence and an attributed activation receipt.
Preserve C44's closed kept_paused DTO, table and read RPC, and preserve generic
manual rule updates. Proposal activation rejects a keep-paused review for that
source revision; explicit activation in the manual rule control remains allowed.

`POST /api/v1/workflows/:id/proposal-activations` accepts only
`{expectedRevision,idempotencyKey}` with no query. The source revision is a positive
integer below 2147483647, leaving room for one increment. The local-origin and
Manager mutation guards apply. The server derives organization, actor, proposal
ID and action. Return `WorkflowProposalActivationCommand` in the existing envelope:
`{id,proposalId,workflowId,expectedRevision,idempotencyKey,actorId:'manager_demo',
scope:'organization',createdAt,status,reasonCode,activation}`. Status is activated
with null reason and an immutable activation receipt, or not_applied with null
activation and reason RULE_CHANGED, KEPT_PAUSED or INSUFFICIENT_EVIDENCE.

The receipt contains identity/source revision, action activated, Manager/scope/time,
before `{enabled:false,revision:N}`, after `{enabled:true,revision:N+1}`, and fresh
aggregate evidence `{asOf,periodHours:24,completedPurchases,permittingCustomers}`.
It describes that historical activation. Never overwrite current rule settings
with the after-state of a replayed receipt. Evidence retains C44's separate
historical-purchase and current-permission populations and establishes no delivery
or performance improvement.

The service-only `ambassadors_local_workflow_proposal_activate` accepts org, actor,
workflow ID, source revision and key. Authorize and validate first; exact saved
mutation replay precedes current-state/isolation checks. New work requires READ
COMMITTED and the existing activation/C44 rule-row lock. A previously saved
positive activation for that source revision returns the original receipt in a
new-key command without incrementing the rule again. Otherwise require a paused
exact revision, no C44 keep-paused decision for it, and a fresh deterministic
proposal predicate. Capture purchase/permission evidence in one post-lock query
with clock_timestamp, including the evidence window crossing during a lock wait.

Persist every valid domain outcome under the same advisory idempotency lock.
Existing public.mutation_receipts stores the complete immutable terminal Command
under action workflow_proposal_activate; a separate command table is unnecessary.
A not_applied command changes no rule, but saves its result and audit event. This
is required for delayed requests: if retry B records insufficient evidence before
original A enters SQL, later evidence cannot let A activate under B's key. A must
replay B's saved refusal. A new explicit intent may use a new random key after
that terminal result is verified. Replaying the refused key still returns its
original refusal even if another key later activates the same source revision.

For a new successful activation, directly update the rule once and atomically
insert the private immutable activation row, terminal command replay and one
workflow_updated event with activation/proposal/source-revision metadata. Do not
nest the generic update RPC. Receipt/event failure rolls back the rule update.
The activation table is unique by organization/workflow/source revision and uses
the organization reset cascade. A new key recovering an existing activation emits
workflow_proposal_activation_recovered; a saved refusal emits
workflow_proposal_activation_not_applied. Exact replay adds no event. The RPC
itself queues no job and invokes no provider. Enabling changes current rule
policy, which existing guards can consult for already queued work as well as
later purchases; do not promise future-only effects.

Add optional workspace proposalActivations `{asOf,matching,history}` for older
readers. New servers supply it via separately named service-only
ambassadors_local_workflow_proposal_activations(org,revisions), matching the exact
observed rule revisions independently of the latest-20 history bound, as in C44.
Verified activation receipts suppress stale proposal cards, but they do not prove
which random command key completed. C44 readers remain unchanged.

`GET /api/v1/workflows/:id/proposal-activations/outcome` is local-origin guarded,
staff-readable, and accepts exactly expectedRevision and idempotencyKey once each
in the query. Its read-only service RPC
ambassadors_local_workflow_proposal_activation_outcome(org,id,revision,key) checks
the fixed Manager request fingerprint before returning `{command}`. Null means
unknown, including an uncommitted command. A changed key binding fails closed.
No current rule state or unrelated historical receipt substitutes for exact-key
command proof.

Before submitting, persist a random per-intent key with workflow/source revision
in the bounded 20-entry session journal. Reject a new intent at capacity; never
evict unresolved entries. Storage failure prevents submission. Retain recovery
controls outside proposal cards because activation can remove its original card.
Reload, history truncation, role changes and failed reads retain the exact pending
intent. Only a verified terminal Command matching key, actor, workflow, revision,
and status/receipt bindings can clear it. Null, HTTP denial, malformed responses,
auth/isolation errors and transport failures remain unknown. A failed journal
cleanup retains the verified result and prevents a replacement intent. A new
explicit command after a verified refusal can use a new key. Operator may inspect
outcomes but cannot submit/retry activation. Missing activation capability leaves
the manual rule control available without a silent generic-PUT fallback.

Install new SQL before API/UI selection. Canonical disposable tests exercise both
positive and refused commands, delayed originals, rollback, replay and concurrency.
Primary rollout adds an empty activation table and performs read-only checks;
no actual rule activation or customer message is needed for upgrade verification.

## C46 ADR: an eligible empty edit is a saved non-delivery outcome

Integrator-approved classification tightening within the existing refresh RPC and
DTOs. No new state, reason enum, endpoint or command is added. A current canonical
recommendation task can legitimately reach proposals_ready with an explicit empty
proposals array after feedback, budget, stock and purchase exclusions. This is
skipped/NO_RECOMMENDATIONS when no model or delivery work has started, rather than
provider uncertainty or an excuse to relax those exclusions.

The worker verifies the current customer-owned task/state/checkpoint and saves its
exact task ID/version. It recognizes only an explicit array at
`task.checkpoint.proposals.proposals` of length zero, with no prior model/delivery
start or bound artifacts and no existing reasoning. Finish before requiring an
OpenAI key, setting modelStarted, reserving reasoning, preparing delivery or sending.
Missing, null or malformed proposals are not an empty result. Existing prior work
continues through its existing proof/uncertainty path.

The existing ambassadors_local_telegram_feedback_refresh_finish receives a narrow
validation branch only for requested skipped/NO_RECOMMENDATIONS. Preserve owned
request locking and accepted delivery proof first. New empty classification then
requires READ COMMITTED and the existing request→customer UPDATE lock order.
Re-evaluate policy and canonical task state from a fresh read after that wait.
Canonical task methods first resolve customer authority with a customer SHARE lock,
so do not introduce a separate task lock that could invert established ordering.

Require exact task/org/customer/task-key/task-version/brain/memory bindings,
input_required state, proposals_ready step and an explicit nested JSON array [].
Prior start flags or reasoning/delivery evidence/reservations/checkpoints prevent
this classification. With valid policy, inconsistent or previously started work
fails closed; with policy withdrawal/change, preserve its actual policy reason and
conservative uncertainty semantics. Accepted proof always retains priority. Other
finish paths retain their existing behavior. Do not backfill historical uncertain
commands or retry them because a later task snapshot is empty.

A new press of a used fresh-request control may return already_requested with the
saved skipped/NO_RECOMMENDATIONS command. The existing callback acknowledgment can
explain that saved empty edit and direct the customer to their web edit/saved
choices. Exact callback replay returns its original recorded acknowledgment; never
rewrite it, create another command, rearm the handle or add an outbound message.
The operator label applies only to verified skipped/NO_RECOMMENDATIONS. The web
empty explanation applies only after a successful correctly customer-scoped edit
load, not loading, failed, stale or wrong-customer data. Reuse Saved choices/Clear
and Explore all pieces; never auto-clear votes or change eligibility.

Deploy reviewed finish validation SQL before the worker/server source. Verify
positive empty execution and lock races in a canonical disposable database with
zero model/provider work. Primary verification reinstalls without backfill and
reads current state only; existing data and running worker identity are preserved.

### Integrator ADR — Dew Edit skincare scenario (2026-10-31)

Approved for the accelerator demo: extend `Customer` and `Product` with optional
`beauty` attributes; all existing apparel fields and commerce envelopes remain
compatible. Skincare routine interests and product preferences are independent
from clothing styles, colors and sizes. Persist source and update time with the
customer preferences. `vipEarlyAccess` is a canonical, server-read entitlement;
customer requests cannot assert or change their own entitlement.

Product `beauty.launch` records the campaign, early-access start and public release.
Before early access starts nobody may buy the drop. During early access only an
explicitly entitled customer may buy. At public release the drop is open to other
consented customers. Apply these checks to recommendation selection and atomic
commerce completion, including operator fulfillment and external protocols.
Existing consent, price, budget, stock, approval and idempotency rules still apply.

`GET /api/v1/demo/skincare/context?customerId=<id>` returns `Result<SkincareContext>`.
Staff can inspect a selected customer; a customer can inspect only their own
access. An apparel database returns `active:false` with null brand/campaign/access.
`GET /api/v1/demo/skincare/overview` is staff-only and returns
`Result<SkincareOverview>`: canonical audience counts, customer-specific rankings,
launch eligibility, scenario start time and receipt-backed outcomes. These are
reads and create no campaign, consent, order, provider message or mutation receipt.
Seed history orders are counted separately. Live rehearsal revenue is the sum of
completed simulated order receipts after scenario initialization, not incremental
revenue or a claim of real merchant outcomes. API dates use ISO 8601 timestamps.

Authenticated Zapier updates may update the new merchandising attributes through
the existing event ledgers, revisions and conflict rules. The seed populates the
same canonical tables. No cloud connectivity or real merchant authority is implied.
The scenario uses its own explicitly selected local database and preserves the
existing apparel demo. Hosted rollout remains a separate milestone.

The staff customer-context editor accepts optional `beauty` interests/preferences,
while preserving the server-owned VIP entitlement. Zapier customer patches accept
the same two preference arrays; catalog patches accept routine step, benefits and
features, preserving launch authority. Neither integration can grant VIP access or
alter a launch window through these merchandising patches. Optional outcome
`receipt.offer` is a matching saved campaign snapshot (same customer/product,
saved before the order), displayed as an association rather than causal attribution.

## C48 ADR: persistent relationship care observer (2026-11-01)

Integrator-approved additive local-only slice. Shared types are exported from
`src/contracts/relationship-agent.ts`; existing response shapes are unchanged.
The target architecture and later planning milestones are in
`docs/27_RELATIONSHIP_AGENTS.md`. This slice introduces no LLM or external effect.

### Staff API

All routes below are beneath `/api/v1/customers/:id/relationship-objective`.
They require a current staff session; mutations also require same-origin and an
`idempotencyKey`. Every mutation also requires `expectedActorId` (`operator_demo`
or `manager_demo`) as an actor-change fence: it must match the server principal
before any write. It supplies no authority. Receipts include server-derived
`actorId` and the original `idempotencyKey` for exact response binding.
Identity/customer scope comes from the server, never the body.

| Method/path | Body | Result |
| --- | --- | --- |
| GET `/` | none | `RelationshipObjectiveWorkspace` |
| POST `/start` | `{idempotencyKey}` | `RelationshipObjectiveMutation` |
| POST `/check` | `{objectiveId,expectedVersion,idempotencyKey}` | same |
| POST `/control` | `{objectiveId,expectedVersion,action:'pause'|'resume'|'stop',idempotencyKey}` | same |
| POST `/proposals/:proposalId/decision` | `{objectiveId,expectedVersion,decision:'reviewed'|'dismissed',idempotencyKey}` | same |

One current objective is returned per customer. Start creates a fixed
`relationship_care` objective with a thirty-day deadline, fifteen-minute due
cadence, and 2,880 evaluation budget; early explicit checks count toward it.
There is at most one pending proposal. Objective versions provide compare-and-
swap for staff transitions; all writes save immutable receipts. Exact same-key
replay recovers the original receipt before version checks and returns a freshly
read workspace. Changed-body reuse is a conflict. UI journals retain uncertain
commands across reload and prevent a replacement until exact recovery resolves.

### Brain, decisions and limits

The staff brain joins current canonical customer profile/preferences/permissions,
purchases, fulfillment/recovery issues and approved procedures/workflow policies.
It does not grant access to the separate customer-private memory store. Sources
retain IDs/revisions/timestamps. A stable fingerprint excludes read time. The
objective persists its last observed fingerprint and plain-language reason.
Purchases, issues and procedures are individually bounded at twenty; overflow
is visible and blocks new care proposals rather than silently treating a partial
view as complete. History is capped at twenty separately from the current proposal.

Policy selects at most one evidence-bound proposal: unresolved fulfillment,
then a delivery recovery needing review, then a post-purchase check-in after
seven days and within thirty days when proactive contact is permitted and no
issue is open. Existing approved recovery awaiting customer action is a wait.
The proposal records the exact source revision and supporting purchase, issue
and procedure IDs; repeated unchanged evidence does not create repeated proposals.
Changed or resolved evidence supersedes stale pending work before another action.
Profile consent withdrawal stops the objective and makes pending work inactive.
No messaging permission, missing evidence, exceeded limits, or no applicable action
produces an explicit wait/stop reason, never fabricated customer activity.

Staff can pause, resume or stop with exact version checks. Reviewed/dismissed
proposal decisions record a disposition only: they do not send, approve a
discount, grant purchase consent or mark a customer issue resolved. Existing
operational actions retain their current independent authorization. Deadline
and budget stop automatic work; the UI cannot silently renew either.

### Durable execution and verification

A separately enabled local worker polls due objectives through a private
authenticated endpoint. One SQL transaction locks an objective and its canonical
scope, observes, proposes/waits/stops and saves the next wake. No remote calls
occur inside that transaction, so this slice requires no new effect lease or
provider retry mechanism. Concurrent ticks may not evaluate the same wake twice.
The workspace reports configured enablement and the persisted last worker check;
UI labels must distinguish a scheduled objective from a recently observed worker.
Worker shutdown aborts polling and does not start new work. Browser polling only
reads; it never acts as the scheduler.

Storage is private, service-role only, with RLS, explicit grants and append-only
receipts/audit. Installation and reset preserve the existing isolated-scenario
boundaries. Verification uses newly created disposable databases rather than the
retained skincare recording state. Required evidence includes exact replay,
unauthorized/foreign scope, duplicate observations, concurrent ticks, consent and
source changes, pause/stop/expiry/budget, persisted restart and zero external effects.

## C49 ADR: bounded relationship model planning (2026-11-01)

Integrator-approved additive extension of C48. `RelationshipObjectiveWorkspace`
adds optional `planner`; the observer default remains deterministic. Objective
`modelCalls` widens from literal zero to a truthful generation-request count;
`externalActions` remains zero. Types live in `relationship-agent.ts`.

### Mode and authority

Add POST `/api/v1/customers/:id/relationship-objective/planner` with
`{objectiveId,expectedVersion,mode:'deterministic'|'model_assisted',expectedActorId,idempotencyKey}`.
It uses action `planner_mode` in the existing immutable receipt contract and
includes the chosen `mode` for exact response binding. Only the current Manager
can change this mode. The mutation stores a choice and budget approval, not a
provider call. Enabling also requires the separate server-side feature flag
`AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED` and configured OpenAI access; browser
input never enables server capabilities or supplies pricing/budget fields.
Mode changes never reset objective deadline or consumed/reserved budgets.

Existing staff checks and due wakes use current canonical eligibility first.
No consent, no messaging permission, truncated evidence, deadline or evaluation
exhaustion bypass model planning. Existing pending care work is not replaced by
a model suggestion. For new eligible sources in model mode, save a planning
attempt instead of immediately choosing the deterministic proposal. The private
worker claims the saved attempt and performs provider I/O outside SQL.

### Planner input and output

One structured generation per materially new semantic context, with policy
version `care-planner-v1`. A stable input fingerprint covers eligible sources and
relevant dispositions; idle wake counters and read timestamps do not create new
turns. Mode toggles and fresh idempotency keys cannot repeat the same input.

Use only the highest eligible priority class: fulfillment, delivery recovery,
then optional post-purchase care. The model selects `propose_care(candidateRef)`
from server-issued candidate references. Only the optional check-in class may
select a bounded `wait` with `await_new_evidence` or `no_suitable_candidate`.
Urgent operational work cannot select wait. No tools, arbitrary URLs, price,
customer IDs, discounts, purchase authority or free-text factual claims are
accepted from the model. Output is a strict schema of allowlisted references,
capability/reason codes and cited evidence references.

The server renders the public summary and short proposed/waiting checkpoints
from the validated choice and canonical data. This records a proposed next step,
not private chain of thought or a claim of completed execution. Evidence retains
source IDs, revisions and observation times. Policy validation is shown
separately from model selection. A subsequent materially changed context can
create a revision that supersedes an earlier plan within the remaining budget.

### Budget and provider boundary

Pin `gpt-5.4-mini-2026-03-17`, standard service tier, `store:false`, no previous
response/conversation state and `maxRetries:0`. Each objective permits four
attempts, at most four count requests and four generation requests, 6,000 input
tokens and 600 output tokens per generation, with 26,400 total generation-token
capacity. Count the exact immutable input/instructions/schema through
`responses.inputTokens.count` before generation. Count timeout is three seconds;
generation timeout is eight seconds, within the existing fifteen-second worker
request bound. Database reconciliation may outlive a lost HTTP response without
repeating a provider step.

Reserve 6,600 tokens and 7,200 estimated-cost micros before counting; narrow the
reservation using the verified count, then settle actual known usage from the
provider envelope. A four-turn maximum reserves at most 28,800 micros, beneath a
30,000-micro estimated-cost ceiling. The saved rate card is
`gpt-5.4-mini-standard-2026-11-01`: input $0.75 and output $4.50 per million text
tokens, verified against the [official model page](https://developers.openai.com/api/docs/models/gpt-5.4-mini).
Cached inputs are conservatively counted at the full input rate. These values
are a versioned estimate rather than an invoice or provider billing guarantee.
Hard request/token limits remain independently enforced. Input counting uses
the [official counting API](https://developers.openai.com/api/docs/guides/token-counting),
with generation-only controls added only to the generation request.

### Durable attempt lifecycle

Reserve before I/O, then claim with owner/fence and current mode/consent checks.
Persist counting/generating transitions before each provider step. A stale
worker cannot issue the next request or apply a plan. Capture known response ID,
model and usage before validating the decision; invalid or stale output still
consumed real provider capacity and must be accounted for. Late known evidence
can settle the original attempt's historical record after lease loss, while
application requires current owner/fence/objective/source applicability.

Unknown results retain unresolved reservations and block automatic new model
keys. Lost response recovery reads/reconciles the same saved attempt and never
starts another generation. A changed mode invalidates old application authority
without erasing its provider receipt. Definitive invalid/failed results consume
an attempt slot and remain visible. Where deterministic operation is used
instead, attribute it explicitly to care rules; never present it as model output.
Unknown planning requires attention or an explicit Manager mode change before
further planning. Existing customer consent, offer approval and purchase rules
are unaffected.

### Verification

Provider fakes exercise actual SDK request shapes, identical count/generation
inputs, strict references, urgent-wait denial, budget reservations, spend on
invalid output, no automatic retries, late/stale proof and exact recovery.
Disposable PostgreSQL tests cover concurrent reserve/claim, mode and consent
withdrawal, source changes, budget exhaustion and restart/lost-response behavior.
Mounted UI tests distinguish model choice, policy verdict and deterministic
fallback; show known/reserved budgets, stale plans and unknown attempts without
providing a fresh-call recovery button. A separately bounded fictional live
check is recorded honestly before claiming provider interoperability.

## C50 ADR: reviewed relationship knowledge and bounded retrieval (2026-11-01)

Integrator-approved additive extension. Types live in `knowledge.ts`;
`RelationshipBrain.retrieval` and `RelationshipPlan.retrieval` are optional for
older workspaces. Plan evidence adds feedback, incoming reply and knowledge-note
source kinds. Existing commerce and customer-agent wire shapes are unchanged.
This staff relationship brain must never query customer-private `agent_memories`.

### Knowledge lifecycle and authority

A note has an immutable business or customer scope, a versioned head, immutable
revisions and separate Manager reviews/retractions. Operators propose or correct;
Managers approve, reject or retract with a saved explanation. There is at most
one pending revision and one current reviewed revision. A correction leaves the
old approved revision active until the correction is approved atomically.
Rejection preserves the previous current revision. Expiry or retraction never
resurrects an older revision. Historical records remain inspectable.

Every revision contains title (1–120 characters), body (10–1,200), at most six
tags (1–40 each), one to five canonical source references, and an explicit expiry
in the future and no more than 90 days from proposal. The server owns authorship,
revision IDs, source labels and timestamps. Review rechecks sources and expiry
with a fresh clock after lock waits. Knowledge is always `context_only`:
Manager review does not create customer-confirmed facts, executable policy,
consent, discounts, entitlement or purchase authority.

Business sources are current products or approved playbooks. Customer notes may
also reference that customer's profile, recommendation feedback, incoming
message, saved order, fulfillment case or recovery case. The source picker
returns an opaque content/revision token. Commands validate that exact token,
canonical existence, tenant and scope; product tokens include content digests.
Changed or unavailable supporting sources exclude a reviewed note from current
retrieval, while its original evidence remains historical. No arbitrary URL
fetching or document ingestion is introduced.

### Staff API and exact receipts

- GET `/api/v1/knowledge?scope=business|customer&customerId=…&filter=all|needs_review|active&cursor=…`
  returns bounded head summaries and counts after scope/filter application.
  Omitted scope/customer lists the staff tenant; customer alone includes that
  customer plus business notes. Scope customer without an ID lists customer notes.
- GET `/api/v1/knowledge/:noteId?beforeRevision=…` returns current and pending
  revisions independently of the 20-row older-history page.
- GET `/api/v1/knowledge/sources?scope=business|customer&customerId=…&cursor=…`
  returns a bounded, canonical source picker.
- POST `/api/v1/knowledge` proposes an Operator-authored note.
- POST `/api/v1/knowledge/:noteId/revisions` creates an Operator correction with
  `expectedHeadVersion` and `baseRevisionId`; scope cannot change.
- POST `/api/v1/knowledge/:noteId/revisions/:revisionId/review` approves/rejects
  as Manager with `expectedHeadVersion`, decision and review notes.
- POST `/api/v1/knowledge/:noteId/retract` retracts the current reviewed revision
  as Manager with its exact ID/version and reason, including after expiry.

Every mutation accepts `expectedActorId` and `idempotencyKey`. Persist a receipt
bound to actor, action, note/revision, scope, head version and review decision.
An exact replay returns the immutable original receipt plus freshly read detail;
a changed request under the same key conflicts. Lost responses must not create a
second revision/review. The server filters before counting/limiting 20 heads,
and exposes pending corrections even when older history is paginated.

### Retrieval and planner integration

Retrieve at most three relevant active reviewed notes, two explicit feedback
items and two incoming customer-message episodes, with a maximum 4,096 UTF-8
bytes in the provider projection. Derive query terms from canonical care kind,
public product facts and saved routine interests; callers/models do not supply a
retrieval query. Scope, consent, current source revisions, review, retraction and
expiry filter before deterministic ranking and stable tie breaking.

The retrieval DTO retains exact source/revision, trust, authority, timestamps,
excerpt status and note authorship/review/source provenance. Incoming messages
are untrusted customer text; staff notes remain reviewed context; the canonical
profile is not relabeled customer-confirmed. Show current retrieval separately
from the exact historical snapshot supplied to a saved plan.

The same selected provider projection enters C49's actual evidence input and
source-freshness checks. Models see opaque references and public facts, never
canonical customer/case IDs. Candidate issue facts may add canonical public
product name/category. The semantic fingerprint includes selected content and
revisions, excluding read times and idle counters. A relevant approval,
correction, expiry or retraction stales in-flight planning and permits a new
turn only within existing budgets; drafts and unrelated notes do not consume a
turn. Already-created canonical care proposals stay reviewable independently.

An organization knowledge fence precedes customer/objective/attempt locks for
active publication/retraction and planner provider-step/application checks.
Never hold the fence during provider I/O. Recheck after lock waits with a fresh
clock; preserve known usage for responses rendered stale by a knowledge change.
No new model, embedding service or provider call is required for this milestone.

### Verification

Two fresh disposable database trials cover correction/expiry/retraction, source
changes, scope/tenant/privacy canaries, idempotent lost-response recovery,
concurrent review/planning and actual C49 payload/fingerprint integration.
Adversarial content cannot expand allowed capabilities or override canonical
budget/consent/commerce policy. Mounted UI tests cover role boundaries, pending
correction versus active knowledge, exact receipt recovery and current versus
saved retrieval. Retained commerce and prior scenarios remain unchanged.

## C51 ADR: governed recovery draft and outcome replanning (2026-11-01)

Integrator-approved additive extension. `RelationshipObjectiveWorkspace.execution`
is optional; types live in `relationship-execution.ts`. This capability prepares
one internal recovery-offer draft. It never sends customer messages, approves an
offer, creates purchase consent, charges money or grants another capability.
The existing independent Manager offer decision and fresh customer consent apply.
No new model request is needed. Execution remains local-only and default-off with
`AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED` plus a persisted Manager grant.

### Canonical preview and one-shot authority

For a current `delivery_recovery_review` proposal, return a server-derived preview
of the saved case, exact eligible product, current catalog price and fixed 10%
single-item quote. Extract the existing persisted-offer recommendation logic into
one shared pure domain service. Preserve same-color policy for both scenarios;
use skincare-safe copy and optional typed beauty data without relaxing eligibility.
The canonical mutation rechecks price, budget, ONLINE stock and drop access.
A TypeScript preview alone is not purchase/benefit enforcement.

The preview revision covers the current canonical proposal/case, selected product,
quote and relevant customer permissions. It excludes read timestamps, idle check
counts, knowledge-note fingerprints, model mode and planner epoch. Optional model
plan ID is provenance only. A harmless correction to context cannot revoke a
separately approved canonical action; a material restriction belongs in canonical
policy or an explicit revocation. The preview shows a 24-hour maximum duration
and the objective deadline; actual expiry is saved when authorized.

Add Manager-only POST `/api/v1/customers/:id/relationship-objective/execution`:
`{objectiveId,expectedVersion,expectedPreviewRevision,expectedActorId,idempotencyKey}`.
It uses `authorize_execution` in the common command/receipt journal. Save an
immutable scope binding objective, proposal, optional plan, customer, case/source
revision, product, exact catalog/maximum quote, fixed 10%, quantity one and at most
one effect. Expiry is `min(authorization time + 24 hours, objective deadline)`.
One grant per proposal/capability is enforced regardless of terminal state;
a fresh key cannot renew that proposal. No caller supplies discount, expiry,
capability scope or budget. The server computes all action terms.

Add Manager-only POST `/api/v1/customers/:id/relationship-objective/execution/revoke`:
`{objectiveId,expectedVersion,grantId,expectedGrantVersion,expectedActorId,idempotencyKey}`.
Only an unused authorization can be cancelled. Consuming a grant cannot undo its
saved draft; later offer revocation is a separate existing business action.
Exact command receipts bind actor, customer/objective, action, original key and
version plus grant ID/version/preview revision. Authorization starts at grant
version one; revocation advances the expected grant version once. Commands advance
objective version once. Same-key replay returns the original receipt with fresh
workspace, including after runtime disablement. Cancellation remains available
after disablement. Changed requests under the same key conflict.

### Atomic execution, locks and canonical compatibility

The private relationship worker can process one ready grant through a single SQL
transaction. It acts as `brand_agent`, never as a fabricated Operator principal.
Factor the existing private fixed-offer operation so its unchanged Operator
wrapper and the grant executor share the same authoritative checks and writes.
Correct audit attribution for `brand_agent`; do not create a fake purchase run or
commerce receipt for a draft. Draft creation enqueues no customer notification.

Use a sibling authorization RPC before the generic customer-first command RPC.
Discover candidate grant/case without early locks. Follow the existing recovery
case advisory/row → current offer → customer/product/stock → objective → grant
order, with any required organization fence first. Revocation takes objective →
grant and never then waits for a case. Fresh authorization/execution requires
READ COMMITTED and a fresh clock after waits. No lock spans provider I/O.

Check current canonical proposal/case, exact quote, customer permission, objective
controls and grant expiry under those locks. Routine objective versions and model
epoch changes do not revoke a grant. Pause leaves it unconsumed; resume may use
only the original unexpired grant. Stop, withdrawal or a definitive source/policy
failure saves one terminal blocked/expired result. Skip future-valid paused work
so it cannot starve other customers. No automatic renewal or repeated failing
poll action is permitted.

Save the draft, its exact offer ID, execution receipt and grant consumption in one
transaction; nudge the existing objective due so the observer can see the outcome.
The new offer expiry cannot exceed the grant or objective deadline. Preserve the
legacy Operator expiry behavior. Replay a completed execution receipt before
checking the source revision changed by that execution itself. Unexpected SQL
failure may retry the same grant only; atomic rollback/uniqueness prevents a
second draft. Known blocked outcomes must commit rather than roll back forever.

Add beauty data to new offer snapshots without invalidating old exact-equality
snapshots. A compatible legacy comparison may omit only the newly introduced
beauty field when it was absent in the saved snapshot; all previously captured
fields must still match current canonical data. Never rewrite retained offers.
Release eligibility must be rechecked in draft preparation and existing canonical
offer/purchase validation, including direct API attempts.

### Outcome visibility and renewed decisions

The workspace exposes runtime availability, an eligible preview/unavailable
reason, the latest grant/execution and a bounded 20-record history. Current status
comes from the receipt's exact linked offer, not a later replacement on the case.
Join redemption to its matching customer/product/run/order/action receipt and
amount. Show authorized/paused, awaiting Manager, awaiting customer, redeemed,
rejected/revoked/expired/blocked states with saved reasons and timestamps.
Redemption outranks later wall-clock expiry. A recovery purchase is not proof
that the original shipment problem was resolved.

While the exact successful linked offer is current, proposed/approved and
unexpired, the shared care-candidate service waits rather than creating another
care suggestion for that execution. Preserve ordinary non-agent recovery policy.
Rejection, revocation, expiry or a genuinely different source can return to human
care but cannot create another grant automatically. A completed recovery purchase
becomes a canonical purchase episode; the observer re-evaluates and avoids
repeating the completed work. Keep execution history visible after its proposal
leaves the current slot.

The worker must give ready atomic execution a bounded slot without starving
observer/model work. Do not append it only behind early returns that can make it
unreachable, or add another provider phase to an already bounded model request.
`externalActions` remains zero for this internal operation. Product copy describes
the exact authorized capability instead of claiming read/propose-only behavior.

### Acceptance evidence

Two fresh provider-free multi-wake journeys must cover authorization → one draft
→ separate Manager decision → fresh customer consent → simulated receipt-backed
purchase → observer wait/outcome update. Exercise the actual worker processor,
brand-agent attribution, no duplicate care/draft, exact replay/lost response and
process restart, two workers, both lock orders versus existing recovery actions,
pause/stop/revoke, expiry after a lock wait, changed sources/quote, stock/release
eligibility and harmless note corrections. Preserve legacy offer snapshots,
apparel behavior, retained outcomes and disabled outbound channels. Mounted UI
and real built-app checks verify authorization versus offer approval, exact
receipt recovery, historical outcomes and phone widths. Typecheck, relevant/full
tests, production build and exact-head Linux CI gate the merge.

## ADR C52 — Invited hosted MVP compatibility

Integrator-approved 2026-11-01. The additive hosted contracts, deployment gates,
single-tenant identity boundary, managed migration strategy and worker authority
are specified in [33_HOSTED_MVP.md](33_HOSTED_MVP.md). Existing local commerce,
approval, receipt and portal DTOs remain compatible. Hosted storefront authority
comes from the verified customer session, never from URL or body identity.

## ADR C54 — Hosted bounded models and Telegram

Integrator-approved 2026-11-01. The rollout in
[34_HOSTED_MODELS_TELEGRAM.md](34_HOSTED_MODELS_TELEGRAM.md) adds two fixed-purpose
HTTPS worker queues, verified customer-owned Telegram connections, a durable
webhook inbox, and receipt-backed outbound delivery. Existing public auth,
Telegram connection, customer experience and workflow DTOs stay compatible.
The C49 model policy and C51 execution authority are unchanged. Hosted brand
messages use shared canonical customer/business context; enabling transport does
not grant staff access to customer-private agent memory or enable legacy model
reasoning. New private SQL contracts and migrations are service-only and default
off. No provider is called by a database transaction or webhook acknowledgement.
Hosted scheduling uses the additive single-use wake ledger specified there;
the original bearer dispatcher remains disabled because managed pg_net queues
cannot provide the required credential confidentiality. Existing manual worker
bearers remain server-only.

### Additive staff customer directory — 2026-11-03

Product refinement introduces `GET /api/v1/customer-directory?q=<name-prefix>`.
It uses existing staff session authorization and returns
`Result<{ customers: Customer[]; hasMore: boolean }>`. The query is trimmed,
limited to 80 characters, case-insensitive, and treats SQL wildcard characters
literally. Duplicate/unknown parameters are invalid. Results sort by name then ID,
contain at most 50 customer profiles, and use one lookahead row to report
`hasMore`. Refine the prefix to find another customer; no total count is implied.
The hosted workspace hydrates a saved selection separately when outside the
first page. Existing `GET /customers` and commerce DTOs remain unchanged.

### Additive ADR — bounded skincare comparison and count-only analytics (2026-11-03)

Integrator-approved: `/api/v1/demo/skincare/overview` retains its existing required
`SkincareOverview` fields and adds `comparison: { limit: 3, total: number,
hasMore: boolean }`. `audience` represents exact tenant-bound beauty-customer
counts independently of the comparison rows. At most three profiles receive
recommendation evaluation per request. Optional repeated `customerId` parameters
select up to three distinct IDs; `includePreviews=false` omits profile reads and
recommendation computation. Staff authorization and no-store responses remain.
See `34_BOUNDED_SKINCARE_OVERVIEW.md` for concurrent-read semantics and remaining
receipt-history/capacity gates.

### Additive ADRs — synthetic campaigns and case work (2026-11-03)

Integrator-approved new route families and types are specified in
[synthetic campaign batches](ADR_CAMPAIGN_BATCHES.md) and
[case ownership and handoff](ADR_CASE_WORK.md). Existing campaign, HumanCase,
resolution and commerce DTOs remain unchanged. Both additions require persisted
idempotency receipts and explicit optimistic revisions; neither grants live
messaging or new commercial authority.

The additive [bounded run history ADR](ADR_RUN_HISTORY.md) introduces summary
and cursor-paged event reads while preserving the existing `AgentRun` route.

### Additive ADR — triage and historical order pages (2026-11-03)

The integrator-approved [triage and order-history ADR](ADR_TRIAGE_AND_ORDER_HISTORY_PAGES.md)
adds a staff-only filtered work queue and customer-owned historical traversal.
The existing case pages, case-work mutations and latest-20 portal history remain
compatible. Neither read endpoint grants messaging, approval or purchase authority.

### Additive ADR — recovery workflow evidence (2026-11-04)

The integrator-approved [recovery workflow detail ADR](ADR_RECOVERY_WORKFLOW_DETAIL.md)
adds case-bound staff job/delivery and event-history reads. Existing executable
workflow, recovery and approval contracts remain frozen. The detail uses actual
job/source revisions and current eligibility, and historical evidence remains
readable without enabling recovery execution or any transport.

### Additive ADR — bounded skincare analytics (2026-11-04)

The integrator-approved [analytics ADR](ADR_BOUNDED_SKINCARE_ANALYTICS.md) adds
staff-only `GET /api/v1/demo/skincare/analytics?limit=6&cursor=...` with the
separate `src/contracts/skincare-analytics.ts` types. The maximum receipt page
is twenty; totals are exact scenario-wide aggregates, with seven UTC buckets.
Cursors bind tenant, scenario, `asOf`, and descending timestamp/receipt ID.
The frozen overview is unchanged. Recorded Analytics no longer downloads full
overview receipt history, recovery cases, dashboard totals, or the catalog.

The existing customer-page public contract is also unchanged by its
[single database request optimization](ADR_CUSTOMER_PAGE_READ_RPC.md).

### Additive ADR — bounded promotion preparation (2026-11-04)

The [promotion overview ADR](ADR_BOUNDED_PROMOTION_OVERVIEW.md) adds staff-only
`GET /api/v1/demo/skincare/promotion-overview` with up to three `customerId`
values and optional `includePreviews`. It returns campaign/audience metadata
and at most three customer previews, each with at most three recommendations.
It omits outcomes and receipt history; Promotions uses bounded Analytics for
those totals and receipt pages. The frozen overview route stays compatible.

### Additive ADR — explicit playbook rollout (2026-11-04)

The [playbook rollout ADR](ADR_PLAYBOOK_ROLLOUT.md) preserves the frozen
`Playbook` DTO and adds `src/contracts/playbook-rollout.ts`:

- Staff `GET /api/v1/playbooks/:id/version/page` returns the actual revision,
  policy digest, persisted six-vector evaluation, rollout/current-active state,
  and bounded audit page (twenty default/fifty maximum).
- Staff `GET /api/v1/playbooks/:id/rollback-targets/page` lists bounded,
  previously active, lower-revision targets of the same organization/code.
- Manager `POST /api/v1/playbooks/:id/rollout` accepts exact actor assertion,
  expected rollout version, source policy digest, idempotency key, action and
  an explicit target ID for rollback. Its receipt describes the source rollout;
  `activeVersion` can identify another revision after rollback.

The existing approve payload/response shape remains unchanged, but a new
approval stages the tested revision with `enabled=false`. Activation is a
separate Manager decision. Pause admits no implicit older-version fallback.
Rollback records both the source retirement and the named target activation.
Every order retains its existing consent, server-price, budget and stock checks.
Implementation and parity verification must complete before release.


### Read-only integration setup

`GET /api/v1/integrations/setup` is staff-only and returns
`IntegrationSetup` from `src/contracts/integration-setup.ts`. It reports pure
configuration readiness for five local-only Zapier adapters and the bounded
SMS notification binding. Provider capability, sender registration and delivery
evidence remain `not_checked`; no live provider query occurs. Manager responses
include relative endpoint templates; Operator responses omit them. The read
rejects query parameters, is not cacheable and changes no persisted state.
See `ADR_INTEGRATION_SETUP_STATUS.md`.

The existing MCP `catalog_search` wire shape is unchanged. Its internal
service-only database read now returns at most 30 products with exact counts,
validated offsets through 10,000 and stable name/ID ordering. Literal substring
matching includes individual tags and preserves JavaScript query whitespace
normalization. Existing unpaged catalog endpoints remain separate. See
`ADR_BOUNDED_CATALOG_SEARCH.md`.

## Customer-owned SMS task admission

`POST /api/v1/customer-agent/tasks/:id/notifications/sms` retains its existing
owned-task, current-customer and same-origin boundary. Its strict JSON body is
`{ idempotencyKey, expectedConsentId? }`, where the additive optional consent ID
is a UUID. New UI clients always pin the reviewed one-message grant; a changed
grant causes a conflict before a new intent is saved. Older key-only callers
remain compatible. The endpoint returns `SmsNotificationReceipt` and admits
durable work; provider execution belongs to the separately gated worker.

The endpoint accepts no customer selector, phone, body, provider result, price
or purchase instruction. A notification receipt is not a delivery or commerce
receipt. Task creation and admission use separate idempotency keys derived
from the one-message grant ID. Granting consent alone does not admit work.
See [the approved admission ADR](ADR_CUSTOMER_SMS_TASK_ADMISSION.md).
