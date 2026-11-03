# Brand analytics

`/analytics` is the first staff navigation item and the root landing page.
The workspace logo and local staff-role selection also open Analytics.
Hosted customer sessions retain their existing owned-storefront redirect.
Team outcomes remains available at `/dashboard`.

The Dew Edit page reads existing staff-authorized overview, dashboard,
recovery-case, and catalog APIs. No mutation or wire contract is added.

The default Illustrative impact view uses the deterministic 30-day presentation
history in `src/fixtures/analytics-impact.ts`: 1,005 fictional orders totaling
$23,360, 17,174 sample sessions, and associated journey/fulfillment labels.
Revenue growth compares the final fifteen days with the first fifteen days;
sample purchase conversion divides orders by sample storefront sessions.
Revenue, source groups, funnel, repeat-customer order share and procedure reuse
are all derived from that same fixture. Its seeded label remains visible.
These records never enter the operational database, inventory, customer accounts,
message queues, or recorded receipt totals.

Recorded activity retains the definitions below. `/analytics?view=recorded`
opens it directly. The two data sources are never added together.

## Metric definitions

- Revenue through Ambassadors: saved simulated order value since the scenario
  start; provisioned historical receipts are excluded.
- Offer-linked revenue: receipts whose canonical overview includes a matching
  saved campaign offer. Association does not establish incremental revenue.
- Checkout conversion: completed purchase attempts divided by all recorded
  purchase attempts from the existing dashboard projection. This is all time,
  separately labeled from the revenue activity window. No attempts means no rate.
- Average order value: revenue divided by completed orders in the activity window.
- Revenue chart: seven UTC calendar days ending at the overview snapshot date,
  using receipts in that activity window.
- Recovery order value: redeemed recovery offers whose receipt is present in
  the same window, deduplicated by receipt ID. It is a subset of total revenue.
- Resolved fulfillment cases and approved workflow reuses: the existing
  scenario-window aggregates. No estimated human time savings are claimed.

Refresh reloads the read projections. A failed refresh preserves the dated last
successful snapshot; an initial failure shows no invented metrics. Staff-session
changes fence delayed reads. The receipt list shows the six latest outcomes
with expandable evidence and canonical catalog names where available.

Visitor conversion, incremental growth, retention lift, and ROI are not measured
by these APIs and are not presented as verified results. Purchases remain
simulated. Analytics requires the configured Dew Edit scenario; the local
read-only fixture mode has no fabricated analytics fallback.

## Verification

Mounted UI and calculation tests cover monetary totals, recovery deduplication
and scope, zero denominators, failed reads and retries, role changes, and late
responses. Navigation tests cover both staff roles and local/hosted modes.
Browser UI checks use controlled fixture API responses and cover the root
redirect, first active tab, refresh/error/empty states, receipt expansion, and
375/768/1440px layouts. These checks are not hosted-data or provider evidence.

## Maya's presentation loop

`/demo-loop` links the real governed experience control, Maya's staff profile,
the storefront address, role-appropriate exception/approval work, customer
replies, recovery and Recorded activity. It sends nothing on page load.
Keep customer and staff sessions in separate browser profiles. Telegram cards
open the owned storefront; every purchase still needs explicit customer consent.
Use a connected test chat for recommendations and transactional updates.

The loop may use an online product with no fulfillment exception. An existing
approved playbook may automatically handle a matching reserve-stock purchase;
do not disable it or change inventory merely to manufacture a new exception.
