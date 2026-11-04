# Core read inventory

Updated 2026-11-04. This records the principal data paths inspected for the first
10,000-customer milestone. It is not proof that every legacy/protocol RPC is
bounded. Unbounded or internally capped paths remain explicit release gates.

| Read path | Tenant/filter/order | Response bound | Index / plan evidence | Remaining work |
| --- | --- | --- | --- | --- |
| `customers/page` | `org_id`, literal case-insensitive name prefix; ID ascending cursor | 20 default, 50 maximum plus one lookahead; independent exact count | `(org_id,id)` and name trigram GIN; actual `ILIKE` page/count plans retained by benchmark | Hosted skew/Unicode, late cursors and HTTP latency |
| `cases/page` | `org_id`, state/open, customer, exact ID or summary/failure substring; ID ascending | 20/50 plus lookahead; independent exact count | `(org_id,state,id)`; pending-page plan retained | Keyword/customer-filter plan coverage and realistic history |
| `playbooks/page` | `org_id`, status/source case; ID ascending | 20/50 plus lookahead; independent exact count | `(org_id,status,id)`; proposed-page plan retained | Source-case query plan and retained-version growth |
| Case triage | `org_id`, case state/customer/search and current owner/severity/due; case ID ascending | 20 default/50 maximum plus lookahead and exact filtered total; no audit notes | Joined private current-work state; org/case and covering work indexes | Mixed HTTP plans/skew and real team provisioning |
| Skincare audience | `org_id`, beauty/segment/consent/launch eligibility | Five scalar exact counts from one service-only SQL aggregate | One tenant-scoped scan replaces five HEAD/count requests; same segment/VIP/consent/launch predicates | Fresh combined CI load, query plans and hosted count cost |
| Skincare comparisons | `org_id`, optional selected IDs, beauty; name then ID | At most three profiles and recommendation evaluations | Customer primary key/tenant filter | Catalog/history/receipt costs below |
| Promotion preparation | Staff, `org_id`, at most three selected IDs or default beauty profiles | Campaign/audience scalars; at most three customers with three recommendations each; no outcome history | Shares bounded comparison reads, skips the unbounded state RPC; one launch catalog lookup and one request-local stock snapshot for all previews | Full catalog ranking and fresh per-customer context/feedback/history costs remain; full HTTP load still required |
| Customer detail | `org_id`, exact customer ID | One customer | Primary key, `(org_id,id)` | Include the actual Auth/HTTP path in acceptance |
| Storefront identity picker | Local demo uses authorized personas plus the exact selected profile; hosted identity stays fixed | At most four choices; no customer-directory request during bootstrap | No directory SQL query; selected profile uses its exact owned read | Legacy local `/api/portal/customers` compatibility shape remains unbounded; it is no longer a storefront consumer |
| Legacy customers/cases/playbooks routes | `org_id`, name or creation time | No explicit SQL limit; Data API cap may truncate | Existing primary/state indexes | Frozen shapes retained; consumers must migrate to additive pages |
| MCP catalog search | `org_id`, literal normalized substring across name/category/color/tags; name/ID order | At most 30 products; exact total; offset at most 10,000 | `(org_id,name,id)`; filter/count still scans matching catalog data | Large-catalog plans and hosted latency remain unmeasured |
| Candidate product revalidation | `org_id`, 0–5 unique validated product IDs; Telegram card validation uses at most three ranked IDs and callback validation one ID | At most five products and ten ONLINE/SF-STORE inventory rows | Product primary key and inventory product/location keys; rejects unrelated returned rows | Recommendation candidate generation remains separate and unbounded |
| Current skincare launch | `org_id`, non-null `beauty->>launch`; `(name,id)` order | One product, independent of full catalog transfer | Managed partial `(org_id,name,id)` index excludes missing/JSON-null launches; synthetic 10k plan selects the launch through the partial index | Hosted large-catalog plans; this does not bound recommendation ranking |
| Merchant catalog source page | `org_id`, literal name/ID search; `(name,id)` | 20 default/50 maximum products plus lookahead; exact filtered count and newest 20 source receipts | Existing product name/ID and receipt indexes; product/source projection follows bounded keys | Hosted plans, skew and integration onboarding |
| Merchant stock source page | `org_id`, literal name/ID, canonical location and zero-stock filters; `(name,productId,locationId)` | 20/50 mapped inventory rows plus lookahead; exact filtered count and newest 20 receipts | Existing inventory/source-state/receipt keys; canonical joins bind tenant/product/location | Hosted plans and live-stock churn across pages |
| Catalog and inventory | `org_id`, catalog; all stock locations joined in memory | No explicit result bound | Product primary key; unique `(org_id,product_id,location_id)` | Recommendation candidate strategy and remaining frozen Product[] callers; do not silently cap ranking input |
| Run summary/events page | `org_id`, authorized run/customer; exact timestamp then ID ascending | One summary; 20/50 events plus lookahead and exact count | Managed `(org_id,run_id,created_at,id)`; bounded event SQL plan retained | Full HTTP load and historical retention; legacy `getRun` remains compatible/unbounded |
| Portal order history | `org_id`, session customer; exact request time/ID descending cursor | 20 default/50 maximum plus lookahead and exact customer total; legacy latest-20 route preserved | Managed `(org_id,customer_id,created_at,id)`; bounded page selection precedes receipt/outcome projection | Full mixed workload and realistic retained history; merchant facts remain separate |
| Merchant source | `org_id`, exact customer | 20 facts, 20 receipts, 40 notifications; optional 20 delay facts/receipts | Existing private source indexes | Full historical cursor and ordering/retention coverage |
| Relationship outcomes | `org_id`, 24-hour window; five attention items | Scalar counts and at most five attention rows | Existing RPC aggregation | Measure scans and incremental projections |
| Recorded Analytics | `org_id`, scenario start through anchored `asOf`; canonical order/run/receipt and prior recommendation joins | Exact aggregates, seven UTC buckets, six default/twenty maximum receipt rows plus lookahead | Managed receipt `(org_id,created_at,id)` and recommendation `(org_id,customer_id,generated_at,id)` indexes; real SQL gate includes 1,024 receipts | Measure aggregate cost under retained history; asynchronous projection and export remain open |
| Legacy skincare recorded outcomes | `org_id`, scenario start; receipt/order/recommendation joins | Frozen receipt array remains unbounded | Existing receipt/order indexes | Compatibility endpoint retained; migrate remaining consumers rather than silently cap it |

`scripts/benchmark-capacity.mjs` writes raw before/after query plans, fixture and
migration hashes, database size and per-query latency distributions. The first
fixture measurement showed customer count, customer-order detail and run-event
history benefited from the proposed indexes. These were single synthetic runs;
no timing assertion or production capacity conclusion follows from them. The
same six indexes are now an official-CLI-generated managed migration, and the
benchmark applies that file rather than creating duplicate experimental indexes.

Most paged reads use current count/item queries. Customer pages and joined
triage/recovery reads use a single RPC snapshot. Analytics additionally fixes
an `asOf` upper bound across receipt pages. Concurrent updates/deletes can still
change totals between pages; these are not immutable historical reports.
Immutable ID cursors avoid offset drift. Staff reads are no-store, and customer
history still requires session ownership and review-evidence redaction.
