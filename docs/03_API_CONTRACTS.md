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
`Authorization: Bearer <token>`. Return the opaque token on issue and replay the
exact original response for the same idempotency key; any idempotency receipt
containing that response must also be RLS-protected and service-role-only. Never
put the token in logs. Reusing a key for a changed request returns `CONFLICT`.

Check the delegation's digest, owner, expiry, revocation state, tenant and scope
on every hosted A2A/MCP request. `allowPurchases: true` only permits invoking the
purchase capability; each purchase still requires separate fresh product-scoped
customer consent and the existing customer budget/atomic commerce checks. Add no
delegation budget field. In local mode, retain the existing environment-configured
demo agent token for regression compatibility; hosted protocols must use persisted
delegations.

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
