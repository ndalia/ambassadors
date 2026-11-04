# US pilot: mock Zapier order ingress and SMS-first A2UI

Updated: 2026-11-03

This is the smallest provider-free rehearsal for the first US business. The
order adapter accepts a merchant-reported `order.completed` fact for an
already-mapped Ambassadors customer. It does not create a checkout, charge a
card, decrement inventory, grant purchase authority, or send a message.
The selected workspace is Dew Edit, using the existing fictional skincare
scenario. The examples below use its `dew-lip-drop` catalog item.

## What is usable now

Run the local replay tool from the repository with Node 24:

```sh
node scripts/mock-zapier-order.mjs --dry-run \
  --artifact /private/tmp/dew-edit-maya-order.json \
  --product-id dew-lip-drop --paid-total-cents 2400
```

Dry-run is the default. It writes one owner-readable local artifact (by
default under the OS temporary directory), prints the exact JSON body, and
makes no network request. The artifact contains the derived stable `eventId`,
canonical body, and body digest. Re-running with the same artifact reuses the
same event ID, timestamp, and body; it never generates a new timestamp.

To use a named artifact and different mock order fields:

```sh
node scripts/mock-zapier-order.mjs \
  --artifact /private/tmp/ambassadors-maya-order.json \
  --external-order-id merchant-order-001 \
  --customer-id maya \
  --product-id dew-lip-drop \
  --quantity 2 \
  --paid-total-cents 4800 \
  --occurred-at 2026-10-28T12:00:00Z
```

The first artifact fixes the replay. Supplying a different value for an
existing artifact fails with an artifact-conflict message; choose a new path
for a separate mock order.

`--execute` is deliberately narrower than dry-run:

```sh
node scripts/mock-zapier-order.mjs \
  --execute \
  --origin http://127.0.0.1:3000 \
  --artifact /private/tmp/ambassadors-maya-order.json
```

Before making the request it requires local demo mode, the exact
`AMBASSADORS_APP_ORIGIN`, `AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED=true`, a
configured loopback Supabase service-role connection, and a private
`AMBASSADORS_ZAPIER_TOKEN` of at least 32 characters. The token is read only
from the server environment and is never accepted as a CLI argument, printed,
or put in a browser variable. Execute mode permits only an HTTP loopback
origin. It does not start Next, start a worker, create a retained server, seed
a database, or retry an uncertain request. If the app or environment is
missing, the command reports the missing prerequisite and exits.

The request goes to the dedicated provider-free mock route:

```text
POST /api/integrations/mock/order-events
```

The runner sends `Authorization: Bearer <private token>` and JSON only. It
intentionally sends no browser `Origin` or `Sec-Fetch-*` headers: the current
local integration guard requires the request URL to match the canonical
loopback origin and rejects browser-originated calls. The mock route performs
an additional server-side loopback `SUPABASE_URL` check and calls the existing
ingester with transport forced off. This remains safe even if Telegram,
workflow, or bot settings are accidentally enabled in the app environment.
The existing merchant route at `/api/integrations/zapier/order-events` is
unchanged and retains its separately gated server-derived transport behavior;
the mock runner never targets it.

## Zapier Professional setup (when a reachable HTTPS adapter is approved)

The current routes are local-only, so Zapier Cloud cannot reach
`127.0.0.1`. Do not expose or tunnel this endpoint for the pilot. Use the
mock runner above until a separately reviewed HTTPS deployment, migration,
rate limit, secret rotation plan, and tenant/customer mapping exist.

For that later staging step, Zapier Professional can use **Webhooks by
Zapier → Custom Request**:

1. Method: `POST`.
2. URL: the approved HTTPS `/api/integrations/zapier/order-events` URL, never a
   chat transcript or a local loopback URL. The `/api/integrations/mock/*`
   route is local-only and must not be exposed to Zapier Cloud.
3. Headers: `Authorization: Bearer <server-only token>` and
   `Content-Type: application/json`. Store the value in Zapier's private
   connection/configuration, not in a public field, task description, or
   browser bundle.
4. Body: map only the fields below from the merchant's completed-order event.
   Do not add `orgId`, `agentId`, `priceCents`, `chatId`, `contactId`, a
   discount, a policy, or a provider destination.

```json
{
  "eventId": "merchant-owned-stable-event-id",
  "kind": "order.completed",
  "externalOrderId": "merchant-order-001",
  "customerId": "maya",
  "productId": "dew-lip-drop",
  "quantity": 2,
  "paidTotalCents": 4800,
  "currency": "USD",
  "occurredAt": "2026-10-28T12:00:00Z"
}
```

The merchant must provide the stable event ID and order ID for a real
connection. Replaying an identical event returns the saved receipt; changing
the event's facts is a conflict. The server owns organization scope,
authorization, transport readiness, and all downstream policy checks.

## What the response means

An accepted response is a receipt-backed **merchant fact**. Its source is
`merchant_reported`. It is intentionally separate from Ambassadors'
simulated-commerce receipt:

| Mock Zapier order | Simulated commerce |
| --- | --- |
| Merchant says an order already completed | Ambassadors simulates an authorized checkout |
| Records history and an imported purchase fact | Creates the canonical demo purchase flow and commerce receipt |
| Does not quote a price, grant consent, or decrement inventory | Uses server-owned catalog, consent, budget, and inventory policy |
| Must not be counted as a simulated sale | Is eligible for the simulated-commerce demo metrics |

Receipt-linked follow-up decisions are still bounded by current customer
consent, contact binding, preference, and worker readiness. A mock ingress is
not proof that a customer message was delivered.

## SMS-first A2UI boundary

The first customer surface is SMS-oriented A2UI/action cards, but live SMS is
blocked in this pilot. It remains disabled until all of the following have
been separately verified: a registered Twilio account/sender or Messaging
Service, server-side Twilio configuration and callback origin, the private SMS
outbox migration and worker, and current customer consent/contact binding.
The mock Zapier runner never calls Twilio and never sends an SMS. A2UI can
render a pending/blocked action state while the operator reviews configuration;
it must not imply that a provider message was sent.

The mock path therefore needs no Zapier, Twilio, SMS, or payment subscription.
For eventual live operation, see `docs/36_SERVICE_PLAN_AND_COSTS.md` for the
separate Zapier/Twilio/hosting cost and enablement checklist.

## Durable worker activation procedure

The [worker design](ADR_SMS_WORKER_EXECUTION.md) adds execution for already
admitted one-message pilot intents. It does not admit marketing campaigns or
grant customer consent. Keep both `AMBASSADORS_SMS_NOTIFICATIONS_ENABLED` and
`AMBASSADORS_HOSTED_SMS_ENABLED` false until the release and sender gates pass.

For an approved local sender trial, use the exact loopback app origin, the
server-only Twilio configuration and a distinct random
`AMBASSADORS_SMS_WORKER_TOKEN`. Start the single-flight runner with:

```sh
npm run worker:sms -- --origin http://127.0.0.1:3008
```

The runner targets only `/api/internal/sms/run`; it accepts no recipient or
message text. A lost acknowledgment reuses the same run key. Stop it with
Ctrl-C. Do not place a credential in a command argument or enable this runner
as part of the provider-free mock-order walkthrough.

Hosted operation uses the separately gated, fixed `sms` queue and single-use
wake transport. It requires the managed SMS worker and scheduler migrations,
the exact production HTTPS target and verified server/provider configuration.
Reusable bearer scheduling is not supported for SMS. Configuration in source
is not evidence of an installed or functioning hosted schedule.
The prepared schedule wakes once per minute and each turn selects at most one
due intent. This bounded three-customer sender is not a bulk-campaign worker;
10,000-message budget estimates do not establish its throughput.

An ambiguous provider result or a process crash after send begins becomes
`unknown`; it must not be resent automatically. Investigate the signed callback
and provider evidence against the original intent and attempt. Known safe
Twilio 20429 throttling can retry with bounded backoff, at most three attempts,
while the original consent and expiry still permit it. `accepted`, `delivered`,
task completion and purchase remain distinct outcomes.

## Explicit customer notification request

The [customer admission flow](ADR_CUSTOMER_SMS_TASK_ADMISSION.md) adds a
separate action after hosted sign-in and one-message consent. With a verified
contact and configured sender, the customer selects **Request one demo SMS**.
The app creates one owned recommendation task and admits one notification;
the worker handles sending separately. The returned task link still requires
the same customer's sign-in and all later task/purchase approvals.

Consent alone never queues a message. Mock order imports still force transport
off and do not trigger this action. The public `/try` remains a browser-only
illustration and makes no task, SMS or commerce API calls.

An uncertain notification response exposes **Check existing SMS request**.
That action retains the original task, consent and mutation keys; it must not
create another task or switch to a replacement grant. The owner can recover
the existing receipt after expiry, revocation or sender disablement. Its
delivery state can progress, but its intent ID/task remain the same. An absent
replay still needs current consent and complete sender readiness before any
new admission.
