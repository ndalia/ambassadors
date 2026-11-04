# Additive triage and customer order history

Integrator-approved 2026-11-03. Existing list, case-work and latest-20 order-history
contracts remain unchanged.

`GET /api/v1/cases/triage/page` is a staff-only organization-wide read. It joins
case identity/state with the persisted case-work owner, severity, due time and
revision, without internal audit notes. It accepts search, case state, customer,
owner, severity and due filters. Missing case-work rows mean unassigned, normal
severity, no due date and revision zero. Items use case ID ascending order;
ordering is explicit in the UI rather than implying urgency ranking. Pages use
20 items by default, at most 50, a filter-bound opaque cursor, and an exact
filtered count. Due filters are current reads, not a historical snapshot.

Saved triage views store only validated filter preferences in the current
browser, scoped to staff identity. They are labelled browser-only and are not
shared team configuration or proof of real team provisioning.

`GET /api/portal/order-history/page` and the corresponding hosted
`/api/v1/portal/order-history/page` read the current customer's own order requests.
The current verified session determines identity; a mismatching customer query
is rejected. The additive response retains existing order/receipt entries and
adds a cursor, with default 20 and maximum 50 rows and an exact customer total.
Newest-first ordering uses exact database request timestamp and order ID, both
descending. Cursors preserve sub-millisecond precision and bind the organization
and customer. Concurrent changes can alter counts between requests; no snapshot
across pages is claimed. Merchant order facts remain separate from simulated
Ambassadors order receipts.
