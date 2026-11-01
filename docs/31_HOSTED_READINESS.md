# Ambassadors hosted readiness — source assessment

**Historical assessment.** The C52 invited hosted release implements the compatibility work identified here. See [the current hosted runbook](33_HOSTED_MVP.md) for the deployed scope and verification. The source inventory below describes its inspected C49–C51 baseline, not the current deployment.

**Inspected 2026-11-01; merged C49 baseline `c25025f` (PR #98).** Read-only source assessment. No deployment, cloud query/mutation, provider call, credential-value inspection, or retained database access was performed. Line numbers identify the inspected baseline and may move in later increments. The detailed source-line inventory below retains its C49 inspection baseline. C50 subsequently merged in PR #99 (`fc9c9dc`), adding the guarded `local-relationship-knowledge.sql` installer (34 runtime installers total) and local-only staff knowledge routes/service. C51 adds `local-relationship-execution.sql` (35 runtime installers total), local-only Manager grants and an internal draft worker using the same loopback transport. These releases do not remove the hosted compatibility gates below.

## Decision

The current Dew Edit relationship workspace cannot become a usable hosted version merely by setting Supabase environment variables and deploying Next.js. Hosted authentication and an older managed commerce/customer-agent backend exist. The presentation UI, separate storefront session, most operational modules, and the complete C48/C49 observer/planner pipeline have explicit local-only dependencies.

The smallest credible hosted milestone is an **invited, single-tenant, fictional/simulated pilot**, with a named compatibility migration and route/UI/worker pass. Real merchant onboarding, multi-tenant authorization, real payments, and production messaging are separate scopes. Removing the existing local guards would expose demo identity assumptions rather than solve compatibility.

## Existing hosted foundations versus current demo pipeline

| Area | What exists in source | Boundary / proof |
|---|---|---|
| Hosted authentication | `supabase` auth mode, fixed HTTPS origin (HTTP permitted only for loopback development), Auth `getUser` + verified claims, durable session/binding lookup, password login, refresh, logout, HTTP-only cookies. | `src/server/auth.ts:25`, `src/server/auth.ts:102`; `src/server/hosted-auth.ts:54`, `:114`, `:142`, `:182`, `:195`, `:232`, `:263`. This is an API foundation, not a hosted workspace login UI. |
| Managed persistence | Fourteen SQL migration files cover initial data, canonical simulated commerce, operator learning, campaign launches, telemetry, fixed hosted auth/delegation bindings, customer-owned memory/tasks, credential receipts, and A2A checkpoints. | `supabase/migrations/`; hosted binding definition `20261026205229_hosted_auth_bindings.sql:1`; customer memory/tasks `20261027003506_customer_agent_memory_tasks.sql:16`. Do not infer that newer local schemas are installed by these migrations. |
| Canonical first-party backend | `handle` resolves hosted principals in Supabase mode and requires configured persistence; customer-agent tasks/memory use the authenticated customer principal. | `src/server/http.ts:42`; `src/server/agents/customer-agent-http.ts:23`; `src/server/agents/customer-agent.ts:133`. Core receipt-backed commerce remains simulated. |
| External-agent authority | Hosted bearer credentials are resolved by persisted delegation hash, distinct from browser Auth; A2A has a separately enabled migration/cutover gate. | `src/server/policies/external-agent.ts:15`, `:50`, `:60`; `src/app/api/mcp/route.ts:12`; `src/app/api/a2a/route.ts:7`. Fixed to Northline and the three original customers; this is not an externally onboarded-agent platform. |
| Historical hosted verification | README explicitly describes production Next APIs run **locally** against hosted Supabase Auth/Postgres and five fictional identities. | `README.md:5`; `scripts/verify-hosted-backend.mjs:21`; `scripts/verify-hosted-agents.mjs:487`. No public API deployment or login UI was verified by that evidence. This assessment did not rerun it. |
| C48/C49 evidence | Durable observer/planner SQL, ownership/fencing, source-bound proposals, bounded model accounting, SDK tests, disposable SQL rehearsals, and a narrowly bounded actual-provider check exist. | `scripts/local-relationship-objectives.sql`; `scripts/local-relationship-planning.sql`; `tests/server/relationship-planning-live.test.ts:39` explicitly states its actual-processor/SDK/disposable-SQL proof is **not Next authentication or customer contact proof**. None of these establishes hosted compatibility. |

## Concrete blockers and compatibility work

### H1 — Managed schema and dependency closure

The launcher applies managed migrations, then separately installs operational SQL from `scripts/`. See `scripts/start-local-demo.mjs:127`, `:134`, `:171`, `:187`, `:188`. The local bootstrap even supplies minimal `auth.users`/`auth.sessions` fixture tables, explicitly not hosted Auth (`:128`). That bootstrap is not a hosted installation procedure.

Examples of deployment guards:

- `scripts/local-workflow-jobs.sql:4`: exact `ambassadors_demo_20261028`, loopback, port 54329.
- `scripts/local-skincare.sql:4`: exact `ambassadors_skincare_demo`, loopback, port 54329.
- `scripts/local-relationship-objectives.sql:4` and `scripts/local-relationship-planning.sql:4`: explicit demo/disposable database allowlists and loopback restrictions.
- `scripts/local-customer-context.sql:3`: fixed local database name.

Installing only the two relationship SQL files is insufficient. C48's brain and candidate policy depend on `ambassadors_local_context.profiles`, `ambassadors_local_merchant.facts`/delays, `ambassadors_local_recovery.cases`/offers, `ambassadors_local_workflows.rules`, managed customer-agent records, canonical orders/receipts, and approved playbooks (`scripts/local-relationship-objectives.sql:61`, `:122`). C49 builds and fingerprints a candidate/evidence bundle over that brain (`scripts/local-relationship-planning.sql:52`, `:85`). Missing dependency schemas can break reads or SQL installation before any model work.

**Concrete change:** define a hosted compatibility ADR; port the selected dependency closure into versioned, non-destructive managed migrations. Keep the existing demo installers and their reset guards intact. Replace installation-time demo seeding with an explicit fictional-tenant provisioning command. Preserve unique idempotency indexes, append-only receipts/audit, lock order, ACLs, source revisions, and budget semantics during the port.

**Required tests:** (1) clean disposable Supabase-compatible migration installation with no local installer calls; (2) upgrade from the exact managed baseline with populated orders/receipts/active objectives/attempts and unchanged fingerprints; (3) reinstall/no backfill/no duplicate follow-ups; (4) rollback/failed migration leaves no partial feature; (5) schema/RPC/ACL readiness fails closed before enabling the feature; (6) local apparel/skincare resets remain isolated and reproducible.

### H2 — Authentication, principals, tenancy, and staff proxy

The current hosted mapping intentionally permits five fixed fictional actors: Maya, Jordan, Priya, Operator, Manager (`src/server/hosted-auth.ts:41`, `:129`; managed auth migration `:13`). `Principal.orgId` is the literal `northline` (`src/server/auth.ts:7`), database reads use global `ORG_ID='northline'` (`src/server/db.ts:6`; `src/server/repositories/reads.ts:123`), and hosted external-agent resolution accepts the same three customer IDs (`src/server/policies/external-agent.ts:25`). The nine additional Dew Edit customer identities, including the second VIP, cannot currently be provisioned through that fixed hosted mapping.

C48 checks both local mode and fixed staff actor IDs before access (`src/server/agents/relationship-objective.ts:30`); its SQL repeats fixed org/staff checks (`scripts/local-relationship-objectives.sql:213`, `:241`). C49's mode transition is Manager-only and similarly fixed (`scripts/local-relationship-planning.sql:128`). These are compatibility gates, not production authorization abstractions.

The older trusted staff adapter deserves an explicit privacy decision during a hosted port: it constructs a customer principal from a staff-selected customer (`src/server/agents/staff-agent.ts:17`), and GET `brain` calls `brainView` (`:35`), which includes consented customer-agent memories (`src/server/agents/customer-agent-http.ts:59`). Its route accepts ordinary authenticated staff (`src/app/api/v1/customers/[id]/agent/[...path]/route.ts:7`). The existing contract explicitly calls this a trusted staff adapter (`docs/03_API_CONTRACTS.md:367`), so this is not a newly alleged contract violation. **Do not use that adapter as the hosted staff relationship brain by accident:** C48 deliberately excludes the separate customer-private memory store. Audit and preserve that distinction.

**Concrete change:** for an invited single-tenant pilot, retain one tenant and server-owned role bindings but explicitly extend the supported customer/staff identity mapping. Keep role selection out of hosted client authority. Add a hosted staff relationship adapter using current principal bindings rather than demo actor literals; keep customer-private memory access as a separate, explicitly authorized capability. If multi-tenancy is required later, replace `ORG_ID` and fixed actor constraints throughout services/RPCs—not just in Auth.

**Required tests:** active/revoked/expired hosted sessions, disabled bindings, forged actor/customer/org, removed membership, role changed during command/replay, second VIP login, per-customer storefront ownership, staff-private-memory exclusion with denied table privileges/canary values, and two-tenant isolation if that scope is claimed. Include cross-tenant references to orders, cases, notes, proposals, plans, receipts and provider budgets.

### H3 — Workspace and customer-facing UI cannot authenticate hosted users today

The workspace always wraps pages in `DemoSessionProvider` and renders the demo role picker (`src/app/(workspace)/layout.tsx:7`). That provider automatically selects Operator on mount and switches roles through `selectDemoPersona` (`src/components/DemoSessionProvider.tsx:38`, `:84`, `:97`). Hosted Auth APIs exist, but the workspace does not bootstrap or refresh them. A public hosted build would try to create a loopback-only persona and fail.

The storefront is a separate blocker: `resolvePortalPrincipal` calls `assertLocalDemo` (`src/server/portal.ts:16`), and portal sessions are derived from local customer selection (`:8`). Client requests use `/api/portal` (`src/lib/client/portal-api.ts:5`, `:15`), while hosted cookies are scoped to `/api/v1` (`src/server/hosted-auth.ts:263`). Merely accepting a public host in the portal would retain URL/customer-selection impersonation semantics.

**Concrete change:** add a non-secret auth-mode bootstrap and a hosted session provider using existing login/session/refresh/logout APIs; show the server-bound role rather than a role-changing picker. Keep demo UI behavior behind local mode. Add an authenticated customer storefront adapter under `/api/v1` (compatible with existing cookie scope), deriving customer identity from the hosted principal and rejecting mismatched route customer IDs. Keep local `/api/portal` selection unchanged unless a separately reviewed cookie/contract migration is chosen.

**Required tests:** real built-Next HTTPS/proxy-compatible login, browser refresh, cookie rotation, logout/revocation, expired session during an uncertain mutation, mode-journal replay across reload/role changes, unauthorized deep links, customer A opening customer B's shop, browser back/forward, mobile widths, and no demo persona POSTs in hosted mode. Existing mounted demo tests are not this proof.

### H4 — Worker transport, supervision, and credential lifecycle

Both worker processes reject hosted configuration. `scripts/relationship-agent-worker.mjs:5` requires HTTP loopback, local auth/demo flags and its private token; `scripts/workflow-worker.mjs:11` does likewise. Server worker guards enforce loopback-origin/forwarding constraints (`src/server/worker-auth.ts:11`; relationship guard `src/server/agents/relationship-objective.ts:89`). C49 additionally requires local mode before it claims an attempt (`src/server/agents/relationship-planning.ts:15`). HTTPS public/hosted origins cannot pass these gates.

The local launcher generates new browser, agent, service and worker credentials in one process environment and starts PostgREST, a local path proxy, Next, and children (`scripts/start-local-demo.mjs:217`, `:224`, `:232`). It supervises workflow-worker restarts with bounded backoff (`:60`), while the relationship worker is launched via generic child handling (`:235`, generic `:46`): a nonzero child exit stops the local stack; a zero exit does not restart that worker. This is suitable local process ownership, not an always-running hosted supervisor.

**Concrete change:** preserve the due-query/lease/fence domain logic, but introduce an explicitly hosted worker transport with a fixed HTTPS origin, separately scoped credential (or platform identity), trusted-proxy policy, and no dependency on browser cookies. Deploy it under a real supervisor or a bounded scheduled one-shot dispatcher. Define key IDs/rotation/drain behavior for rolling web/worker releases; keep service-role and provider secrets server-side. Use distinct worker credentials for observation/planning versus messaging where their authority differs.

**Required tests:** actual hosted HTTP request normalization (including empty POST streams), spoofed forwarding headers, missing/wrong/rotated credentials rejected before SQL/provider I/O, old/new workers during rotation, crash/restart and missed-wake catch-up, concurrent dispatchers, process shutdown during count/generate, saved-response reconciliation after request loss, unknown outcome requiring attention, and no duplicate messages/purchases. Measure function/container execution limits against count 3s + generation 8s + database reconciliation; a local mocked HTTP server proves neither platform timeout behavior nor hosted Auth.

### H5 — Service-only storage, provider configuration and operational readiness

Private relationship tables have RLS and explicit service-only grants, with public/authenticated roles revoked (`scripts/local-relationship-objectives.sql:10`, `:44`; planner `scripts/local-relationship-planning.sql:9`, `:30`). This is a useful base. The service role can access all rows; tenant/customer/staff scoping must therefore remain enforced in the server/RPC boundary. The browser must not receive service-role or provider keys. `src/server/db.ts:4` guards browser use and caches one service client (`:11`), so runtime key rotation currently implies a process restart.

The C49 provider helper is already host-independent at its HTTP boundary: pinned model, official API base URL, no retries, count/generation time bounds, no stored conversation (`src/server/agents/relationship-planning-model.ts:78`, `:84`, `:94`). Its enabling policy is local-only; do not treat a configured API key as permission to enable hosted planning. A hosted port still needs tenant-scoped feature approvals, durable per-objective budgets, provider usage reconciliation, and secret lifecycle tests.

Telegram is explicitly local-only at transport/contact/ingress boundaries (`src/server/notifications/local-outreach-telegram.ts:170`; `telegram-contacts.ts:20`; `recovery-offer-telegram.ts:95`). The local poller and shared fictional-chat provisioning are not hosted customer onboarding. Photo sending reads allowlisted assets from `process.cwd()/public` (`src/server/notifications/telegram-photo.ts:23`); a deployment artifact must include these files or use approved public HTTPS assets. No object-storage-backed uploads are implemented by that helper.

`/api/health` only checks the Northline organization row (`src/app/api/health/route.ts:4`); it can return 200 while relationship RPCs, dependency schemas, worker auth, or provider configuration are missing. No route-wide application rate-limit implementation was found in this source inspection. Auth/provider front-door limits may exist externally, but no cloud configuration was inspected and none is assumed.

**Concrete change:** add feature-specific readiness (schema/version/RPC/grants plus worker progress separately from enablement), hosted secret configuration validation, and application-level limits for hosted login/agent/delegation/integration/model entry points. Do not make provider calls from readiness probes. For the first hosted pilot, leave all outbound messaging disabled unless a separate verified contact/onboarding path and private-worker deployment are included.

**Required tests:** anonymous and authenticated browser roles cannot read/write private schemas or invoke privileged RPCs; fresh and upgraded migrations preserve these ACLs; key material absent from JS bundles/JSON/logs; missing or rotated service/provider keys fail closed; model budget cannot be raised by browser or integration payload; readiness detects a missing relationship function; packaged production artifact includes every product photo; accepted-message evidence is distinguished from delivery/read status.

## Runtime/module compatibility inventory

These are the current local-only operational families to include or explicitly disable in a hosted release. Some modules have direct TypeScript gates; others call RPCs installed only by guarded local scripts. Route patterns identify the compatibility surface, not a claim that every listed GET has an identical guard. Paths in the proof column below are relative to `src/server/`.

| Family / route surface | Concrete local dependency proof |
|---|---|
| Customer context, effective previews and feedback: `/api/v1/customers/:id/context`, `/recommendation-preview`, `/recommendation-feedback`; related portal reads | `agents/customer-context.ts:56` conditionally selects the richer local context/history; `agents/recommendation-preview.ts:30`; `agents/recommendation-feedback.ts:21`. Hosted fallback can otherwise lose recent-purchase/feedback/merchant parity. |
| Customer/staff task model reasoning and Telegram outreach: `/api/v1/customer-agent/tasks/*/reasoning`, `/outreach/telegram/*`, `/customers/:id/agent/*` | `agents/task-reasoning.ts:95` uses `ambassadors_local_reasoning_*`; `agents/staff-agent.ts:28` local audit; `notifications/local-outreach-http.ts:5`; local contact/outreach installers. |
| Campaign previews/recording, queued campaigns and experiences: `/campaigns/*`, `/queued-campaigns/*`, `/customer-experiences/*` | `queued-campaigns.ts:22`; `customer-experiences.ts:38`; `local-queued-campaigns.sql:4`; canonical launch migrations alone do not provide the newer queue. |
| Workflow settings, proposal approval/activation, durable jobs and automation review: `/workflows/*`, `/workflow-jobs/*`, `/automation-reviews/*` | `workflow-jobs.ts:25`; `workflows.ts:81`, `:93`; `agents/automation-reviews.ts:31`; fixed local SQL installers. |
| Recovery and order/fulfillment status: `/recovery-cases/*`, `/recovery-offers/*`, `/api/portal/order-history`, `/order-requests/*`, `/fulfillment-approvals/*` | `agents/recovery-offers.ts:20`; `agents/fulfillment-approvals.ts:27`; `portal-order-history.ts:23`; `portal-order-outcomes.ts:17`; `portal.ts:17`. |
| Telegram linking, callbacks/pause/feedback, incoming replies and operator replies: `/api/portal/telegram/*`, `/api/internal/telegram/poll`, `/customer-replies/*` | `notifications/telegram-contacts.ts:20`; `agents/customer-replies.ts:17`; `agents/customer-reply-context.ts:26`; `agents/operator-replies.ts:16`; guarded preference/shopping/reply SQL. |
| Merchant/customer/catalog/stock/shipment integration: `/api/integrations/zapier/*`, staff source/diagnostics reads | Shared HTTP guard `integrations/zapier-customer-updates.ts:22` requires local HTTP loopback and private token; `integrations/zapier-order-events.ts:24`; `integrations/stock-ingress-diagnostics.ts:11`; private ledgers remain valuable after a reviewed hosted adapter. |
| Staff outcome/worker views and Dew Edit scenario: `/api/v1/outcomes`, `/api/workflows/health`, `/api/v1/demo/skincare/*`, `/api/portal/skincare/context` | `agents/relationship-outcomes.ts:22`; `worker-health.ts:45`; `skincare-demo.ts:10`; local-only scenario SQL. |
| C48/C49: `/api/v1/customers/:id/relationship-objective` and start/check/control/decision/planner subroutes; `/api/internal/relationship-agent/run` | `agents/relationship-objective.ts:30`, `:89`; `agents/relationship-planning.ts:15`; new schemas absent from managed migrations. |

## Safe delivery sequence and release evidence

1. Freeze the hosted pilot scope: single fictional tenant, simulated purchases, supported identities and channels. Label all excluded operational modules unavailable rather than leave demo controls attempting forbidden mutations.
2. Land managed migrations and hosted principal/role/identity adapters behind default-off flags. Prove migration/upgrade/ACL isolation before changing UI controls.
3. Add hosted workspace session UI and customer-owned storefront adapter; test a production build against real hosted Auth through the actual public-origin/proxy arrangement.
4. Run the deterministic relationship observer first under the hosted worker runtime with outbound effects disabled. Prove persisted due state and supervision across restarts.
5. Enable bounded C49 planning for one reviewed fictional objective only after worker, source/consent, receipt, budget and unknown-outcome checks pass. Record one separately bounded actual-provider check for that hosted composition; existing local provider evidence does not substitute.
6. Run the full story twice on fresh fictional hosted fixtures plus a retained-data restart/upgrade rehearsal. Preserve the existing local apparel/skincare demos and recordings.

Release evidence must include commit/build ID, migration version, exact enabled capabilities, role/customer scopes, sanitized worker health, persisted orders/proposals/plans/usage, negative authorization/CSRF/tenant/replay results, real target-runtime restart behavior, and mobile/display checks. No retention lift, real merchant commerce, delivery/read status, or production readiness follows merely from mock tests or a successful build.

## Local SQL inventory outside managed migrations

The inspected tree has 33 runtime `scripts/local-*.sql` installers (plus four local preparation/verification SQL files). Preserve their local guards; port selected behavior through new managed migrations rather than executing these files against a hosted database.

```
local-automation-reviews.sql          local-customer-context.sql
local-customer-experiences.sql        local-customer-replies.sql
local-fulfillment-approvals.sql       local-outreach-telegram.sql
local-portal-order-history.sql        local-portal-order-outcomes.sql
local-queued-campaigns.sql            local-recommendation-feedback.sql
local-recommendation-preview.sql     local-relationship-objectives.sql
local-relationship-outcomes.sql      local-relationship-planning.sql
local-reply-context.sql              local-shipment-recovery.sql
local-skincare.sql                   local-staff-agent.sql
local-stock-ingress-diagnostics.sql  local-task-reasoning.sql
local-telegram-contacts.sql          local-telegram-feedback.sql
local-telegram-preferences.sql       local-telegram-shopping.sql
local-worker-health.sql              local-workflow-jobs.sql
local-workflow-proposal-activations.sql
local-workflow-proposal-decisions.sql local-workflows.sql
local-zapier-catalog-updates.sql      local-zapier-customer-updates.sql
local-zapier-order-events.sql         local-zapier-stock-adjustments.sql
```

This is a source readiness assessment, not a fresh hosted execution report. No secrets, customer data, or cloud state were inspected.
