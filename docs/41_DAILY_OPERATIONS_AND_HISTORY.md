# Daily triage and customer history

Updated 2026-11-03. This slice uses the existing single-business staff directory;
it does not provision real teams or grant new commercial authority.

## Staff triage

Open **Triage queue** from the workspace navigation. The queue is organization-wide
even when a customer is selected in the sidebar. Search case summaries, failure
codes or an exact case ID; optionally filter by customer ID, state, owner,
severity and due status. Results have exact filtered counts and 20 rows per page,
ordered by case ID ascending. This is an explicit stable order, not an urgency score.

The list joins persisted case-work state. A case without work state is unassigned,
normal severity, has no due date and revision zero. Due filters use current server
time: overdue includes the cutoff, scheduled is later, and no due date means null.
Internal audit notes are available only in the case-work detail, not in this list.
Open a case to claim, hand off, triage or add a note through the existing authorized
mutations; return to and refresh the queue to inspect the updated persisted fields.

Save up to ten named views in this browser. Only validated filter preferences are
stored, scoped to the staff identity and role. Views can be applied or deleted.
They are not shared team settings; clearing browser storage removes them.

## Customer order requests

The storefront order-request panel uses a new customer-owned cursor endpoint.
Older/Newer controls traverse server history without extending the browser's
purchase journal or executing a workflow. The current page refreshes every five
seconds while visible. A failed refresh labels any retained snapshot as historical;
if an older page fails, the customer can still return to the newest page.

The server uses exact request timestamps and order IDs in descending order,
preserving PostgreSQL microseconds at cursor boundaries. Counts are current reads,
not a cross-page snapshot. Session changes invalidate late responses. Merchant
facts remain separately labelled from canonical simulated order requests and receipts.
Hosted customers can inspect their own past orders after recommendation consent
is withdrawn; the existing local-demo storefront session rules remain unchanged.

## Verification

The required database runner includes the disposable triage and order-history
page suites. The built HTTP rehearsal checks persisted triage filters, staff-only
access, historical traversal, exact order identity and foreign-customer denial.
The release manifest rejects missing proof for either addition.

Run with Node 24:

```sh
npm run typecheck
npm run test:integration
npm run build
node scripts/verify-roadmap-http.mjs
```

The full roadmap capacity workload, hosted migration/rollout, team provisioning
and usability sessions remain separate gates. This document makes no live SMS,
real commerce or production-capacity claim.

Local regression results for this slice: 2,808 unit/UI tests passed, with 125
optional environment checks skipped; all 41 required database checks passed
across thirteen suites without skips. Typecheck passed. The combined PR's clean
CI artifact is the source-bound authority for build, HTTP and recovery evidence.
