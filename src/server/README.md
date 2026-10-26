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

Bind the demo server to loopback. Persona sessions deliberately operate only on
localhost/127.0.0.1 with explicit same-origin actions. This is a local mock identity
model, not hosted authentication. No external transport may create consent.
No database configuration means read-only fixtures (`X-Data-Mode: seeded`);
mutations return `NOT_CONFIGURED`. Configured reads never silently fall back.

## Developer B handoff

SHIP: all seven frozen read endpoints and all seven mutation endpoints.
READY: `/api/v1/**`, plus the local session helper below.
RETURNS: frozen `Result<T>` envelopes. A needs-human order returns HTTP 202 and an
`OrderAttempt` containing `humanCase.failureCode`, with no completed receipt.
Completed orders return HTTP 200 with persisted `ActionReceipt`.
BLOCKED BY: hosted Supabase credentials and hosted identity; no Developer B chat
was available to message during this implementation.

First select a persona with `POST /api/v1/demo/session`, body
`{"persona":"maya"}` (or `jordan`, `priya`, `operator_demo`, `manager_demo`).
Send `Content-Type: application/json`, a matching `Origin`, and the returned
HttpOnly session cookie. Use `credentials: 'same-origin'` in browser fetches.
Body IDs must agree with the signed persona; they never grant permissions.

- Customer sessions can read their own customer/run and confirm their own orders.
- Operator/manager sessions can read customers, cases, playbooks, runs and metrics.
- Campaign preview/launch require staff. Preview every consented target before
  launch; the launch event links the actual persisted rankings.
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
AMBASSADORS_TEST_DATABASE_URL=postgres://.../ambassadors_backend_test npm run test
npm run build
node scripts/verify-backend.mjs
```

The database test suite refuses to reset any database not named
`ambassadors_backend_test`. Set `AMBASSADORS_PSQL` if `psql` is not on PATH.
Without a test database URL, database tests explicitly skip; unit tests alone do
not prove persistence. Apply all migrations and seed before the integration run.

The actual local verification used PostgreSQL 17.10, official PostgREST 16.5,
Supabase JS, and Next.js HTTP routes. `scripts/local-postgrest-proxy.mjs` only
adapts the `/rest/v1` URL prefix for this local stack; it fabricates no responses.
This proves local database persistence and HTTP behavior, not a hosted Supabase
deployment or Developer B's browser journey.

`operatorMinutes` is persisted rounded-up database RPC elapsed time. Its trace
labels the measurement explicitly; it does not measure operator UI dwell time.
Dashboard counts are SQL aggregates over persisted workflow state and events.

## Deferred / integrator work

A2A and MCP adapters are deferred. No protocol compliance or fine-tuning is
claimed. Add official SDK dependencies and interoperability tests before exposing
those transports. Hosted authentication must replace local persona sessions.

The starter `npm run seed` remains an integrator-owned placeholder; apply
`scripts/seed.sql` directly. The starter references a missing `.env.example`.
No package/config/contracts/frontend files were changed for these gaps.

The declared Vitest 3 dependency resolves to 3.2.7. A current npm audit reports
development-tool advisories in Vitest/tinypool/@vitest/mocker, including critical
severity, with a proposed major Vitest upgrade. This needs integrator review of
package.json and the lockfile; production application dependencies were not
flagged in that audit.
