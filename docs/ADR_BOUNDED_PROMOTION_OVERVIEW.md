# Bounded promotion preparation

Integrator-approved 2026-11-04. Add staff-only
`GET /api/v1/demo/skincare/promotion-overview` with the same validated optional
customer IDs (at most three) and `includePreviews` flag as the existing overview.
The separate `SkincarePromotionOverview` contract retains campaign, audience,
freshness and bounded customer previews; it contains no receipt history.

Promotion preparation must not call the unbounded outcome-state RPC. Shared
preview preparation may be extracted from the existing service, while retaining
the frozen overview route and complete historical shape for compatibility.
The Promotions page uses this new read for preparation and the bounded Analytics
endpoint for recorded totals and paged receipts. Comparison changes must not
silently widen scope or download historical receipts.

This bounds browser transfer and per-page preview evaluations. It does not
silently cap the catalog used for deterministic recommendation ranking, nor
claim that all internal historical/catalog reads have been optimized.
