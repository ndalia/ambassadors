# Zapier catalog updates

This local adapter changes price, sale status and ranking tags for an existing
catalog product. Current storefront and recommendation reads use the saved
values. A real change invalidates old recommendation authority; it does not send
a message, create an order or change a customer's permissions.

## Configure locally

Keep the dedicated integration credential in the ignored `.env.local` file:

```dotenv
AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED=true
AMBASSADORS_ZAPIER_TOKEN=<dedicated-random-token-at-least-32-characters>
```

Restart `npm run demo` after changing configuration. In the workspace, open
Catalog. Both staff roles can inspect current product values and recent source
receipts. Managers can copy the selected product's exact mapping ID and an event
template. The page never returns the credential.

## Read the revision, then submit the event

1. Read `GET /api/integrations/zapier/catalog/:productId/revision` with the header
   `Authorization: Bearer <dedicated-token>`. Use an exact mapped product ID, not a
   display name. This is the catalog source revision, not an inventory revision.
2. Send `POST /api/integrations/zapier/catalog-updates` with that header and JSON:

```json
{
  "eventId": "merchant-product-update-unique-123",
  "productId": "exact-existing-ambassadors-product-id",
  "occurredAt": "2026-10-29T12:00:00.000Z",
  "expectedRevision": 0,
  "patch": {
    "priceCents": 7400,
    "isSale": true,
    "tags": ["technical", "essentials"]
  }
}
```

Replace every example with the merchant's source values. Include only fields the
source owns, and use the original update timestamp with a timezone. Tags are
trimmed, lowercased, deduplicated and sorted. The source event ID must stay stable
across delivery retries. Do not include stock, artwork, identity, permission or
purchase fields.

## Inspect the receipt

An `applied` receipt advances the source revision and timestamp. `appliedFields`
lists values that actually changed. An empty list means the source event was
accepted but the product already matched; customer-agent brains do not advance
for that no-op. A change advances every existing customer's agent brain once,
while preserving historical tasks and provider evidence.

An exact normalized retry returns the original receipt. A changed payload with
the same event ID conflicts. Older source timestamps return `ignored_stale`.
Revision mismatch, future timestamps and edits outside the tracked integration
return a recorded `conflict`. `CATALOG_DRIFT` requires explicit reconciliation of
the canonical product and its source baseline; repeatedly changing the event ID
or revision does not repair it. Do not automatically force an overwrite.

The Catalog page shows current values separately from its latest twenty global
event receipts. Historical receipts are evidence of the event's outcome, not a
promise that its price is still current. Checkout always revalidates the current
server price, stock, budget and purchase authorization.

## Boundaries

The current adapter accepts authenticated loopback requests only. A cloud Zap
cannot reach localhost. A reachable deployment and a separate authenticated
network design are still required; do not expose the persona-switching local
workspace through a public tunnel.

Product creation, descriptive metadata/artwork and inventory reconciliation are
outside this adapter. Absolute stock snapshots need to account for local sales
before they can safely replace available quantities. Broad customer locking is
appropriate only for this small local workspace; a hosted rollout needs a
scalable catalog revision fence and independent verification.
