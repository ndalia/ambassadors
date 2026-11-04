# ADR — paged merchant catalog and stock sources

Status: integrator-approved additive contract; implementation in progress.

The Catalog workspace currently consumes capped compatibility snapshots. Stock
filters only inspect their first 400 mappings, and both source RPCs project more
database data than their returned arrays require. New paged endpoints preserve
the source revisions, mapping templates and receipts needed by the workspace.
The frozen `/catalog-source`, `/stock-source`, catalog `Product[]` and external
agent APIs remain unchanged. Recommendation ranking retains its complete input.

| Endpoint | Parameters | Result |
| --- | --- | --- |
| `GET /api/v1/catalog-source/page` | `q`, `limit`, `cursor` | `Result<ZapierCatalogSourcePage>` |
| `GET /api/v1/stock-source/page` | Above plus `location`, `outOfStock` | `Result<ZapierStockSourcePage>` |

Both require staff authorization, server-derived tenant scope and `no-store`.
The types live in `src/contracts/source-pages.ts`. Limits default to 20 and
cannot exceed 50. Search trims and lowercases at the server boundary, matches
literal substrings in product names or IDs, and accepts at most 160 characters.
`%` and `_` have no wildcard semantics. Stock location defaults to `all` and
accepts only `all`, `ONLINE` and `SF-STORE`; `outOfStock` defaults to false.

Catalog order is `(name,id)` ascending. Stock order is
`(productName,productId,locationId)` ascending. Versioned opaque cursors bind
the tenant, source kind and all normalized filters to the last tuple key.
Malformed, foreign or differently filtered cursors fail closed. Exact filtered
`total` is independent of the current cursor; a one-row lookahead determines
`nextCursor`. Counts and quantities are live snapshots: changes between requests
can alter subsequent pages, and no frozen stock snapshot is promised.

SQL selects bounded keys before projecting products, source state or inventory
rows. An exact count can scan matching keys, but must not materialize the entire
product/source payload. Joins bind tenant and product identity and restrict stock
to the two canonical locations. Missing catalog state retains revision zero and
no source timestamp. Stock mappings without source state remain excluded, as in
the compatibility endpoint. Existing metadata, configuration flags, endpoint
templates and at most the newest 20 source receipts remain available on each
page, with the existing role/runtime boundaries.

The UI traverses one page at a time, searches and filters at the server, resets
its cursor stack when filters change, and labels mapping selectors as current
page choices. It preserves source-event templates and receipt explanations.
Polling refreshes the current query/page; stale session/query/page responses
cannot replace current state. Verification covers large fixtures, ties, exact
filtered counts, literal search, tenant isolation, source metadata, location and
zero-stock filters, missing mappings, ACLs, cursor scope and the consuming UI.
