# Bounded recorded analytics

Integrator-approved 2026-11-04. Add a staff-only
`GET /api/v1/demo/skincare/analytics?limit=6&cursor=...` and the separate
`src/contracts/skincare-analytics.ts` contract. Existing overview contracts and
routes remain unchanged.

The database computes scenario-wide exact aggregates and seven zero-filled UTC
daily buckets, then returns only a receipt page (default six, maximum twenty).
The first page captures a database `asOf`; cursors bind that anchor, scenario,
tenant, and descending receipt timestamp/ID. Inserts after the anchor cannot
enter later pages. Updates to existing source facts can revise later snapshots;
this read is not an immutable financial report.

Only canonical completed simulated orders with bound receipts/runs contribute
to revenue. Attribution matches the latest preceding saved recommendation and
launched campaign for the same customer/product; it is association, not lift.
Recovery value counts distinct matching completed receipt IDs and remains a
subset of total revenue. Attempts use the same scenario window, replacing the
old all-time conversion denominator. Product names are returned on the bounded
receipt rows, avoiding an additional catalog transfer. Audience counts retain
the current beauty-profile and consent/release eligibility rules.

The recorded Analytics UI consumes only this endpoint. Illustrative impact
stays separate. No customer contact data, provider payloads, or executable
authority are added. SQL and HTTP tests must prove totals independent of page
size, timestamp ties, deleted anchors, tenant/role boundaries, snapshot upper
bounds, canonical status, attribution, recovery deduplication and bounded rows.
