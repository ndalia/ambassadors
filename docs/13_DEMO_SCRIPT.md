# Three-minute demo: one relationship across sales, marketing, and support

Use two fictional customers, Priya and Jordan. Keep the storefront, staff workspace, and Telegram open separately. Run provider setup and one rehearsal before presenting; do not spend presentation time entering credentials or explaining protocol internals.

| Time | What to show | What it proves |
|---|---|---|
| 0:00–0:25 | Conversations: compare Priya's and Jordan's top three products, preferences and reasons. | Recommendations come from different saved customer context, current catalog, budget and stock. |
| 0:25–1:00 | Priya buys a piece in her storefront. Switch to her staff profile: the completed order appears and the bought piece leaves her next edit. Show the Telegram order update. | Sales activity changes the shared relationship immediately. |
| 1:00–1:40 | In Workflows, select Jordan and run Marketing. Open his Telegram product cards; tap Why this or More options. Contrast his relaxed/technical palette with Priya's statement/tailored edit. | Marketing is personalized and interactive, using the same governed context and real provider operations. |
| 1:40–2:25 | Select Priya and preview Support shipment recovery. Show the actual purchased item, same-color/shared-style alternatives, and a proposed goodwill price. | Support understands the order and taste instead of sending a generic apology. The scenario and goodwill offer remain a review preview. |
| 2:25–3:00 | Open Exception inbox as Operator. Select a prepared case, use the resolution notes, review and confirm. Show the saved receipt and proposed playbook awaiting Manager approval. | Human completion records evidence and creates a separately reviewed workflow improvement. |

Say: “Ambassadors connects sales, marketing and support around one customer relationship. What they buy, what they like and how they want to hear from us changes the next action.”

## Rehearsal checks

- Confirm Telegram is connected and the OpenAI key is configured; start one experience before presenting.
- Use the actual top-three lists shown now. Purchases change rankings; do not memorize static product names.
- Ensure Priya has a completed purchase before opening shipment recovery. The preview uses her latest completed order.
- If no workflow change is proposed, show that empty state honestly. Pausing a rule with eligible purchase activity creates an evidence-based activation proposal; manager approval persists the new revision.
- Keep implementation inspection collapsed. Use the separate storefront link, not a staff customer role.
- Run `npm run demo:inbox` immediately before presenting to prepare two operator cases. Use `-- --fresh` for a new batch after the fifteen-minute consent window or after resolving the samples; this does not reset existing activity.

## Current limits

Purchases are recorded in the local commerce engine. OpenAI and Telegram calls are live when configured. Shipment delay is an explicitly selected scenario, not a carrier integration; goodwill prices are proposals and do not change checkout prices. Model weights are not trained: improvement comes from purchase-aware ranking, structured outcomes and manager-reviewed rules/playbooks.
