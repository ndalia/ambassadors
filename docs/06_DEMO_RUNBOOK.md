# 06 — Product runbook

## Dew Edit accelerator scenario

Start the isolated skincare scenario with Node.js 24:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo -- --scenario=skincare
```

Open `http://127.0.0.1:3016/demo`. This scenario uses only the fixed local
`ambassadors_skincare_demo` database, separate PostgREST ports and `.next-skincare`
build output. Starting it preserves the existing Northline database and processes.
Ordinary restarts preserve Dew Edit activity too.

Use the three-minute story in `docs/13_DEMO_SCRIPT.md` and the full rehearsal
instructions in `docs/24_SKINCARE_DEMO.md`. The skincare brand, catalog and
customers are fictional; purchases are simulated and receipt-backed.

Reset **only when this scenario's saved activity may be discarded**:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo -- --scenario=skincare --reset-only
```

Clear this scenario origin's browser storage before presenting a fresh story.
Do not run the apparel reset command against the skincare database.

## Original Northline scenario

Start with `PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo`. State persists across restarts. The staff workspace, customer storefront, and Telegram chat are separate surfaces over the same saved customer relationship.

1. Open `/customers` as Operator. Create a fictional customer, add styles, colors, budget and context, and record their permission for model recommendations. Inspect the visible ranking factors and select another customer without changing staff role.
2. Open Conversations. Start an experience for that customer. The system creates and advances a persisted task, ranks eligible catalog products, saves OpenAI explanations when configured, and sends Telegram product cards. Use Why this, Choose this, and More options on the phone. A choice records interest; it does not buy.
3. Open the customer's storefront in a separate tab. Review their edit, explicitly approve one item, and confirm the purchase. The canonical commerce engine determines price, consent, stock and exception handling. This MVP records simulated commerce; Telegram and configured OpenAI calls are real provider operations.
4. Return to the staff customer profile. Completed orders appear in history and change subsequent recommendations. Change the storefront's message choice to Order updates only or No messages and inspect the saved preference in the staff profile.
5. Open Workflows. Review the purchase confirmation and personalized follow-up definitions, contact policy and persisted recent activity. Switch to Manager to explicitly pause, activate or apply an evidence-based proposal. Promotional recommendations require proactive messaging permission; no messages blocks both workflows.
6. For an exception, use Maya's Wide Leg Denim path: online stock starts at zero while SF store stock exists. The Operator inbox exposes the saved failure and structured resolution. A manager reviews any resulting playbook proposal in Approvals before it can be reused.
7. Review Intelligence and Team outcomes for event-derived requests, completed outcomes, failures and approved playbook reuse. An empty state is valid when no matching activity exists.

## Verification boundaries

- A2UI support is the implemented v0.9.1 Text, Column and Button catalog, adapted to Telegram inline controls. External A2A/MCP proof uses the official-client scripts in `src/server/README.md`.
- Telegram receipts record provider acceptance, not reading or delivery. Ambiguous sends do not auto-retry.
- Ranking and workflow guards are deterministic. The model writes explanations; it cannot change policy or authorize purchases.
- Workflows and dynamic customer setup currently use the isolated local database. Hosting and payment processing require separate setup.

## Repeat a rehearsal

Only when saved activity may be discarded, run `npm run demo -- --reset-only` and clear saved workflow links in the browser. This resets fictional commerce data in the dedicated local database. Do not reset during an ongoing review of real provider receipts.
