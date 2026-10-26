# Persisted local demo backend

All commerce is simulated. PostgreSQL owns prices, inventory, scoped consent,
orders, receipts, events, cases, interventions, and playbook review. API DTOs remain
the frozen types in `src/contracts/index.ts`.

## Setup and reset

Use Node 24. In an isolated demo Supabase database, apply migrations in filename
order, then `scripts/seed.sql`. Resetting that seed deletes all demo state.
Set these server-only environment variables before starting Next:

```
SUPABASE_URL=<isolated demo project URL>
SUPABASE_SERVICE_ROLE_KEY=<server credential>
AMBASSADORS_LOCAL_DEMO=true
AMBASSADORS_SESSION_SECRET=<random value of at least 32 characters>
```

The integrator supplies `.env.example` and the dependency lockfile. To reset an
isolated demo, set `AMBASSADORS_DEMO_DATABASE_URL` and run
`npm run seed -- --confirm-demo-reset`. Export the database URL into the process
environment; this Node script does not load `.env.local`. The command requires
`psql`, verifies the exact schema and Northline demo tenant before applying the
seed, and never prints credentials. Between full demo passes, clear this demo
site's browser storage to remove the prior campaign marker and saved run links.

Bind the demo server to loopback. Persona sessions deliberately operate only on
localhost/127.0.0.1 with explicit same-origin actions. This is a local mock identity
model, not hosted authentication. No external transport may create consent.
No database configuration means read-only fixtures (`X-Data-Mode: seeded`);
mutations return `NOT_CONFIGURED`. Configured reads never silently fall back.

## Developer B handoff

SHIP: all eight approved read endpoints and all seven mutation endpoints.
READY: `/api/v1/**`, plus the local session helper below.
RETURNS: frozen `Result<T>` envelopes. A needs-human order returns HTTP 202 and an
`OrderAttempt` containing `humanCase.failureCode`, with no completed receipt.
Completed orders return HTTP 200 with persisted `ActionReceipt`.
BLOCKED BY: hosted Supabase credentials and hosted identity. Developer B's local
UI integration includes budget guards and authoritative campaign-conflict
handling. The local browser checks cover saved offers and the sent-campaign flow.

First select a persona with `POST /api/v1/demo/session`, body
`{"persona":"maya"}` (or `jordan`, `priya`, `operator_demo`, `manager_demo`).
Send `Content-Type: application/json`, a matching `Origin`, and the returned
HttpOnly session cookie. Use `credentials: 'same-origin'` in browser fetches.
Body IDs must agree with the signed persona; they never grant permissions.

- Customer sessions can read their own customer/run and confirm their own orders.
- Operator/manager sessions can read customers, cases, playbooks, runs and metrics.
- Campaign preview/launch require staff. Preview every consented target before
  launch; the launch event links the actual persisted rankings.
- Read `/api/v1/campaigns/fall-edit/recommendations?customerId=maya` for the saved
  offer snapshot. Customers can read only their own sent campaign; staff can also
  read draft previews. Reads preserve the stored order, scores and timestamp and
  never re-rank. New previews persist the original explanation; legacy rows use
  saved factors and explicitly report missing explanations. Out-of-scope reads
  return `UNAUTHORIZED`; a missing in-scope snapshot returns `NOT_FOUND`.
- Only `operator_demo` resolves a case; only `manager_demo` reviews a playbook.
- Consent lasts 15 minutes and covers one customer/product/maximum total and one
  purchase run. A human case reserves that consent; resolution rechecks expiry,
  consent status, server price, budget and stock. A new request needs new consent.
- Repeating the same mutation/key returns the stored response. Changed requests
  using the same key return `CONFLICT`. Refresh `/runs/:id` after resolution to
  read the latest state; an idempotency replay preserves its original snapshot.
- Approval decision is `approve` or `reject`; evidence, resolution and review
  notes need at least 10 characters. Keys need 8–160 characters.

`scripts/verify-backend.mjs` is an executable request/response example for the
entire story, including role changes and negative authorization checks. Run it
only after resetting the isolated seed. `AMBASSADORS_DEMO_URL` defaults to
`http://127.0.0.1:3007`; `AMBASSADORS_SAMPLE_OUTPUT` optionally saves token-free
actual response samples. `src/server/backend-api-samples.json` records a verified
local execution, not hosted transactions.

## Verification

```
npm run typecheck
AMBASSADORS_TEST_DATABASE_URL=postgres://.../ambassadors_backend_test \
AMBASSADORS_PROTOCOL_TEST_DATABASE_URL=postgres://.../ambassadors_protocol_test \
AMBASSADORS_EXTENSION_TEST_DATABASE_URL=postgres://.../ambassadors_extension_test npm run test
npm run build
node scripts/verify-backend.mjs
```

The workflow suite only resets `ambassadors_backend_test` or
`ambassadors_audit_test`. The separate protocol persistence suite requires
`AMBASSADORS_PROTOCOL_TEST_DATABASE_URL` and only resets
`ambassadors_protocol_test`. The extension compatibility suite requires
`AMBASSADORS_EXTENSION_TEST_DATABASE_URL` and only seeds
`ambassadors_extension_test`; install `pgcrypto` in its `extensions` schema before
applying the app migrations to reproduce that layout. The test grants the
service role schema usage, matching its intended Supabase access. Set
`AMBASSADORS_PSQL` if `psql` is not on PATH.
Without a test database URL, database tests explicitly skip; unit tests alone do
not prove persistence. Apply all migrations and seed before the integration run.

The actual local verification used PostgreSQL 17.10, official PostgREST 16.5,
Supabase JS, and Next.js HTTP routes. `scripts/local-postgrest-proxy.mjs` only
adapts the `/rest/v1` URL prefix for this local stack; it fabricates no responses.
This proves local database persistence and HTTP behavior, not a hosted Supabase
deployment. B also verified the local browser purchase, operator, manager and
fresh-consent reuse journey. Independent production UI review confirmed saved
offers, the explicit purchase dialog, customer access boundaries, event metrics
and the approved playbook display.

`operatorMinutes` is persisted rounded-up database RPC elapsed time. Its trace
labels the measurement explicitly; it does not measure operator UI dwell time.
Dashboard counts are SQL aggregates over persisted workflow state and events.
`totalRequests` counts purchase runs, not raw HTTP traffic; `a2aRequests` counts
persisted completed recommendation exchanges, excluding refused requests.

## A2A and MCP

The official A2A SDK 1.3.0 serves A2A 1.0 JSON-RPC at `/api/a2a`; the SDK-serialized
Agent Card is available at `/.well-known/agent-card.json`. The only skill is
`recommend_and_prepare_cart`. It returns in-stock proposals under the delegated
budget, always requiring separate customer purchase approval. JSON-RPC, SSE,
customer-scoped task access and negative authorization paths have official SDK
client tests. Recommendation telemetry is persisted atomically; transport tasks
remain in memory and may disappear on restart. The card states this limitation.

The official MCP v2 split SDKs expose a stateless HTTP endpoint at `/api/mcp`
with `catalog_search`, `inventory_check`, and `create_simulated_order`.
Official-client tests cover revision `2026-07-28` and the legacy `2025-11-25`
handshake; the live smoke explicitly pins the modern revision.
The SDK handler negotiates protocol traffic, validates tool input, and delegates
commerce to the same canonical server functions as first-party purchases.
Tool failures use MCP error results; first-party `Result<T>` is not substituted
for the protocol envelope. This is a simulated catalog/commerce integration,
not a connection to a real retailer or payment service.

Both transports require an opaque demo bearer credential configured only on the
server with `AMBASSADORS_AGENT_TOKEN`, `AMBASSADORS_AGENT_CUSTOMER_ID` and an
explicit future ISO timestamp in `AMBASSADORS_AGENT_EXPIRES_AT`. Identity is
derived from that server mapping. Customer consent is rechecked before every
protocol operation. External transports cannot mint purchase consent, resolve
cases or approve playbooks. MCP purchases additionally require
`AMBASSADORS_AGENT_ALLOW_PURCHASES=true` and a separately issued one-use purchase
consent token. The default is recommendation/read scope. Hosted OAuth or identity
federation is not implemented by this demo credential model.

Run `node scripts/verify-a2a.mjs` and `node scripts/verify-mcp.mjs` against
`AMBASSADORS_DEMO_URL` (default `http://127.0.0.1:3008`), with the agent token in
the process environment. The MCP script's optional `--purchase` flag explicitly
selects the local mock customer, obtains purchase consent, and verifies a real
persisted simulated receipt plus replay and one-use checks. It is restricted to
local HTTP and never resets a database. Both scripts emit token-free summaries.

## Remaining boundaries

Hosted Supabase and hosted identity remain unconfigured. Local browser review
and local Postgres persistence do not establish hosted behavior. No model
fine-tuning is implemented. The patched Vitest 4.1.12 and
official split protocol SDKs are integrator-owned dependency changes; the merged
lockfile was independently installed and audited with zero findings.
