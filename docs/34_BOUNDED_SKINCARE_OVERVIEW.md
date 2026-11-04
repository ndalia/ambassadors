# Bounded skincare overview

Updated: 2026-11-03

The existing staff-only `/api/v1/demo/skincare/overview` response retains all
required fields. `audience` now comes from tenant-bound exact database head
counts, independently of the comparison rows. VIP takes precedence over the
new-customer segment, matching the original grouping. Eligibility checks the
same consent and release-window predicates as `skincareDropAccess`.

Customer comparison reads select at most three beauty profiles, ordered by name
then unique ID. Recommendations are evaluated only for those profiles. Optional
repeated `customerId` query parameters select at most three distinct IDs. Missing
or non-beauty profiles are omitted; foreign-tenant rows cannot be returned.
`includePreviews=false` returns no comparison rows and performs no customer
recommendation work. Analytics uses that flag.

The additive `comparison: { limit: 3, total, hasMore }` field explicitly describes
the comparison bound. It does not describe a full customer directory. Growth
shows the number rendered against the organization audience and permits choosing
profiles already found by the sidebar's bounded server search.

The count queries run concurrently against current rows, not a shared database
snapshot. Concurrent profile changes can straddle these reads. This is a read-time
operational summary, not an immutable campaign audience or launch authorization.
Campaign launch must recheck each customer's current consent and eligibility.

## Verification and remaining gates

Repository tests prove exact head-count query shapes, tenant filters, three-row
limits, stable tie ordering, requested order, and fail-closed missing counts.
Service tests prove at most three recommendation calls, no recommendation calls
for analytics, and rejection of malformed comparison selections. Mounted UI tests
cover the bounded disclosure, preview changes and stale role responses.

These are adapter/service/UI checks, not a real 10,000-customer database capacity
result. The existing persisted outcome RPC still returns receipt history as one
JSON result; receipt-history pagination and incremental analytics projections
remain open. Exact count performance, indexes, payload sizes and profile-changing
concurrency must be measured in the isolated database workload before claiming
capacity readiness.
