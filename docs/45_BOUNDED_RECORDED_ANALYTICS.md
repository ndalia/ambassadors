# Bounded recorded Analytics

Recorded Analytics now requests one staff aggregate endpoint rather than
downloading full receipt history, recovery cases, dashboard totals and catalog.
The database returns complete scenario totals, seven zero-filled UTC daily
buckets and a receipt page of six by default (twenty maximum). Product names
travel on those bounded receipt rows.

Revenue requires a canonical simulated completed order with its bound run and
receipt. Offer association uses the latest preceding matching saved launch
recommendation; it does not establish incremental lift. Recovery value counts
distinct completed receipts from redeemed offers and remains inside total
revenue. Conversion uses purchase attempts created since scenario start and
canonical completions inside the same snapshot window.

Receipt cursors preserve microseconds and bind the tenant, scenario start and
database `asOf`. Inserts after that anchor are excluded. Existing source updates
and deletions can revise a later page; this is not an immutable financial report.
Refresh starts a new snapshot. The UI offers newer/older pages, preserves the
last successful view on errors, and rejects late responses across actor or
session changes. Illustrative impact remains a separate view.

The disposable SQL gate covers 1,024 qualifying receipts while returning only
twenty rows, plus exact totals, ties, deleted anchors, attribution, recovery
deduplication/status, canonical receipt shapes, privacy and role/tenant ACLs.
The built HTTP proof creates three real governed simulated checkout receipts,
compares page sizes and staff roles, traverses timestamp ties, checks customer
denial and confirms that GETs do not mutate persisted state. The release
manifest requires this evidence.

Exact aggregate queries still scan scenario history. This change bounds browser
transfer; it does not establish constant query cost, introduce asynchronous
projections, or complete catalog/history capacity work. The frozen legacy
overview remains available and must not be treated as bounded receipt history.
