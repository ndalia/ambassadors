# 03 — Frozen API contracts (integrator-owned)

The canonical TypeScript definitions for the existing commerce DTOs live in `src/contracts/index.ts`. A returns the specified shapes. B builds strictly against them. Both devs may request a change but cannot modify contracts unilaterally.

All first-party JSON responses use:

```ts
type Result<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; details?: unknown } };
```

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
Live event-bus updates, in-flight execution and resumption, and A2A `messageId`
retry deduplication remain deferred. The local harness uses the existing local
demo authentication and agent token; this contract adds no external credential
and does not authorize hosted execution, grants, or billing.

### Read endpoints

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

### MCP tool interface

Use official MCP SDK when exposing actual MCP tools. Keep business logic in `src/server/tools/` and reuse it in both first-party API and MCP adapter. First tools: `catalog_search`, `inventory_check`, `create_simulated_order`. Do not advertise custom REST as MCP.

### Agreement between A and B
A posts sample JSON per endpoint by Day 1 AM. B maintains centralized `src/lib/api-client.ts`; never hardcode response field names in components. If endpoints aren't implemented yet, B uses frozen fixtures *marked demo only*, then switches to API on availability.
