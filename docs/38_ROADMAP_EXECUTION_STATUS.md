# Roadmap execution status

Updated 2026-11-04. This is a delivery ledger, not a production-readiness declaration.

Agreed pilot: the existing Dew Edit skincare workspace, US customers, Zapier integration, mock orders, SMS notifications linking to authenticated A2UI web cards. Commerce remains simulated. No paid account upgrade or live SMS send is part of the verification recorded here.

| Roadmap area | Implemented in this change | Exit gates still open |
| --- | --- | --- |
| Phase 0 — release integrity | Node 24 selection/enforcement and verified Vercel runtime; explicit provider-free database CI gate; source-fingerprinted build/test/HTTP evidence; isolated database restart/restore and interruption cleanup rehearsal; rollback runbook | Exact merged-commit CI, separate hosted staging/production, deployment association, hosted staging rollback and restore rehearsal |
| Phase 1 — bounded data path | Paged customer/case/playbook APIs and consuming screens; bounded run summaries/event history in operator/approvals with customer evidence redaction; customer-owned historical order cursors; filtered counts/cursors; bounded skincare comparisons; recorded Analytics aggregates and six/twenty-row receipt pages; managed measured read indexes; bounded MCP catalog search; paged merchant catalog/stock source screens with server search and stock filters; single-scan audience counts | Remaining recommendation/catalog/legacy outcome reads; asynchronous projections; hosted index application/plans; realistic browser/network and retained-history workload; hosted cost and compute sizing |
| Phase 2 — reliable integration execution | Default-off official Twilio binding, signed status/STOP routes, authenticated A2UI task links, safe mock Zapier ingress; staff configuration-status screen; synthetic campaign admission in 100-member chunks up to 10,000, exact Manager launch, fake quota/concurrency, ordering, leases/fences, failure replay and cancellation | Real SMS bulk-consent model, hosted workers/provider quotas and delivery reconciliation; hosted mixed-workload/throughput verification; production integration onboarding |
| Phase 3 — daily operations | Search/paging and guarded source navigation; persisted fictional-staff ownership/handoff, internal notes, due/severity fields, optimistic revisions and immutable audit; organization-wide triage with owner/severity/due filters and browser-scoped saved views; source-bound recovery workflow detail with paged jobs/events | Remaining workflow details, shared team views, real team provisioning and usability sessions |
| Phase 4 — change management | Persisted six-vector policy evaluation; approval stages a revision; separate Manager activation, pause and explicit rollback; bounded version/audit/target APIs and review UI; exact policy/evaluation/rollout provenance on simulated reuse | Hosted rollout, consented replay datasets, cohort rollout, broader policy types and measured outcome attribution |
| Phase 5 — administration/trust | Hosted Manager access review and exact-version Operator offboarding with immutable command/audit receipts and fresh binding authorization; release and SMS setup procedures documented | Hosted offboarding/restore trial, tenant provisioning/isolation throughout execution, full team administration, retention/export/deletion, backup/restore drills, alerts with owners and operational service plans |
| Phase 6 — measured growth | No new capacity claim | Requires the 10,000-customer milestone, followed by separately measured 100,000/million-record workloads |

## Capacity evidence

The isolated benchmark seeds 10,000 synthetic customer profiles, 10,000 runs/orders, 2,500 cases, 1,000 playbooks and 50,000 events. A 30-second run with 50 simultaneous database workers recorded 50 peak worker connections. Reports retain per-worker/per-query latency statistics, statement plans before/after benchmark-only indexes, database size, and source/fixture/migration hashes.

The run is a server-side SQL microbenchmark: it excludes HTTP, authorization/session overhead, JSON payload transfer, page rendering and real queue/provider effects. It does not meet the roadmap's 30-minute mixed-workload, 2x burst, restart and no-duplicate-effects acceptance requirements. The six measured indexes are now a managed migration; no hosted installation is claimed. Commands and caveats are in [capacity notes](32_PRODUCT_REFINEMENT_AND_CAPACITY.md) and the [core read inventory](40_CORE_READ_INVENTORY.md).

The separate synthetic campaign SQL rehearsal admitted and drained 10,000 saved
fictional customer recipients in about 38 seconds locally, retaining 10,000 unique fake
acceptance receipts and no commercial effects. This measures fake queue
execution with the configured synthetic quota, not real SMS throughput or the
full capacity acceptance workload.

The first expanded Linux CI run exceeded the existing 180-second drain timeout.
The queue now has a batch/state/sequence index, a single aggregate for outcome
counts, and avoids unnecessary batch-state refreshes after intermediate accepted
receipts. The focused local SQL regression passed in 37.5 seconds with the
original drain limit and receipt assertions unchanged. Outcome aggregation still
reads the batch; this is not evidence of constant-time execution at larger scale.

## SMS activation boundary

The existing SMS consent model is a bounded `demo_notification` grant for Maya/Jordan/Priya. The implemented provider binding preserves that scope. It must not be used as authority for bulk marketing or arbitrary customer phone numbers. The A2UI task link requires the current customer's login and exact task version; the URL is not a bearer grant. SMS acceptance, delivery, task completion and purchase receipts are separate outcomes.

The reviewed SMS persistence schema is installed as a managed migration and has
passed the provider-free local SQL/ACL/RLS/reset gate; hosted application,
Twilio activation and real delivery remain open. Live activation still needs a
paid Twilio account and registered US sender/Messaging Service, approved
contact/consent, fixed HTTPS callbacks and a scoped real-recipient smoke check.
Zapier merchant events are source facts; importing a mock `order.completed` event
does not execute checkout or prove a real purchase.

## Review and verification

See [release integrity](34_RELEASE_INTEGRITY.md), [paged API contract](ADR_PAGED_COLLECTIONS.md), [bounded overview](34_BOUNDED_SKINCARE_OVERVIEW.md), [SMS outbox ADR](ADR_SMS_NOTIFICATION_OUTBOX.md), [SMS pilot guide](37_US_SMS_ZAPIER_PILOT.md), and [service budget](36_SERVICE_PLAN_AND_COSTS.md). Local verification results and the implementation pull request are recorded below when the final checks finish.

Previously verified foundation at `892bc64` (the following counts precede the triage/history extension):

- Node 24 typecheck and production build passed.
- Unit/UI suite: 2,775 passed; 123 optional environment-dependent checks explicitly skipped.
- Required database gate: 39 passed across eleven suites; zero skips. Includes SMS install/reinstall/reset and 54 rollback assertions; case-work concurrency/audit; synthetic campaign drain for 10,000 recipients, ordering, quota, cancellation and retry/fence checks.
- Production Next + PostgREST + disposable PostgreSQL Dew Edit rehearsal passed: all 12 profiles paged; exact mock event replay without commercial changes; ten parallel purchase replays yielding one simulated order/case; handoff/triage receipts; private microsecond-precise run history; synthetic campaign launch/tick replay, three unique fake acceptances and cancellation. Zero SMS outbox rows were admitted.
- Final 30-second database microbenchmark completed with 50 worker connections against the current migration set. Raw JSON/query plans are retained locally under `output/capacity/` and CI retains the same smoke's artifacts with release evidence.
- The configured Twilio account was checked read-only and is active Trial. No account upgrade, hosted migration, real SMS or real commerce occurred.
- The connected Vercel project was verified on Node.js 24.x. GitHub's private-branch protection is blocked by the current account plan and needs Pro; no repository visibility/settings change was made.

The implementation is prepared for review on `codex/business-roadmap-sms-foundation`. It is not a completed Phase 0/1 exit or a production-capacity release: hosted environment separation, deployment association, rollback/restore and full acceptance workload remain open.

The next daily-operations/history extension is described in [its verification guide](41_DAILY_OPERATIONS_AND_HISTORY.md). Its two disposable SQL suites and built HTTP proofs are required by the updated release gate; current PR CI is the authority for the combined source revision. A mixed HTTP acceptance harness is being implemented separately; no full capacity result is claimed.

The recovery/performance extension adds [read-only recovery evidence](43_RECOVERY_WORKFLOW_EVIDENCE.md)
and the [mixed HTTP capacity harness](42_MIXED_HTTP_CAPACITY.md). Recovery SQL
and built HTTP proof passed locally, including flag-off history and foreign
ownership rejection. The complete required SQL suites recorded 43 successful
checks with no skips; a source-bound final report is still required after
parallel edits settle. The optimized customer page uses one bounded RPC and
reuses its existing index. Its 15-second local comparison improved the observed
search/detail p95 bound from 750 to 125 ms with no request errors. This does not
complete the 30-minute capacity gate. The labelled CI component job measures
that duration, purchase/stock races, fake 10k campaign, restart and owned Linux
resources; browser/network usability and hosted cost remain separate gates.

[Recorded Analytics](45_BOUNDED_RECORDED_ANALYTICS.md) now uses server-derived
scenario totals and bounded receipts. Its stable isolated candidate passed
2,860 unit/UI checks (128 optional skips), all 44 required SQL checks (zero
skips), and a production build. The built HTTP proof created three governed
simulated orders and checked role boundaries, exact totals and tied pagination.
Browser verification added four more simulated orders only in the owned preview,
then traversed six/newer and one/older receipt while retaining seven-order
totals. Analytics and the corrected recovery detail both fit a 390-pixel
viewport without document overflow; no browser errors were observed.
Final combined commit CI remains the release authority.

Promotions now uses a separate bounded preparation endpoint and the Analytics
receipt pager, so neither active staff page requests the legacy full receipt
array. The compatibility overview remains unchanged. The isolated combined
candidate passed 2,870 unit/UI checks (128 optional skips), build, and the
read-only promotion HTTP proof. Browser checks preserved Maya's comparison
selection while traversing six/newer and one/older receipts with complete
seven-order totals; the 390-pixel layout had no document overflow or browser
errors. Existing catalog and customer-context work inside recommendation
preparation remains an explicit performance gate.

The first [versioned playbook rollout](44_VERSIONED_PLAYBOOK_ROLLOUT_DESIGN.md)
slice separates approval from activation. Approval saves six deterministic
policy vectors and a staged revision. Manager commands explicitly activate,
pause or roll back to a previously active evaluated revision. The canonical
store path retains all consent, price, budget and stock guards and emits exact
revision/digest/evaluation/rollout provenance. Paused or staged policy has no
implicit fallback. Version, audit and rollback-target reads are bounded.

The built HTTP proof covered exact command replay, stale version/digest and
role rejection, conflicting activation, explicit rollback, canonical simulated
store fulfillment, reuse provenance and pause with no fallback. Browser checks
verified Operator read-only access and Manager activation, pause and rollback
receipts. A long-digest mobile overflow was fixed; both Operator and Manager
views fit a 390-pixel viewport without document overflow or browser errors.
Disposable SQL checks cover legacy backfill, immutable history, concurrent
commands and malformed policy/evaluation identities. No hosted migration or
live provider action is claimed. Combined source-bound test/build/HTTP reports
are retained in release artifacts; exact final commit CI remains the release
authority. Customer cohorts, consented replay datasets and broader policy types
remain outside this first slice.

Bounded external-agent catalog search and the staff integration setup screen
passed an isolated production build, 2,926 unit/UI checks (131 optional skips),
and their built HTTP proofs. The MCP proof used the official SDK and verified
literal `%`/`_`, whitespace normalization, exact SQL totals, stable order,
missing/cross-origin authority rejection, read telemetry and unchanged commerce.
The setup proof verified exact capability states, Manager-only templates,
customer rejection, read-only refresh and no provider-verification claims.
Browser checks verified Operator/Manager scope, refreshed timestamps and a
390-pixel layout without overflow or errors. The complete required SQL gate
and final combined revision checks remain release gates.

The combined worker/catalog/setup candidate passed 2,930 unit/UI checks (131
optional skips), all 47 required SQL checks (zero skips), build and built HTTP
proofs plus the 15-second mixed-load smoke. The separate real 10k worker trial
passed its durable midpoint and restarted-worker drain. Full sustained Linux
capacity/restart acceptance is still open after the third run timed out.

The 10k browser fixture exposed a local-demo-only gap: the customer directory
and sidebar selector bypassed the existing hosted pagination branch and
rendered all 10,012 profiles. The local consumer fix now uses the paged
directory and searchable picker, with page-one plus the selected profile
retained in provider state. Server pagination alone did not establish browser
capacity. No live provider
activation, production migration or real commerce is claimed.

Candidate `b1b5c52` passed 2,939 unit/UI checks (131 optional skips), build,
and all built HTTP proofs. Its 15-second smoke made 25,647 requests with zero
errors and search/detail p95/p99 bounds of 125/200 ms. Browser verification on
10,012 profiles measured 20 directory rows and 21 default sidebar options,
preserved Maya outside page one, traversed page two, searched the exact Maya
prefix and selected a distant profile without growing the list. The 390-pixel
view had no document overflow or browser errors. Initial usable-page timing on
a documented network/device profile remains unmeasured.

Candidate revalidation now fetches at most five requested products and ten
ONLINE/SF-STORE inventory rows instead of reading the whole catalog. Model
proposal generation and recommendation ranking retain their existing inputs;
this does not complete the remaining ranking/catalog bounds.

[Checkpoint CI 41830447926](https://github.com/ndalia/ambassadors/actions/runs/41830447926)
passed unit checks and 46 of 47 required SQL checks, then failed a concurrent
planner assertion expecting the losing request to report `CONFLICT`. That
failure is being isolated before the next full capacity run; required checks
have not been waived.

## Single-workspace access review checkpoint

Candidate `d2dfb1a` (tree `aed7532d48edc6ec88c80da3a31d4909f6fb3e7f`)
passed 2,959 unit/UI checks (132 optional skips), 48 required disposable SQL
checks across 19 suites with zero skips, build and all built HTTP proofs.
The [team access slice](ADR_TEAM_ACCESS_REVIEW.md) exposes at most two staff
actors, requires hosted Manager authority in both API and SQL, and preserves
exact-command retry, CAS versions, immutable audit and Auth-ID redaction.
The built hosted-mode app denied the Operator's next session/customer read after
disabling its binding. Its Auth provider was a loopback fixture, not real
Supabase Auth; no hosted account was changed. Local demo personas cannot be
offboarded through this feature. Additional client wire tests pass separately
(19 API-client checks; full UI suite 884 checks).

Promotion preparation now carries its selected launch product and shares one
request-local stock snapshot across at most three previews. Per-customer
authorization, feedback and history remain fresh; full-catalog ranking remains
an explicit gate. The seven-operation 15-second smoke recorded 8,543 requests,
zero errors and search/detail p95/p99 bounds 200/300 ms. It does not establish
a causal speedup or production capacity.

The earlier pushed checkpoint `3817922` passed full Linux CI
[41837049175](https://github.com/ndalia/ambassadors/actions/runs/41837049175),
including 30 minutes, both sustained 100-client bursts, read-latency/error
targets, 10,000 unique fake acceptances and worker/database restart. Its report
remains `MEASURED_WITH_GAPS` / `NOT_PRODUCTION_CAPACITY`; the 313 failed HTTP
requests (0.08764%) were counted, not waived. Full numbers and limitations are
in [the capacity ledger](42_MIXED_HTTP_CAPACITY.md).
The administration candidate above is newer and still needs its own exact-head
CI, including restart/restore preservation of offboarding state.

## Paged merchant sources and audience aggregate checkpoint

Candidate `763c2a8`, tree `945b7f3f765106ddad60f2a2ca4e27792472b873`, passes
2,976 unit/UI checks (134 optional skips), all 50 required SQL checks across
21 suites with zero skips, typecheck, build and built HTTP proofs.
[Merchant source pages](ADR_PAGED_MERCHANT_SOURCES.md) preserve source revisions,
Manager mapping/event templates and the newest 20 receipts while returning
20/50 rows with exact filtered counts. Stock search, location and zero-stock
filters now apply at the server across the complete mapped catalog. Large-fixture
SQL/HTTP checks cover ties, cursors, tenant/role privacy and missing metadata.

Browser checks exercised 20-row pages, a product beyond the old 200-row cap,
201 filtered zero-stock mappings and current-page Manager selectors. The found
expanded-select mobile overflow is fixed and verified at 390px, with no browser
errors. The audience aggregate preserves the original count semantics while
reducing five count requests to one; the local 15-second smoke recorded 9,539
requests, zero errors and search/detail p95/p99 bounds 200/300ms.

This checkpoint repairs the later CI short-smoke timeouts described in the
capacity ledger; a fresh full exact-head CI is being requested. The prior
30-minute successful component result remains associated with its earlier
commit. Realistic hosted Auth/network load, retained-data query plans, cloud
cost, deployment isolation and live-provider activation remain separate gates.

## Customer SMS controls and current capacity failure

The newer source adds [customer SMS controls](ADR_CUSTOMER_SMS_CONTROLS.md): a
separate customer panel, masked contact/status, explicit one-message
`demo_notification` grant/revoke and owner-only redacted receipt reads. This
does not broaden the three-customer pilot scope, enable marketing or add a
delivery worker. Revocation remains available with provider configuration off
and after base profile consent is withdrawn. New grants require the exact
reviewed contact and current server delivery scope. Combined SQL/HTTP/browser
verification and exact-commit CI are still required for this newer slice.

The 10,012-profile browser fixture exposed a separate local storefront picker
that still fetched and rendered the entire customer list. Storefront bootstrap
now reads only its selected profile and uses the three authorized local demo
personas plus that profile as its choices (at most four). Hosted identity stays
fixed. The frozen legacy customer-list endpoint remains a compatibility path;
no directory completeness claim is made by this persona picker.

Final storefront inspection also caught a legitimate receipt timing gap:
saved command completion timestamps can precede durable receipt insertion by
tens of milliseconds. The read adapter compares all receipt fields exactly
except that timestamp, requires a valid ordered completion time, and still
returns the unchanged canonical durable receipt. Identity, product, run, total,
status and ambiguity guards remain strict. The HTTP rehearsal now rechecks
customer history after all later analytics/playbook fixtures, not only after
the first two orders. A separate public `/try` experience is being prepared
for the user's storefront/try-it choice; it must stay illustrative and make
no customer, SMS or commerce API calls.

The prior source checkpoint's full [CI 41854734368](https://github.com/ndalia/ambassadors/actions/runs/41854734368)
passed all 50 SQL checks, build and short recovery rehearsal, then missed the
full error-rate gate: 379/330,016 requests (0.11484%) against <0.1%. Duration,
bursts, search/detail latency, 10k fake receipts and checkpoint restart passed.
The earlier successful component run does not establish this newer revision's
acceptance. Raw failures and timestamped diagnostic follow-up are recorded in
[the capacity ledger](42_MIXED_HTTP_CAPACITY.md); thresholds remain unchanged.

## Pushed customer-controls and public walkthrough checkpoint

Commit `cd5397da4debfb06ad66de432c0c1e35093afc79` contains the completed
customer-controls, bounded storefront picker and receipt-timestamp fixes above.
Its public `/try` page renders A2UI v0.9.1 cards with an explicit confirmation
and an illustrative outcome/reset; it makes no API, SMS or commerce calls.
The new page has not been deployed to the hosted storefront.

The matching local candidate tree
`00586b2c1c1e5ba4b932407e18ea60d32af9cb2c` passed 3,028 unit/UI checks
(135 optional skips), all 52 required SQL checks across 22 suites (zero skips),
typecheck, build and built HTTP proofs. The final 15-second mixed smoke made
8,901 requests with zero errors and search/detail p95/p99 bounds of 200/300 ms.
The completed HTTP fixture retained eight customer order requests and seven
canonical completion receipts after all later operations. Chrome verification
at 390 × 844 showed three demo identity options for 10,012 profiles, all eight
order requests and no document overflow or console errors. The public card,
confirmation, outcome and reset were exercised at desktop and mobile widths.
The SMS panel's browser check covered its honest disabled state; grant/revoke
behavior is backed by UI, SQL and HTTP checks, not a live hosted sender trial.

Exact-head [CI 41892295027](https://github.com/ndalia/ambassadors/actions/runs/41892295027)
passed all required gates and the 30-minute component workload: 418,535 requests,
345 errors (0.08243%), search/detail p95/p99 300/500 ms, 10,000 distinct fake
receipts and owned restart/restore preservation. All errors remain counted.
[PR 105](https://github.com/ndalia/ambassadors/pull/105) merged as `f4d0da9`;
post-merge CI is separate. The full result and remaining production gaps are
recorded in [the capacity ledger](42_MIXED_HTTP_CAPACITY.md).

The separate [durable SMS worker extension](ADR_SMS_WORKER_EXECUTION.md),
commit `c58bf39`, is in [PR 106](https://github.com/ndalia/ambassadors/pull/106).
Its exact local tree passed 3,068 unit/UI checks (136 optional skips), all 53
required SQL checks across 23 suites (zero skips), typecheck, build and built
HTTP verification. The 15-second smoke made 5,550 requests with zero errors;
search p95/p99 was 300/500 ms and detail 300/400 ms. The worker has fenced
single-intent execution, safe-429 backoff, observed replay and stale-send
quarantine, plus a separate default-off single-use hosted wake. Successful
execution is covered with fake providers and real disposable SQL; built HTTP
covers the disabled/authentication boundary. Hosted deployment, real provider
execution and bulk marketing remain open. This worker was not part of the
older full capacity run.

A read-only Vercel project check found Git deployments disabled and no linked
repository. Merging these PRs does not automatically publish application code
ahead of the required hosted database migrations.

## Explicit customer SMS admission follow-up

The pilot audit found that grant/revoke controls and the durable worker did
not yet expose an admission action in the customer UI. The follow-up
[admission slice](ADR_CUSTOMER_SMS_TASK_ADMISSION.md) adds a separate explicit
request: one owned queued recommendation task, one consent-fenced SMS intent,
stable consent-derived mutation keys and a link to the authenticated A2UI
surface. It does not advance a task or purchase anything. A read-only owned
replay lookup recovers the same intent/current receipt after expiry,
revocation or disabled configuration; only an absent replay reaches fresh
admission checks. Combined verification is recorded in its review/CI evidence.

Mock Zapier imports still record merchant facts with transport off. Automatic
order-to-SMS task creation/admission is not implemented by this follow-up and
would require separately reviewed proactive authority. The existing 10k fake
campaign proof is not a live SMS marketing system. Hosted sender activation,
verified contact/opt-in, deployment and real-provider verification remain open.
