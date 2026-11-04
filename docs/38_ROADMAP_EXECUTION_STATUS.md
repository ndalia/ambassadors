# Roadmap execution status

Updated 2026-11-03. This is a delivery ledger, not a production-readiness declaration.

Agreed pilot: one US business, Zapier integration, mock orders, SMS notifications linking to authenticated A2UI web cards. Commerce remains simulated. No paid account upgrade or live SMS send is part of the verification recorded here.

| Roadmap area | Implemented in this change | Exit gates still open |
| --- | --- | --- |
| Phase 0 — release integrity | Node 24 selection/enforcement, explicit provider-free database CI gate, release evidence manifest, rollback runbook, repaired disposable fixture installers | Exact merged-commit CI, separate hosted staging/production, deployment association, staging rollback and restore rehearsal |
| Phase 1 — bounded data path | Additive paged customer/case/playbook APIs; filtered counts and filter-bound cursors; hosted customer directory, exception inbox, approval queue and playbook ledger consume bounded pages; at most three skincare comparisons; analytics skips recommendation fan-out | Remaining history/catalog/outcome reads; database projections; measured deployable indexes; complete HTTP/UI/mutation/campaign workload and realistic retention |
| Phase 2 — reliable integration execution | Official pinned Twilio SDK, explicit default-off server binding, signed status/STOP routes, authenticated customer task-link renderer; mock Zapier ingress tooling | Full audience batching, ordering/fairness/provider quotas, dead-letter replay UX, production SMS consent/onboarding and verified live provider/worker setup |
| Phase 3 — daily operations | Server search/paging, accurate filtered totals and guarded exact source-case navigation | Persisted ownership/handoff, due/severity triage, saved filters, full workflow detail and usability sessions |
| Phase 4 — change management | Existing governed source-case/playbook decisions remain intact | Versioned evaluation sets, staged rollout/pause/rollback and outcome attribution by executable version |
| Phase 5 — administration/trust | Existing single-business hosted roles remain; release and SMS setup procedures documented | Tenant provisioning/isolation throughout execution, full team administration, retention/export/deletion, backup/restore drills, alerts with owners and operational service plans |
| Phase 6 — measured growth | No new capacity claim | Requires the 10,000-customer milestone, followed by separately measured 100,000/million-record workloads |

## Capacity evidence

The isolated benchmark seeds 10,000 synthetic customer profiles, 10,000 runs/orders, 2,500 cases, 1,000 playbooks and 50,000 events. A 30-second run with 50 simultaneous database workers recorded 50 peak worker connections. Reports retain per-worker/per-query latency statistics, statement plans before/after benchmark-only indexes, database size, and source/fixture/migration hashes.

The run is a server-side SQL microbenchmark: it excludes HTTP, authorization/session overhead, JSON payload transfer, page rendering and real queue/provider effects. It does not meet the roadmap's 30-minute mixed-workload, 2x burst, restart and no-duplicate-effects acceptance requirements. Benchmark-only indexes have not been installed in the hosted database. Commands and caveats are in [capacity notes](32_PRODUCT_REFINEMENT_AND_CAPACITY.md).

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

Final local checks for this implementation:

- Node 24 typecheck and production build passed.
- Unit/UI suite: 2,725 passed; 120 optional environment-dependent checks explicitly skipped.
- Required database gate: 35 passed across nine suites; zero skips. Includes SMS fresh install, populated-state reinstall, 54 rollback assertions, private ACL/RLS audit and canonical reset.
- Production Next + PostgREST + disposable PostgreSQL rehearsal passed: exact mock event replay, unchanged commerce/consent/inventory, one merchant fact, two skipped notifications, zero accepted notifications and zero SMS outbox rows; staff cursor traversal and unauthorized denial passed.
- Final 30-second database microbenchmark completed with 50 worker connections against the current migration set. Raw JSON/query plans are retained locally under `output/capacity/` and CI retains the same smoke's artifacts with release evidence.
- The configured Twilio account was checked read-only and is active Trial. No account upgrade, hosted migration, real SMS or real commerce occurred.

The implementation is prepared for review on `codex/business-roadmap-sms-foundation`. It is not a completed Phase 0/1 exit or a production-capacity release: hosted environment separation, deployment association, rollback/restore and full acceptance workload remain open.
