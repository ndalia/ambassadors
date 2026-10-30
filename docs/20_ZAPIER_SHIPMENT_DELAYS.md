# Merchant shipment delays

This adapter records a shipment delay for an existing merchant-reported purchase
and creates one plain transactional notification decision. It uses the merchant
purchase fact directly. It does not manufacture an Ambassadors checkout order or
authorize a discounted recovery purchase.

## Configuration

Set `AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED=true` in server configuration and
use the existing private `AMBASSADORS_ZAPIER_TOKEN`. The capability defaults off.
The normal local database, durable worker and Telegram configuration are required
for sending. Keep credentials server-side; no token appears in setup templates.

The endpoint is `POST /api/integrations/zapier/shipment-delay-events`. The local
adapter accepts authenticated loopback server requests, rejects browser Origin
requests, and cannot be reached directly by a cloud Zap. Cloud connectivity needs
a reachable deployment with its own reviewed configuration; no tunnel is created
by this integration.

First record the purchase through the existing `order.completed` adapter. Then
send only:

```json
{
  "eventId": "carrier-delay-event-001",
  "kind": "shipment.delayed",
  "externalOrderId": "merchant-order-001",
  "occurredAt": "2026-10-30T12:00:00.000Z"
}
```

Replace IDs and timestamp with source values. Do not include customer, product,
recipient, contact, price, discount or consent fields. The server derives those
bindings from the recorded order. Use the integration Bearer credential in the
Authorization header, outside browser code.

## Receipts and retry behavior

An unknown order returns HTTP 409 with code CONFLICT and details
`{reason:"PURCHASE_FACT_REQUIRED",retryable:true}`. It writes no accepted event or
notification, so the original payload can retry after the purchase arrives.

A recorded delay creates one logical delay, event receipt and notification
atomically. Receipt IDs identify the purchase fact, logical delay and notification.
The staff merchant-order source shows these records separately from purchase
confirmation and recommendation outcomes.

- Exact event replay returns its original receipt. Changing a recorded event's
  payload conflicts.
- Another event ID for the same order and millisecond timestamp returns
  duplicate_delay, preserving the first notification and deadline.
- A different timestamp for an order with a recorded logical delay returns
  DELAY_SCOPE_CHANGED. This version supports one delay per imported order.
- More than five minutes in the future returns EVENT_TIME_IN_FUTURE.
- A timestamp before the recorded purchase returns DELAY_BEFORE_PURCHASE.
- Valid old events are recorded, but notification eligibility ends 24 hours after
  the original delay timestamp. Expired decisions are skipped with REQUEST_EXPIRED.

Configuration and delivery readiness are not event identity. Enabling transport
later, changing the event ID, or replaying a request does not turn a saved skipped
or uncertain decision into a fresh send. Enable the intended configuration before
creating a new source event for verification.

## Customer messaging and operator review

The notice uses factual plain text about the original merchant order/item. It
contains no invented ETA, offer, discount, recommendation, purchase action or
operator evidence. It creates no agent/model work. Customers who permit order
updates may receive it; no-messages preference, withdrawn consent, changed contact
or bot, expired deadline and disabled transport prevent fresh effects.

Only the exact captured contact revision is eligible. The system never substitutes
a newly linked destination for queued work. Known Telegram acceptance is retained
even after lease or policy changes; uncertain provider outcomes do not resend
automatically.

A customer can use Reply on an accepted notice. Exact bot/chat/message evidence
attributes the turn to the saved customer and logical delay, then the existing
operator inbox and response thread handle it. Plain messages without proven
source attribution do not guess the customer from the chat alone.

The staff source is bounded: 20 delays, 20 delay-event receipts and 40 notification
decisions. These lists are independent. A record absent from the current snapshot
is not proof that a decision or provider acceptance does not exist.
