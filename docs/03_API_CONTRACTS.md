# 03 — Frozen API contracts (integrator-owned)

The canonical TypeScript definitions live in `src/contracts/index.ts`. A returns the specified shapes. B builds strictly against them. Both devs may request a change but cannot modify contracts unilaterally.

All first-party JSON responses use:

```ts
type Result<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; details?: unknown } };
```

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

All prices are read server-side from the catalog. Never accept client-supplied prices, arbitrary user role strings, unverified business permissions, or caller-supplied agent principal. `authorizationToken` is **demo-issued**, scoped, expiring consent for simulated purchases—not a production token model. The new `POST /api/v1/consents` route should mint this token **only as an explicit user-confirmation action in the local mock persona session**, scoped to a customer, product, maximum approved amount and expiry. Never let an external agent mint it for arbitrary customer IDs. Use authenticated server session or fixed seeded roles to derive `operatorId`/`approverId` in a real implementation; demo strings must be allowlisted and server-validated.

### Status / error codes
`NOT_CONFIGURED`, `NOT_FOUND`, `INVALID_INPUT`, `UNAUTHORIZED`, `CONSENT_REQUIRED`, `INSUFFICIENT_STOCK`, `STORE_FULFILLMENT_RULE_MISSING`, `APPROVAL_REQUIRED`, `CONFLICT`, `IDEMPOTENCY_REPLAY`, `INTERNAL_ERROR`.

### A2A protocol (separate from first-party JSON API)

- `GET /.well-known/agent-card.json` returns official A2A Agent Card schema.
- A2A server uses the official `@a2a-js/sdk` and a supported transport, e.g. `/api/a2a` (do not represent this as a custom first-party `Result<T>` endpoint).
- Sample skill: `recommend_and_prepare_cart` with customer-delegated preferences and budget; returns options and proposed mock purchase requiring approval.
- Agent identity is derived from authenticated transport; unauthorized requests cannot access customer history or place orders.

### MCP tool interface

Use official MCP SDK when exposing actual MCP tools. Keep business logic in `src/server/tools/` and reuse it in both first-party API and MCP adapter. First tools: `catalog_search`, `inventory_check`, `create_simulated_order`. Do not advertise custom REST as MCP.

### Agreement between A and B
A posts sample JSON per endpoint by Day 1 AM. B maintains centralized `src/lib/api-client.ts`; never hardcode response field names in components. If endpoints aren't implemented yet, B uses frozen fixtures *marked demo only*, then switches to API on availability.
