# Additive bounded run history

Integrator-approved 2026-11-03. The frozen `AgentRun` route remains compatible.
New `/api/v1/runs/:id/summary` and `/api/v1/runs/:id/events/page` routes let staff
screens avoid fetching an entire event history to display one trace.

`RunSummary` contains the existing run identity, customer, state, task and
optional receipt ID, without an events array. `RunEventPage` uses the existing
`Page<AgentEvent>` shape: items, exact total, next cursor and requested limit.
Default page size is 20 and maximum 50, with one server-side lookahead row.

Events sort by creation timestamp then immutable event ID, both ascending. The
opaque cursor binds the business and run, and retains the exact PostgreSQL
timestamp text so sub-millisecond ties cannot skip rows. Unknown or repeated
query parameters, invalid IDs and foreign-scope cursors are rejected. Counts and
items are current independent reads; multi-page snapshot isolation is not
claimed.

The server verifies the current staff session or the customer's ownership of
the run before reading events. Customer responses omit internal
`metadata.reviewEvidence`, preserving the existing customer projection. Staff
retain the review evidence required for Manager decisions. No response is
cached. Pagination is a read boundary and changes no purchase, approval or
workflow authority.

The trace UI labels the loaded count and total and provides explicit older/next
history traversal. Changing actor, run or source case invalidates pending reads
and clears the previous trace. A bounded first page must never be described as
the complete history when more events exist.
