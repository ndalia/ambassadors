# Presenter scripts

Use [the Dew Edit presenter script](25_PRESENTER_SCRIPT.md) for the skincare MVP.
The product workspace starts at `/growth`; `/demo` remains a compatibility link.
Setup and evidence are recorded in [the skincare runbook](24_SKINCARE_DEMO.md).

## Original Northline alternative

Use two fictional customers, Priya and Jordan. Keep the storefront, staff workspace, and Telegram open separately. Run provider setup and one rehearsal before presenting; do not spend presentation time entering credentials or explaining protocol internals.

| Time | What to show | What it proves |
|---|---|---|
| 0:00–0:25 | Conversations: compare Priya's and Jordan's top three products, preferences and reasons. | Recommendations come from different saved customer context, current catalog, budget and stock. |
| 0:25–1:00 | Priya buys a piece in her storefront. Switch to her staff profile: the completed order appears and the bought piece leaves her next edit. Show the Telegram order update. | Sales activity changes the shared relationship immediately. |
| 1:00–1:40 | In Workflows, select Jordan and run Marketing. Open his Telegram product cards; tap Why this or More options. Contrast his relaxed/technical palette with Priya's statement/tailored edit. | Marketing is personalized and interactive, using the same governed context and real provider operations. |
| 1:40–2:25 | Select Priya in Workflows, report a delay against her completed order, and propose one same-color item. Switch to Manager, review the fixed offer and approve it. | Support uses the order and customer context; a human approves the exact item, price, quantity and expiry. |
| 2:25–3:00 | Show the Telegram goodwill card, then open Priya's storefront and confirm the discounted item with fresh consent. Show the receipt and updated recommendations. | Support turns into a governed sales action, with one redemption and an auditable result. |

Say: “Ambassadors connects sales, marketing and support around one customer relationship. What they buy, what they like and how they want to hear from us changes the next action.”

## Rehearsal checks

- Confirm Telegram is connected and the OpenAI key is configured; start one experience before presenting.
- Use the actual top-three lists shown now. Purchases change rankings; do not memorize static product names.
- Ensure Priya has a completed purchase before opening shipment recovery. Select that order explicitly. Prepare the delay evidence and manager notes before presenting to keep the live flow short.
- If no workflow change is proposed, show that empty state honestly. Pausing a rule with eligible purchase activity creates an evidence-based activation proposal; manager approval persists the new revision.
- Keep implementation inspection collapsed. Use the separate storefront link, not a staff customer role.
- For an alternate operator-focused ending, prepare cases with `npm run demo:inbox` and show a resolution receipt and separately proposed playbook instead of redeeming the offer. Use `-- --fresh` after expiry or resolution; it preserves existing activity.

## Current limits

Purchases are recorded in the local commerce engine. OpenAI and Telegram calls are live when configured. Shipment delays are reported by an operator; no carrier integration is connected. Approved goodwill prices are enforced at checkout without changing catalog prices. Model weights are not trained: improvement comes from purchase-aware ranking, structured outcomes and manager-reviewed rules/playbooks.
