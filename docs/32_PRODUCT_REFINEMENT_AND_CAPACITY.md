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

1. Replace remaining whole-table staff reads with server pagination and explicit
   counts. Current legacy customer, exception and playbook reads may encounter the
   Data API row cap. Client-side case paging is only a rendering bound.
2. Replace skincare overview's all-customer computation with aggregate analytics
   plus a bounded customer comparison query. Keep individual recommendations on
   demand. Do not fan out recommendation/model work during a staff page load.
3. Add an index appropriate for the directory's tenant and case-insensitive name
   prefix query, measured with EXPLAIN ANALYZE on realistic names. No schema or
   hosted index has been changed by this refinement.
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
