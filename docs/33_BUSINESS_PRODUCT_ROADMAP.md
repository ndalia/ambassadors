# Ambassadors business product roadmap

Updated: 2026-11-03
Status: implementation in progress; the phase exit gates remain mandatory. See [execution status](38_ROADMAP_EXECUTION_STATUS.md) and [service choices and costs](36_SERVICE_PLAN_AND_COSTS.md).

## Product outcome

A customer operations team should be able to run a promotion, handle an order
problem, resolve an exception, approve a reusable procedure and inspect the
resulting customer and business outcomes without developer intervention.

The first production capacity milestone is **10,000 customers in one business**.
Customer count, staff concurrency, message volume and transaction rate are
separate constraints. Multi-tenant operation and million-customer scale require
separate measured releases.

## Delivered baseline

- Invited hosted staff/customer authentication and assigned roles.
- Customer context, governed recommendations and simulated purchase receipts.
- Promotion experience controls and order-bound shipment recovery.
- Operator exception resolution with evidence and separate Manager approvals.
- Approved playbooks, reviewed knowledge and event-derived reuse metrics.
- Workflow directory, grouped navigation, source-case learning ledger and
  a searchable exception view with 20 rendered rows per page.
- Hosted customer prefix search capped at 50 returned profiles plus one
  lookahead row. This is not server pagination for every staff screen.
- Logo favicon, responsive sidebar and customer selection continuity.

The latest refinement passed 2,645 tests with 119 skipped, typecheck and a
production build. Browser checks covered workflow navigation, prefix search,
promotion view, source-case navigation and desktop/mobile layouts. A synthetic
10,000-row adapter test proves bounded directory queries, not database capacity.
See [capacity evidence and gaps](32_PRODUCT_REFINEMENT_AND_CAPACITY.md).

## Operating model and product map

| Area | Primary job | Required working behavior |
| --- | --- | --- |
| Work queue | Decide what needs attention | Cross-customer queue, ownership, severity, due time, saved filters and explainable ordering |
| Customers | Understand one relationship | Server search, paged history, identity, orders, preferences, permissions and communication timeline |
| Promotions | Run targeted outreach | Audience preview, eligibility/exclusion reasons, approved content, explicit launch and per-recipient outcomes |
| Shipment recovery | Resolve a reported delay | Verified order/source, current status, proposed action, Manager review, customer consent and tracked result |
| Fulfillment exceptions | Complete blocked work | Assigned case, stock/policy evidence, approval readiness, safe resolution and receipt |
| Workflow management | Control repeat operations | Trigger, eligibility, actions, policy bounds, version, approver, test result, rollout and pause |
| Intelligence | Turn evidence into improvements | Failure clusters, source cases, proposed procedure, review, deployment history and observed reuse |
| Approvals | Make accountable decisions | Exact version/content, consequences, evidence, approver and immutable decision |
| Performance | Inspect business outcomes | Receipt-backed metrics, attribution limits, consistent date windows, freshness and export |
| Administration | Operate the service | Team/role management, integrations, quotas, audit, retention, incident status and billing when introduced |

Keep customer-specific context clearly separate from organization-wide queues.
Navigation labels and page scope must make that distinction explicit. Never
silently present a capped list as the complete directory or total count.

## Phase 0 — release integrity and reproducible environments

Priority: P0. Owner: Integrator.

- Merge the current local refinement through a reviewed pull request.
- Pin one supported Node runtime across developer shell, package engines, CI,
  workers and Vercel. The local shell currently selects Node 20 while deployment
  uses Node 24; some tests require newer APIs.
- Separate development, staging and production projects/databases. Keep fixtures
  and demo identities out of customer production data.
- Make CI run typecheck, unit/UI suites, integration gates and production build.
  Report environment-dependent skips separately. Do not silently waive them.
- Associate every deployed artifact with a commit, migration version and test
  run. Retain the previous known-good release and documented rollback steps.
- Build reproducible disposable database fixtures for all integration checks.

Exit: a fresh checkout can reproduce a release; the exact merged commit has
green required checks; rollback is rehearsed in staging.

## Phase 1 — prove the 10,000-customer data path

Priority: P0. Owners: Developer A for APIs/storage, Developer B for consuming UI,
Integrator for additive contracts and migrations.

1. Inventory every list/aggregate query and record its maximum result size,
   filters, sort key, index and query plan. Begin with customers, human_cases,
   playbooks, skincare overview, workflow runs and event history.
2. Add server-side cursor pagination and explicit filtered counts. Preserve
   frozen contracts with additive endpoints/ADRs. Use stable unique sort keys;
   include ties, concurrent inserts and deletion behavior in tests.
3. Move all-customer recommendation work out of page rendering. Compute selected
   customer results on demand; maintain asynchronous aggregate projections for
   organization-wide dashboards.
4. Measure and add tenant-scoped indexes for actual filters, including
   case-insensitive name prefix lookup. Validate realistic names and skew.
5. Bound history reads, joins, response payloads, database connections and cache
   lifetimes. Use invalidation based on persisted revisions for sensitive views.
6. Create an isolated workload containing 10,000 customers and representative
   orders, cases, playbooks and retained events. Generate it deterministically;
   never copy private customer data into benchmarks.

Capacity acceptance workload:
- 50 concurrent staff sessions: customer search/detail, queue filters, history,
  promotion preview, delay intake and approval reads.
- Ten parallel simulated purchase attempts, including duplicate keys and
  competing stock requests, without provider or real-money side effects.
- A 10,000-recipient synthetic campaign queued in batches, with fake provider
  transport and enforced quotas. Admission, execution and throughput measured
  independently; a campaign launch must not hold one HTTP request per recipient.
- Thirty-minute steady load plus a 2x burst and controlled worker/database restart.
- Search/detail API p95 <= 500 ms, p99 <= 1.5 s; initial usable staff page <= 2 s
  on a documented device/network profile; < 0.1% unexpected request failures.
- Zero lost admitted jobs, duplicate purchase effects, cross-customer leakage or
  unauthorized decisions. Queue oldest-age drains to baseline after the burst.
- Report database CPU, memory, connection peaks, query plans, response sizes,
  worker concurrency and cost. Publish raw results and fixture/build hashes.

These are acceptance targets. If a target is missed, record the bottleneck and
remeasure after repair; do not label the milestone complete based on unit tests.

## Phase 2 — reliable workflow execution and integration operations

Priority: P0 before operating real customer campaigns. Owner: Developer A.

- Use durable batch admission and queue records for promotions. Keep
  idempotency keys and exact source versions across retries and restarts.
- Enforce per-customer ordering, per-business fairness, global/provider
  concurrency, rate limits, backoff with jitter and retry ceilings.
- Expose queue age, scheduled/running/blocked/unknown states and clear next
  actions. Separate confirmed failure from uncertain provider acceptance.
- Add dead-letter investigation and explicitly authorized replay. Preserve the
  original action identity; retry must not create a second commercial effect.
- Version webhook schemas, verify signatures, reject replays, retain redacted
  source evidence and reconcile out-of-order merchant events.
- Provide an integration setup/test screen and credential rotation procedures.
  Provider credentials remain server-side; connection status must be verified.
- Carry trace IDs from source event to job, decision, provider attempt and receipt.

Exit: fault injection covers lost acknowledgments, duplicate/out-of-order
webhooks, lease expiry, process restarts, provider throttling and partial batch
failure with no duplicated effects. A non-developer can identify and recover a
blocked workflow using the product.

## Phase 3 — complete daily team operations

Priority: P1 after the data path is bounded. Owner: Developer B with API support.

- Unify exceptions and attention items in a triage view with source/type,
  severity, customer, owner, due time and reason. Keep underlying case types
  distinct when their approvals or recovery semantics differ.
- Add persisted assignment and handoff, optimistic concurrency, internal notes,
  escalation and an audit trail. Do not infer real staff handling time from RPC
  elapsed duration.
- Add saved filters, full server search, accessible table navigation and clear
  empty/loading/error/stale states. Test small screens and keyboard operation.
- Make every workflow detail show trigger, current eligibility, last run,
  version, policy, approval requirements, failure history and linked receipts.
- Put promotion audience preview, exclusion reasons, content review and exact
  launch confirmation in one flow. Provide cancellation for unstarted work.
- Make shipment recovery show source freshness, original order status,
  alternatives and separate Manager/customer decisions together.
- Keep organization-wide queues labelled as such even when the sidebar has a
  selected customer. Changing tabs must preserve intentional context.

Exit: a new operator completes promotion preparation, delay handling, exception
resolution and a handoff without developer help; usability sessions record task
completion, errors and time. All displayed primary actions work.

## Phase 4 — governed learning and workflow change management

Priority: P1. Owners: A for provenance/execution, B for review UX.

- Link each proposed change to immutable source cases, traces and a typed
  explanation of what changes and what authority remains required.
- Separate staff knowledge, customer-confirmed preferences and executable
  policy. Reviewed prose must never automatically grant execution authority.
- Add versioned procedures, scoped approval, shadow evaluation, staged rollout,
  pause and rollback. Preserve the version used for every execution.
- Build replay evaluation sets from consented/redacted source examples. Cover
  policy violations, stock/price changes, contact withdrawal and outdated facts.
- Show proposed -> approved -> enabled -> observed outcomes as separate states.
  Attribute reuse to exact procedure versions; report unknown outcomes honestly.
- Add a change log showing before/after rules, approver, evaluation evidence and
  measured outcomes. Avoid causal revenue or time-saving claims without a valid
  comparison method.

Exit: a resolved case produces a separately reviewed change; replay tests pass;
a staged release can be paused/rolled back; each reuse points to the approved
version and its receipt.

## Phase 5 — business administration and trust

Priority: P0 before onboarding multiple real businesses; otherwise parallel P1.

- Introduce explicit tenant provisioning and tenant-bound authorization across
  database rows, API queries, workers, caches, exports and external agent grants.
  The current constant single-tenant model is not sufficient.
- Add team invitations, least-privilege roles, offboarding/session revocation,
  access review and later SSO as buyer requirements justify it.
- Define retention/deletion/export behavior for customer data, consent,
  communications and audit records. Record data provenance and rights to use it.
- Implement backup verification and restore drills with agreed recovery time and
  recovery point objectives; establish incident ownership and notifications.
- Instrument uptime, API latency, errors, queue age, worker freshness, provider
  limits, database saturation and per-tenant cost. Alerts require an owner and a
  tested runbook.
- Define service plans, quotas, support process, contractual service objectives
  and billing only after the operating and cost model is measured.
- Keep commerce simulated until real payment, fulfillment and customer-consent
  integrations have their own authorization and verification scope.

Exit: cross-tenant isolation tests pass through HTTP, storage and workers;
offboarding and restore drills succeed; a business administrator can operate its
own account without cross-business access.

## Phase 6 — measured growth beyond 10,000

Priority: P2, gated by measured workloads rather than speculative rewrites.

- Repeat capacity tests at 100,000 and one million customer records with explicit
  workload/concurrency assumptions and realistic event retention.
- Scale independent worker pools by queue age and provider capacity. Isolate
  high-volume tenants and cap model spend per business/customer/workflow.
- Consider event-table partitioning, archival, read replicas and incremental
  analytics projections only where measured access patterns justify them.
- Plan online schema changes, index builds, projection rebuilds and exports that
  do not block customer operations.
- Add region and disaster-recovery requirements from actual buyer/service needs.

Exit: published benchmark artifacts and failure drills meet the agreed service
objectives at each tier. Record storage size, throughput and cost alongside
customer count.

## Next implementation order

1. Finish merge/release integrity and pin the supported runtime.
2. Add paged exception, customer and playbook APIs with accurate counts.
3. Replace all-customer skincare overview with bounded queries and aggregates.
4. Build and run the real isolated 10,000-customer benchmark; tune indexes.
5. Complete durable promotion batch admission, fairness and fault recovery.
6. Add assignment/handoff and full workflow details.
7. Add versioned workflow evaluation, rollout and evidence-based change history.
8. Complete tenant administration, operational runbooks and business onboarding.
9. Rebenchmark before expanding the capacity claim.

This roadmap is a backlog with release gates, not a statement that those
capabilities already exist. No million-customer or 10,000-customer production
readiness claim is made by the current deployment.
