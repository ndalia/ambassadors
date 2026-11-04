# Product refinement and capacity gates

## Delivered scope

The hosted Workflows hub groups existing governed capabilities into promotion,
delayed shipment, fulfillment exception, and reviewed improvement paths. Each
shows its trigger, next action, control and evidence. Viewing the directory starts
no business action. The promotion view uses the same existing governed experience
control as the customer journey; recovery retains its canonical panel. Manager
access to Workflows does not grant Operator resolution rights.

Navigation groups operations, customers/growth, learning/performance and the
walkthrough. The exception inbox has a searchable 20-row rendered page and an
explicit refresh. Intelligence links saved procedures to source cases and shows
approval, enablement and commercial constraints. The procedure ledger renders
up to 20 entries; it does not imply a complete global inventory.

The hosted sidebar starts with at most 50 profiles, uses a debounced server name
prefix search, and loads a selected profile by ID when outside that initial set.
Directory queries are tenant scoped and capped at 51 rows including lookahead.
Search does not alter the current selection until the user chooses a result.

## What the 10,000-row test establishes

The adapter regression uses 10,000 synthetic source rows to verify query bounds,
stable ordering, lookahead and the 50-profile response. This is mock transport
evidence, not a database, concurrency, throughput or hosted capacity benchmark.

## Gates before claiming 10,000-customer production readiness

1. Continue replacing legacy reads with server pagination and explicit counts.
   The hosted customer, exception and playbook screens now use additive bounded
   APIs; legacy routes still exist and may encounter the Data API row cap.
2. Keep recommendation work bounded. Skincare now uses exact audience counts
   and at most three customer comparisons; individual catalog/history retrieval
   and receipt aggregates still need the inventory and measurements below.
3. Apply the reviewed bounded-read index migration in staging and measure actual
   hosted plans. The managed migration contains the six indexes measured in the
   synthetic fixture; no hosted index installation is claimed.
4. Use an isolated database populated with 10,000 customers, realistic orders,
   cases and contact policies. Exercise 50 concurrent staff sessions, prefix
   search, selected-customer reads, delay intake and worker dispatch. Target
   search/detail p95 below 500 ms, staff page usable below 2 s, zero tenant leaks,
   zero duplicate commercial actions, and stable memory/connection usage.
   These are acceptance targets, not measured results.
5. Benchmark queue age and worker throughput separately from HTTP latency. Check
   provider quotas, per-customer ordering, fairness, lease recovery, retry
   backoff, admission limits and uncertain-outcome blocking under contention.
6. Verify backup/restore, migration rollback, error alerting, retention, audit
   export, customer deletion, operator access reviews and tenant isolation.
   The current single-tenant MVP is not a multi-tenant enterprise deployment.

## Path toward millions

Keep staff reads bounded and indexed, derive dashboards from asynchronous
aggregates, partition high-volume event/receipt history by measured access and
retention patterns, and scale workers behind durable queues with per-tenant and
per-customer limits. Introduce tenant provisioning and authorization independently
of UI workspace labels. Choose partitioning, replica and connection budgets only
after measured workload results; customer count alone is not a throughput model.

No claim of 10,000-customer or million-customer end-to-end readiness is supported
by this change. Database load and provider throughput verification remain open.

## Reproducible synthetic benchmark harness

The repository now includes `scripts/benchmark-capacity.mjs`. It creates a new
database named `ambassadors_capacity_test` on loopback PostgreSQL:54329, installs
the checked-in migrations in one transaction, inserts 10,000 deterministic
customers with representative runs, orders, cases, playbooks and events, captures
baseline plans before the bounded-read index migration, applies that managed
migration, captures `EXPLAIN (ANALYZE, BUFFERS)` plans again, and
runs concurrent server-side read loops. Per-query latency measures database statements only; it excludes the exact-count HTTP calls, request authentication, serialization and operator refresh fan-out. It writes raw JSON under
`output/capacity/<timestamp>/` and always drops only that disposable database.

Run a short smoke check with Node 24:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH node scripts/benchmark-capacity.mjs \
  --confirm-disposable-db=ambassadors_capacity_test \
  --duration-seconds=30 --concurrency=50
```

The harness is provider-free and does not exercise the Next.js HTTP path, real
Zapier/Twilio delivery, worker restart recovery, duplicate-purchase races,
cross-tenant isolation, backup/restore, or a 30-minute production-like run.
Its report is therefore measured synthetic database evidence only; passing its
latency numbers cannot be used as a 10,000-customer production-readiness claim.

CI runs the 30-second / 50-worker synthetic database smoke check and retains its raw worker statistics and before/after query plans with the commit-named release-evidence artifact. This automated smoke is separate from the 30-minute acceptance workload.
