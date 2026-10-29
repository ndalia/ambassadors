# 09 — Local setup

## Tools
Node.js 24; npm; an isolated Supabase project for persisted database-backed scenarios. Without database configuration, the UI uses read-only fixtures.

## First boot

For the prepared local machine, use the one-command persisted demo:

```bash
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo
```

This requires the installed PostgreSQL service on `127.0.0.1:54329`, `psql` on PATH, and PostgREST (the prepared binary is detected at `/private/tmp/ambassadors-postgrest/postgrest`; otherwise use `AMBASSADORS_POSTGREST_BIN`). It creates and seeds only `ambassadors_demo_20261028` on first boot, then starts PostgREST, its URL-prefix adapter, and Next.js at `http://127.0.0.1:3000`. Local fulfillment approvals and their verification deliberately require this exact database and port; alternative `AMBASSADORS_LOCAL_PGPORT` values are not supported for this storyline. No hosted credentials are required; generated session and service credentials remain in the startup process environment. Stop with Ctrl+C; database state is retained.

For a fresh storyline while the app is running:

```bash
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo -- --reset-only
```

Clear saved workflow links in the browser after resetting. Reset removes only the fictional commerce scenario data in this dedicated demo database. `--reset` resets before starting services. Do not reset while reviewing saved customer activity.

For manual server configuration instead:

```bash
npm ci
cp .env.example .env.local
npm run dev -- --hostname 127.0.0.1 --port 3000
```
Open `http://127.0.0.1:3000` or `/landing.html`. For current backend behavior and required server-only settings, see [`src/server/README.md`](../src/server/README.md).

## Separate staff and customer experiences

The staff workspace uses Operator and Manager roles. Operators handle customer context, conversations and exceptions; managers review approvals, workflows and operational outcomes. The selected customer is independent of the staff role. `/shop/:customerId` is a separate storefront with its own HttpOnly session cookie; opening or switching it does not replace the staff session.

Create a customer from `/customers`, save their preferences and context, and explicitly record permission for model recommendations. Saved context drives deterministic ranking. Completed purchases add preference signals and remove recently bought items from current recommendations. The storefront can choose recommendations and updates, order updates only, or no messages.

Storefront product cards also offer **More like this** and **Not for me**. A saved like adds at most twelve similarity points; multiple liked items never stack those points. Not for me excludes only that exact item from the personal edit. **Your feedback → Clear** undoes either choice, including hidden items. The operator profile shows read-only choices and the numeric explicit-feedback factor. These votes do not edit the customer's profile or messaging permissions. Recommendations change only after matching saved-feedback and ranked-context revisions load.

Feedback invalidates old recommendation authority through the agent brain revision. Every recommendation intro/card has a final task/version/brain authorization check before Telegram dispatch; calls already authorized or in flight cannot be retracted. Accepted intro evidence is saved before any later card work. Feedback controls remain separate from checkout and create no order, model run or outgoing message.

Offline feedback checks run with `npm run eval:recommendations`. Database coverage is in `tests/server/recommendation-feedback-regression.sql`. The actual lock-order check is `node scripts/verify-local-feedback-concurrency.mjs --customer-id CUSTOMER_ID --product-id PRODUCT_ID --confirm-rollback-check`; both feedback/preference orders roll back and do not call providers.

Pending store fulfillment appears in the owning customer's storefront. If the original approval expired, the customer can confirm the same item, quantity and total again for fifteen minutes. This records permission on the existing order; the Operator completes fulfillment separately. The exception inbox shows current approval state and links to the exact storefront request. Prices that changed, missing stock, insufficient budget and inconsistent bindings remain blocked. Replaying an approval record never extends its expiry.

The rollback regression is `tests/server/fulfillment-approvals-regression.sql`. With an existing eligible expired case, the real two-session check is `node scripts/verify-local-fulfillment-approval-concurrency.mjs --case-id CASE_UUID --confirm-rollback-check`. It rolls back every transaction and performs no provider calls; it verifies lock ordering rather than committed competing purchases.

## Live reasoning and Telegram

Save `OPENAI_API_KEY` in the private `.env.local` file for live explanation generation. The server uses the official OpenAI endpoint with `gpt-5.4-mini`, `store: false`, and bounded output. Catalog filtering, ranking, prices, consent and purchases remain server-controlled. Without a key, the deterministic recommendation path remains available.

Create a Telegram bot with BotFather, save `TELEGRAM_BOT_TOKEN`, set `AMBASSADORS_LOCAL_TELEGRAM_ENABLED=true`, and restart the launcher. It discovers the configured bot's public username using `getMe`. Customer-owned connections do not require a global `TELEGRAM_CHAT_ID`.

In a customer's storefront, create a ten-minute Telegram link, open it in Telegram and press Start, then return to the same browser and choose **Finish connecting**. Telegram verification alone does not activate the connection. The private link is shown only once; after a reload or lost response, choose **Create a new link**. The customer can change which messages the chat may receive or disconnect it. Their existing message preference still applies, so connecting a chat never opts them into recommendations.

For the shared fictional-persona walkthrough, `npm run telegram:connect` can save a single private `TELEGRAM_CHAT_ID`. The launcher creates explicit shared connections only for Maya, Jordan and Priya; new customers do not inherit that destination. Revoking or replacing a connection persists across ordinary restarts. A full reset removes these choices and restores the seeded storyline. Every shared-chat message identifies its fictional customer. The launcher's single private polling worker receives connection proofs and inline-button actions; no public webhook is needed.

Conversations starts a persisted task, prepares its recommendations, saves live reasoning when configured, and sends interactive product cards. The web renderer and Telegram adapter use canonical A2UI v0.9.1 messages. Buttons can explain a product, choose it, request more options, or advance/cancel a task. Choosing a product never approves a purchase. Receipts mean provider acceptance, not delivery or reading. Ambiguous provider outcomes do not resend automatically.

## Authentication mode
`AMBASSADORS_AUTH_MODE=local` with `AMBASSADORS_LOCAL_DEMO=true` enables loopback-only demo personas and the environment-configured agent demo token. For hosted login, set `AMBASSADORS_AUTH_MODE=supabase`, set `AMBASSADORS_APP_ORIGIN` to the exact app origin, and configure `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` in the server environment. Non-loopback hosted origins require HTTPS. Loopback HTTP may be used for local backend-only end-to-end tests in supabase mode against real Supabase Auth; that does not enable local personas. Keep the service-role key server-only; hosted users must have a server-side role binding. Hosted A2A/MCP uses customer-issued persisted delegations. There is no public signup or client-selected role.

## Database-backed demo
1. Create a **demo-only** Supabase project.
2. Apply all current SQL files under `supabase/migrations/` in filename order.
3. Populate the server-only `.env.local` settings from `src/server/README.md` and restart.
4. Export `AMBASSADORS_DEMO_DATABASE_URL` in the shell, then run `npm run seed -- --confirm-demo-reset`. This reset command uses the process environment (not `.env.local`), requires `psql`, and applies `scripts/seed.sql` after checking the demo schema and tenant.

After a full database reset, clear localStorage for the demo origin before repeating the browser walkthrough; launch state and saved run links live in the browser and survive a database reset. Set `AMBASSADORS_DEMO_URL` explicitly to the URL and port where the demo server is running when using verification scripts.

## Common pitfalls

To populate two actionable operator examples without resetting existing activity:

```bash
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo:inbox
```

Open `/operator` as Operator. The examples use the canonical order engine to
create persisted fulfillment exceptions for fictional Maya and Jordan. Repeating
the command reuses the same sample attempts. Purchase consent lasts fifteen
minutes; use `npm run demo:inbox -- --fresh` explicitly for a new rehearsal batch
after expiry or resolution. This only touches the isolated loopback database and
does not send provider messages or reset customer activity.

- Node.js 24 is required by the local launcher; this machine's shell defaults to Node.js 20, so use the explicit PATH above.
- The build and local launcher use Webpack because Turbopack's CSS worker cannot bind its required port in this restricted environment.
- Missing database configuration: the UI reads fixtures and mutations return `NOT_CONFIGURED`.
- Missing migrations on a configured database: requests return database errors and do not fall back to fixtures.
- A2A is a separate protocol surface, not `/api/v1`.
- Conversations uses first-party customer-agent APIs; verify external A2A/MCP separately with the official-client scripts documented in `src/server/README.md`.
- A2UI v0.9.1 covers the implemented Text, Column and Button catalog; it does not imply support for every A2UI component.
- Human learning means narrow approved playbooks, not live fine-tuning.

Workflows provides two runnable examples: a completed purchase triggers its
confirmation/follow-up policies, and staff can send a personalized promotional
edit for the selected customer. Shipment recovery starts with an operator-reported
delay against a completed order and ranks same-color alternatives. A separate
manager can approve a fixed 10%, one-item, 24-hour goodwill offer. The customer
then gives fresh consent for the discounted purchase in their storefront; the
original order continues separately. The durable notification respects proactive
contact permission. Carrier events and real payment processing remain separate
integrations. The local launcher enables recovery unless
`AMBASSADORS_RECOVERY_OFFERS_ENABLED=false` is explicitly set.

Customer replies appear in their own staff inbox. In Telegram, reply to a specific
recommendation, product card, order confirmation or recovery-offer message from
the bot. Plain messages without a reply reference are not assigned to a customer,
including in the shared workspace chat. The source contact must still be active.
An Operator records review or resolution notes; a Manager can inspect. Copying a
reply and opening customer context does not save preferences automatically. The
launcher enables this private local feature unless
`AMBASSADORS_CUSTOMER_REPLIES_ENABLED=false` is set.

In a selected incoming reply, an Operator can write a support response and send
it to that exact Telegram thread. Reviewed or resolved incoming turns can still
be answered. One outgoing response is recorded per incoming turn; a customer's
next reply starts the next turn. The supervised worker alternates support and
purchase queues. It rechecks consent, current contact and messaging policy before
sending. Unknown provider outcomes need attention and never automatically resend.
Response delivery does not resolve the incoming reply or edit preferences.
Disable new support sends with `AMBASSADORS_OPERATOR_REPLIES_ENABLED=false`;
existing response history remains readable. The global Telegram flag also gates
sending.

The Zapier preference adapter requires explicit enablement and a separate private
Bearer token. Its setup and event-recovery contract are in
[Zapier customer updates](16_ZAPIER_CUSTOMER_UPDATES.md). It updates existing
customer preferences without changing channel permission or sending messages.
