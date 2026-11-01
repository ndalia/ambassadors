# MVP experience review — October 31, 2026

The evaluated scope is a local, seeded skincare workspace with simulated
commerce. Product screens present normal growth, shopping and operational work;
the presenter narrative lives separately in `docs/25_PRESENTER_SCRIPT.md`.

## What changed in this review

- Replaced the walkthrough-style landing screen with Growth: current launch,
  configurable customer comparisons, an explicit engagement action, and saved
  outcomes. `/demo` redirects to `/growth`.
- Added one explicit batch action to prepare every customer's canonical offer.
  A partial preview failure blocks launch recording. Recording a launch does
  not claim that customer messages were sent.
- Made the operator workspace action-focused, with customer approval, routine
  context and reserve fulfillment in view. Technical IDs and action history
  remain available behind expandable details.
- Kept a discreet sample-workspace disclosure and explicit simulated-purchase
  consent. Removed repeated presenter instructions and scaffold terminology.
- Verified one live Telegram experience: one intro and three original product
  photos accepted, one model explanation, one attempt. Subsequent Dew Edit/VIP
  message-copy improvements have mock coverage and were not resent.
- Investigated the operator loading issue during real UI capture. The API and
  active purchase approval were valid; a remount could discard a fast read and
  delay readiness until the next poll. The final verification record below
  identifies the regression coverage and result.

## Evidence and interpretation

| Experience | Required evidence |
| --- | --- |
| Growth and personalization | Canonical launch offers for all 12 profiles, distinct Maya/Jordan/Priya previews, saved source context |
| Loyalty and conversion | Server-enforced early access, explicit customer consent, authoritative price and a saved order receipt |
| Human review and improvement | Operator evidence, a separate manager decision, fresh second-customer consent and receipt-backed reuse |
| Support recovery | Correct historical order, fixed reviewed offer, customer-visible approval and redemption receipt |
| Messaging | Actual provider acceptance IDs and one saved model receipt; no claim of reading or delivery |
| Reliability | Replay/isolation tests, interrupted-read regression, responsive checks, production build and exact-head CI |
| Backup presentation | Original browser capture, scene/outcome evidence and a captioned export; any earlier verification clip labeled explicitly |

The twelve-person audience demonstrates shared personalization behavior. It is
not a production load benchmark. Matching saved offers are associations, and
simulated order value does not establish incremental revenue or retention lift.

## Current release boundary

This is suitable for a presenter-operated MVP with sample data. The local
production experience and the recorded story passed the final checks below. Public hosting, production identity/onboarding, cloud Zapier
connectivity and real payments remain separate release work. The app is left
with external effects disabled after the bounded verification so exploring or
replaying the recorded workflow cannot send additional messages automatically.

## Final checks and verdict

- Full Node 24 suite: **2,150 passed**, 109 environment-dependent skips.
- Production build and typecheck: passed.
- Two earlier fresh-seed HTTP rehearsals and the final production UI recording
  completed the same core story. The final recorded state contains three new
  orders, **$60.60 simulated order value**, one resolved case and one approved
  workflow reuse; two historical orders are excluded.
- Receipt lineage confirms both drop purchases match saved campaign offers.
  Customer consent, operator resolution and manager approval were real local
  persisted actions.
- Growth and storefront layouts checked at 375, 768 and 1440 pixels with no
  horizontal overflow.
- Backup: `output/dew-edit/final/dew-edit-demo.mp4`, approximately three minutes,
  silent with burned captions. Final receipt, historical verification label and
  outcome frames were inspected; the complete export decoded successfully.
- Live Telegram: one explanation, one intro and three product photos accepted in
  the earlier bounded run. Delivery and reading are unverified. Later copy
  polish was mock-tested without another send or model call.

The evaluation found and fixed an approval-loading lifecycle race and removed
repeated internal transport details from customer receipts. Orders now have a
clear confirmation with a compact no-payment disclosure. Five lifecycle
regressions cover remount, obsolete reads, explicit refresh and focus recovery;
all affected receipt tests passed. A recurring fake-SQL-process test stall was
removed at the mock boundary, with three focused passes and a full-suite pass.
No application timeout was raised to hide it.

No remaining must-fix finding was identified for the local presenter-operated
scope. This verdict does not establish production scalability, public access,
real payment processing, measured retention lift or incremental revenue. The
completed sample outcomes remain available in the running workspace, with all
external effects off. The previous live-send evidence is retained separately
from the reset recording database. Exact-head Linux CI and merge status belong
to the release pull request.


## Relationship-agent extension — November 1, 2026

The local product now has durable relationship objectives, bounded model planning,
reviewed customer/business context and one Manager-authorized recovery capability.
The final suite passed 2,429 tests (114 environment-dependent skips), typecheck
and production build. Two clean 40-case worker/database trials include canonical
model-plan handoff, replay/restart and authorization races; prior planner and
knowledge regression harnesses also pass.

A separate real built-app browser journey produced an agent draft, separate
Manager offer approval, fresh customer consent and a saved $12.60 simulated
purchase. Its next natural fifteen-minute wake observed the receipt and waited
without duplicate work. The retained workspace preserves its original objective,
reviewed note and all five orders/receipts. Root changed only Jordan's exact
presentation-only note sentence through the versioned context API.

The walkthrough also corrected irrelevant recovery panels, disabled-state
explanations, Manager approval navigation, online-versus-reserve stock copy,
routine-label wording, neutral loading copy and offer pluralization. New source
and outcome evidence fits phone/tablet/display widths. Sample/simulated labels
remain. These are recorded sample outcomes, not incremental revenue or measured
retention lift.

The core backup video and separate presenter script remain available. Historical
Telegram acceptance proof is archived under `output/dew-edit/take1/`; it is not a
fresh live-channel claim after scenario resets. The agent extension and hosted
compatibility boundaries are documented in `docs/32_GOVERNED_RECOVERY.md` and
`docs/31_HOSTED_READINESS.md`. Sends/payments remain off; a hosted invited release
still requires the documented migration, session, storefront and worker pass.
