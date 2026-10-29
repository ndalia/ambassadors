# Persisted demo backend and hosted authentication

All commerce is simulated. PostgreSQL owns prices, inventory, scoped consent,
orders, receipts, events, cases, interventions, and playbook review. API DTOs remain
the frozen types in `src/contracts/index.ts`.

## Prepared local demo (2026-10-28)

Run `PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo` from this repository.
The launcher uses the installed local PostgreSQL service on port 54329 and
PostgREST binary, initializes only `ambassadors_demo_20261028`, and serves the app
at `http://127.0.0.1:3000`. Generated credentials stay in the process environment;
no hosted keys, email service, model API, or Vercel account is required.
The minimal local `auth` tables satisfy migration foreign keys; persona sessions
remain the explicitly simulated local identity mode, not hosted Supabase Auth.

Use `npm run demo -- --reset-only` under Node 24 to reset this dedicated database
while the app runs, then clear browser site storage before another walkthrough.
Plain startup preserves database state. See `docs/09_LOCAL_SETUP.md` for details.

Two complete HTTP rehearsals passed against real local PostgreSQL on 2026-10-28,
with a reset between runs. Each verified distinct campaign rankings, persisted
launch, customer boundaries, one-time consent issuance, server-owned pricing,
the denim stock exception, operator fulfillment, separate manager approval,
fresh-consent automatic playbook reuse, and idempotent order replay. Each ended
with two orders, two action receipts, one case, sixteen events, and metrics of
two completed outcomes and one automated playbook reuse. A final reset prepared
the browser demo. Startup/reset safety tests also passed (8 tests in 2 files).
The local service uses Webpack to avoid the restricted environment's Turbopack
CSS worker issue. Hosting, real payments, SMS delivery, and model training are
outside this local verification.

The customer-agent task routes are also executable against this local stack:
bootstrap an owned agent, create `prepare_recommendations`, and advance versions
0 and 1 to persist the version-2 `proposals_ready` checkpoint. This is a
deterministic recommendation workflow using profile, consent, catalog and stock;
no language model is invoked. `GET /api/v1/customer-agent/tasks/:id/outreach`
returns a personalized SMS **draft** derived from that persisted proposal, with
its rationale, task/version provenance and `delivery.state='not_configured'`.
It rejects stale brain revisions, withdrawn profile consent, changed price or
unavailable stock. It never calls a messaging provider.

`node scripts/verify-customer-outreach.mjs` verifies all three customer-owned
workflows and their distinct drafts, plus premature/unauthenticated/foreign-task
rejections. It creates recommendation tasks but does not reset commerce or send
SMS. The 2026-10-28 local run passed: Maya received a Wide Leg Denim draft,
Jordan a Heavyweight Hoodie draft, and Priya a Satin Midi Dress draft.

## Setup and reset

Use Node 24. In an isolated demo Supabase database, apply migrations in filename
order, then `scripts/seed.sql`. Local persona mode is a mock identity model.
Set these server-only variables before starting Next:

```
SUPABASE_URL=<isolated demo project URL>
SUPABASE_SERVICE_ROLE_KEY=<server credential>
AMBASSADORS_AUTH_MODE=local
AMBASSADORS_LOCAL_DEMO=true
AMBASSADORS_SESSION_SECRET=<random value of at least 32 characters>
```

Hosted Supabase Auth mode is available for backend integration. Configure it on
the server only; do not expose these values through `NEXT_PUBLIC_*` variables:

```
AMBASSADORS_AUTH_MODE=supabase
AMBASSADORS_APP_ORIGIN=<fixed HTTPS app origin; HTTP is allowed on loopback for development>
SUPABASE_URL=<canonical Supabase project URL>
SUPABASE_PUBLISHABLE_KEY=<Supabase publishable key>
SUPABASE_SERVICE_ROLE_KEY=<server credential>
AMBASSADORS_LOCAL_DEMO=false
```

The login API accepts Supabase email/password credentials at
`POST /api/v1/auth/login` with `{"email":"...","password":"..."}`.
`GET /api/v1/auth/session` returns the current session DTO;
`POST /api/v1/auth/refresh` refreshes it and `POST /api/v1/auth/logout` signs
out. Access and refresh cookies are HttpOnly, SameSite=Strict, scoped to
`/api/v1`, and Secure when the app origin uses HTTPS. Mutations require the
configured exact app origin. Each hosted first-party request verifies the access
token with Supabase Auth (`getUser` and `getClaims`), then checks that its live
`auth.sessions` row maps through an enabled `auth_bindings` row. Roles and
customer IDs come from the fixed server-owned binding, not caller or user
metadata.

Only five fixed fictional demo users are provisioned: Maya, Jordan, Priya,
`operator_demo`, and `manager_demo`. They are demo identities, not real people.
Provision them only in the newly selected isolated Ambassadors project. Set
`AMBASSADORS_AUTH_ALLOWED_PROJECT_REF`, `SUPABASE_URL`, and
`SUPABASE_SERVICE_ROLE_KEY`; set `AMBASSADORS_AUTH_CREDENTIALS_FILE` to an
absolute path outside the repository. Then run:

```
node scripts/provision-hosted-auth.mjs --confirm-project-ref <exact-project-ref>
```

The provisioner requires the confirmation, allowlist, and canonical Supabase
URL to name the same project. It refuses partial or reassigned bindings and
writes passwords to the private mode-600 credentials file; it does not print
email addresses or passwords. The HTTP verifiers accept that file through
`AMBASSADORS_AUTH_CREDENTIALS_FILE` or `AMBASSADORS_HOSTED_USERS_FILE`.

The browser UI does not yet implement hosted login. Use the API routes or the
hosted verification scripts for backend checks.

The integrator supplies `.env.example` and the dependency lockfile. To reset an
isolated demo, set `AMBASSADORS_DEMO_DATABASE_URL` and run
`npm run seed -- --confirm-demo-reset`. Export the database URL into the process
environment; this Node script does not load `.env.local`. The command requires
`psql`, verifies the exact schema and Northline demo tenant before applying the
seed, and never prints credentials. The seed preserves `auth_bindings` while
resetting commerce and protocol state, including persisted agent delegations;
Supabase Auth users remain in place. Keep the private credentials file when
resetting so the same five identities continue to work. Between full browser
demo passes, clear this demo site's browser storage to remove the prior campaign
marker and saved run links.

Bind local persona mode to loopback. Persona sessions deliberately operate only
on localhost/127.0.0.1 with explicit same-origin actions. This local mock identity
mode is separate from hosted Supabase Auth. No external transport may create consent.
In local mode, no database configuration means read-only fixtures
(`X-Data-Mode: seeded`); mutations return `NOT_CONFIGURED`. Explicit Supabase
auth mode without its database returns `NOT_CONFIGURED` even for reads.
Configured reads never silently fall back.

## Developer B handoff

SHIP: all eight approved read endpoints and all seven mutation endpoints.
READY: `/api/v1/**`, plus the local session helper below.
RETURNS: frozen `Result<T>` envelopes. A needs-human order returns HTTP 202 and an
`OrderAttempt` containing `humanCase.failureCode`, with no completed receipt.
Completed orders return HTTP 200 with persisted `ActionReceipt`.
LOCAL UI: budget guards, authoritative campaign-conflict handling, saved offers
and the sent-campaign flow have local browser coverage. A customer-facing hosted
login screen is not implemented. The backend has passed two complete journeys
using real Supabase Auth and the isolated hosted Ambassadors database, plus
official A2A/MCP client verification; see the hosted evidence below.

First select a persona with `POST /api/v1/demo/session`, body
`{"persona":"maya"}` (or `jordan`, `priya`, `operator_demo`, `manager_demo`).
Send `Content-Type: application/json`, a matching `Origin`, and the returned
HttpOnly session cookie. Use `credentials: 'same-origin'` in browser fetches.
This route is local-demo mode only. Body IDs must agree with the signed persona;
they never grant permissions. Hosted mode uses the Supabase Auth endpoints above.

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
- Except for one-time credential issuance, repeating the same mutation/key
  returns the stored response. Changed requests using the same key return
  `CONFLICT`. Ended memory consent can redact/invalidate old content-bearing
  outcomes or return `CONSENT_REQUIRED`. Refresh `/runs/:id` after resolution to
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
AMBASSADORS_EXTENSION_TEST_DATABASE_URL=postgres://.../ambassadors_extension_test \
AMBASSADORS_AUTH_TEST_DATABASE_URL=postgres://.../ambassadors_auth_test \
AMBASSADORS_DELEGATION_TEST_DATABASE_URL=postgres://.../ambassadors_delegation_test npm run test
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
service role schema usage, matching its intended Supabase access. Hosted Auth
and delegation persistence tests require `AMBASSADORS_AUTH_TEST_DATABASE_URL`
and `AMBASSADORS_DELEGATION_TEST_DATABASE_URL`, respectively; they only reset
`ambassadors_auth_test` and `ambassadors_delegation_test`. For local SQL
permission tests, `scripts/prepare-local-auth-fixture.sql` creates minimal
`auth.users` and `auth.sessions` tables only in its exact test-database allowlist.
That fixture is not Supabase Auth and does not verify real login. Set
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

## Hosted backend verification

This section records the earlier merged baseline. It predates the new
customer-agent/memory/task slice and one-time credential replay policy. The
new slice is **locally tested only**; its migrations and updated hosted harness
expectations have not been applied or verified on the hosted project. See the
[first-slice design coverage and local evidence](./CUSTOMER_AGENT_SLICE.md).

Hosted baseline status is **PASSED** for two complete commerce journeys and official
A2A/MCP client checks against `ambassadors-demo` (`swvvnbnatmxuzfptufkc`,
`us-east-1`, Free). No paid plan was created. The production Next.js API
process used `http://127.0.0.1:3012`; Supabase Auth and PostgreSQL were hosted.
This does not establish a public hosted API deployment.

Local gates also passed: `npm run typecheck`, all 135 tests in 22 files with
five isolated PostgreSQL test databases and no skips, and the default
`npm run build`. The grant persistence suite includes a concurrent revoke/order
test: an in-flight purchase commits before the waiting revocation, then a new
request is denied without changing stock. Local Auth SQL fixtures remain
separate from the real hosted Auth evidence below.

The five fictional identities completed real password login, session lookup,
refresh and logout. Both access-cookie and refresh-cookie replay after logout
were rejected. Each commerce pass verified distinct saved recommendations,
campaign launch, scoped consent, server prices, the denim stock exception,
operator resolution, separate manager approval, fresh-consent playbook reuse,
idempotency and persisted metrics. Reset between passes preserved Auth bindings.

Two consecutive official-client passes verified A2A 1.0 and MCP revision `2026-07-28`, read-only
purchase denial, customer-owned grant revocation, a $32 simulated purchase,
identical receipt replay, changed-request conflict and consumed-consent denial.
The final audit found five enabled bindings, zero Auth sessions and zero active
grants. All ten issued test grants were revoked. All 18 public tables have RLS and
deny direct browser-role data access; all 24 workflow RPCs are service-only.

Current persisted receipts include `c9db90ac-7e6b-4f59-8027-5c82bd205c56` (operator
denim fulfillment), `db0069d9-8619-41ee-8793-8abca462eb1f` (automatic approved
playbook reuse), and `fd0e722c-67a8-49ab-93fc-833d0479e1c6` (latest MCP tee purchase).
The [sanitized evidence](./hosted-verification-20261026.json) records both passes,
protocol checks, trace IDs, metrics and the independent database audit. Pass-one
receipts were removed by the documented reset; the evidence labels that history.
Protocol verification and retries leave five simulated completed orders in the
final snapshot, with matching receipts, no negative stock and no receipt/run
mismatches. A2A recommendation exchanges and their events are also retained.

After the isolated project is prepared and provisioned, run
`node scripts/verify-hosted-backend.mjs` with
`AMBASSADORS_EXPECTED_PROJECT_REF`, `AMBASSADORS_APP_ORIGIN`,
`AMBASSADORS_DEMO_URL` (must exactly match the app origin), and the private
credentials file configured through `AMBASSADORS_HOSTED_USERS_FILE` or
`AMBASSADORS_AUTH_CREDENTIALS_FILE`. The verifier exercises real Auth cookies,
principal bindings, customer/staff boundaries and the persisted purchase,
operator, approval and metrics story. It requires a pristine commerce seed and
never resets data; seed/reset only the selected isolated project between full
passes, while preserving the Auth users, bindings and credentials file. Optional
`AMBASSADORS_HOSTED_EVIDENCE_OUTPUT` writes a token-free evidence summary.

`node scripts/verify-hosted-agents.mjs` checks the hosted delegation and
protocol path using the same project ref and private credentials file. It also
does not reset the database. Keep verifier evidence separate from local test or
fixture results.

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

In hosted Supabase Auth mode, a customer issues an agent delegation with
`POST /api/v1/agent-delegations` using
`{"expiresInSeconds":600,"allowPurchases":false,"idempotencyKey":"grant-maya-demo-001"}`.
Lifetime must be 60–3600 seconds; purchase permission defaults to false. The
response contains a bearer token, which must be protected like a credential.
The customer can revoke the delegation with
`POST /api/v1/agent-delegations/:id/revoke` and an idempotency key. Hosted A2A
and MCP resolve only these persisted, expiring grants and ignore the local demo
token environment variables. Even a purchase-enabled delegation still needs a
separate customer-issued, one-use product consent token. External agents cannot
mint product consent, resolve cases or approve playbooks.

The current source delivers delegation and purchase-consent credentials only
once. Their first successful DTOs are unchanged; identical issuance retries
return `CONFLICT` with `details.reason='CREDENTIAL_ALREADY_ISSUED'` and a
non-secret receipt. A fresh explicit confirmation/key is needed to issue again.
Ordinary order replay remains unchanged. The local migration scrubs old nested
credential fields and guards all receipt writes; the historical hosted
instance retains its previous behavior until a separately approved rollout.

Local demo mode uses the server-configured `AMBASSADORS_AGENT_TOKEN`,
`AMBASSADORS_AGENT_CUSTOMER_ID` and future ISO timestamp in
`AMBASSADORS_AGENT_EXPIRES_AT`; local MCP purchases also require
`AMBASSADORS_AGENT_ALLOW_PURCHASES=true` and separate one-use purchase consent.
This local bearer mapping does not provide hosted identity or persistent grant
revocation.

Run `node scripts/verify-a2a.mjs` and `node scripts/verify-mcp.mjs` against
`AMBASSADORS_DEMO_URL` (default `http://127.0.0.1:3008`), with the agent token in
the process environment. The MCP script's optional `--purchase` flag explicitly
selects the local mock customer, obtains purchase consent, and verifies a real
persisted simulated receipt plus replay and one-use checks. It is restricted to
local HTTP and never resets a database. Both scripts emit token-free summaries.

## Remaining boundaries

Hosted Auth and protocol verification used a local API process connected to the
hosted database. A public API deployment and hosted login UI remain outside
this verification. A2A transport tasks remain in memory. Supabase's security
advisor reports leaked-password protection disabled; that feature requires
[Pro or above](https://supabase.com/docs/guides/auth/password-security), so it is
unavailable on the chosen Free plan. The fictional demo accounts use generated
random passwords. No model fine-tuning is implemented. The patched Vitest 4.1.12 and
official split protocol SDKs are integrator-owned dependency changes; the merged
lockfile was independently installed and audited with zero findings.
