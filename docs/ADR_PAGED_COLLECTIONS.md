# Additive cursor reads for staff collections

Decision: retain existing frozen array endpoints and introduce authenticated,
staff-only `GET /api/v1/customers/page`, `/api/v1/cases/page`, and
`/api/v1/playbooks/page`. The additive DTOs live in
`src/contracts/pagination.ts`.

Each response uses the existing `Result` envelope with data
`{ items, total, nextCursor, limit }`. `limit` defaults to 20 and accepts 1–50.
`nextCursor: null` means the current traversal has no known following page.
Every hosted row query requests at most `limit + 1` records. The independent
HEAD count queries return no rows and count the full tenant-filtered selection,
without the cursor predicate. Counts are not inferred from a capped response.

Filters:

| Collection | Filters |
| --- | --- |
| Customers | `q`: case-insensitive name prefix, up to 80 characters |
| Cases | `q`: case-insensitive substring of summary/failure code or an exact UUID ID; `status`: pending/in_progress/resolved/open (`open` means pending or in_progress); `customerId`; exact `id` |
| Playbooks | `status`: proposed/approved/rejected; `sourceCaseId` |

All collections use ascending immutable unique ID order. This is a deterministic
directory traversal, not a chronology, relevance ranking or severity ordering.
Duplicate names/timestamps do not create cursor ties. Deleted anchors do not
invalidate traversal because continuation compares IDs rather than loading the
anchor. A concurrent insert after the anchor may appear; one before it requires
refreshing the first page. State changes can move records into or out of a
filtered traversal. Counts and rows are current independent reads, not an atomic
snapshot; the count may therefore change between requests or concurrent edits.

Cursors are versioned, bounded, and bound to the collection, tenant and all
filters. They are traversal hints, not authorization tokens: tampering never
removes the server's tenant filter or staff check. Unknown/duplicate query
parameters, invalid statuses and invalid configured-database UUIDs return 400.
Search rejects control characters and `*` (a PostgREST wildcard alias); percent,
underscore, quotes and backslashes are escaped so they cannot expand the search.
Responses retain `Cache-Control: no-store`.

This change adds no new mutation or authority and does not expand the existing
constant single-business authorization model into multi-tenant provisioning.
It does not establish production capacity. The 10,000-row adapter tests verify
bounded queries and pagination semantics; real database query plans, indexes,
steady load, failover and cost measurements remain release gates.
