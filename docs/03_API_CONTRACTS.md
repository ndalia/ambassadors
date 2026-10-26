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
