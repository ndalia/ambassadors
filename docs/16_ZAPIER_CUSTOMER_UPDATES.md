# Zapier customer updates

This adapter accepts preference updates for an existing Ambassadors customer.
Saved styles, colors, size and budget feed the normal recommendation ranking.
It does not change messaging permission, consent, notes, purchases or identity.

## Local configuration

Keep these values in the ignored, private `.env.local` file:

```dotenv
AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED=true
AMBASSADORS_ZAPIER_TOKEN=<dedicated-random-token-at-least-32-characters>
```

Restart `npm run demo` after changing configuration. The launcher installs the
private event ledger without resetting existing customers or orders. In Customers,
select an existing customer and expand the Zapier source panel. The panel shows
configuration state, that customer's exact mapping ID and safe event receipts;
it never returns the token.

## Two steps in a Zap

Zapier supports custom JSON requests and authentication headers through its
[Webhooks action](https://help.zapier.com/hc/en-us/articles/8496326446989-Send-webhooks-in-Zap-workflows).
Use a dedicated connection credential, not a staff session or OpenAI key.

1. Read `GET /api/integrations/zapier/customers/:id/revision` with
   `Authorization: Bearer <dedicated-token>`. Map the exact Ambassadors customer ID
   from the CRM record; never infer it from a display name. The response's
   `data.revision` is the expected revision for the next step.
2. Send `POST /api/integrations/zapier/customer-updates` as JSON with the same
   authorization header. Use the source system's stable update/event ID and
   timezone-bearing `updated_at`, plus the revision returned above:

```json
{
  "eventId": "crm-update-unique-123",
  "customerId": "exact-ambassadors-customer-id",
  "occurredAt": "2026-10-28T22:00:00.000Z",
  "expectedRevision": 2,
  "patch": {
    "preferredStyles": ["technical"],
    "preferredColors": ["olive"],
    "size": "M",
    "budgetCents": 9000
  }
}
```

The values above are an example, not a ready-to-send current event. Omit any
preference field that the source does not own. Do not use the Zap execution time
in place of the original source update time.

## Outcomes and recovery

An `applied` receipt identifies the fields saved and the new context revision.
Current recommendations use that persisted context on their next read. The
customer editor retains unsaved form changes; open the current relationship view
to inspect the latest saved result.

The same event and payload replay the original receipt. Reusing an event ID with
different content conflicts. An event at or before the last applied source time
is `ignored_stale`. A revision mismatch, a newer manual context edit, or a future
source timestamp produces a recorded `conflict` and leaves preferences unchanged.
Review the source data and current context before intentionally submitting a new
event; do not automatically retry with a fresh revision to force an overwrite.

## Cloud connectivity

The current launcher and adapter accept loopback requests only. A cloud Zap cannot
reach this local endpoint. Local HTTP verifies the adapter; a live Zap requires a
separate authenticated deployment and an approved network/authentication design.
Do not expose the local persona-switching dashboard through a public tunnel.
