# Zapier stock adjustments

The local stock adapter records explicit merchant stock movements for existing
products and locations. Receiving five units is `adjustment: 5`; removing two
units is `adjustment: -2`. It adds that movement to the current available quantity.
It does not import an absolute stock count.

## Configure and map

Set `AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED=true` in the ignored `.env.local`
and use the existing dedicated `AMBASSADORS_ZAPIER_TOKEN` (at least 32 characters).
Restart `npm run demo`. Catalog shows current stock per location and the latest
20 receipts. Managers can copy exact product/location mappings and an example
request. The page never exposes the token or writes stock.

The adapter accepts loopback requests only. A cloud Zap cannot reach localhost;
a hosted integration requires a separate authenticated deployment. Do not expose
the local persona-switching workspace through a public tunnel.

## Submit a stock movement

Read `GET /api/integrations/zapier/stock/:productId/:locationId/revision` with
`Authorization: Bearer <dedicated-token>`. Use an exact existing product ID and
`ONLINE` or `SF-STORE`. The response includes current `quantity` and `revision`.
The revision changes whenever canonical quantity changes, including checkout.

Send `POST /api/integrations/zapier/stock-adjustments` with the same authorization
header and a JSON body:

```json
{
  "eventId": "merchant-stock-movement-unique-123",
  "productId": "exact-existing-ambassadors-product-id",
  "locationId": "ONLINE",
  "occurredAt": "2026-10-29T18:00:00.000Z",
  "expectedRevision": 0,
  "adjustment": 5
}
```

Replace the example values with the original source movement, its occurrence
time, exact mapping, and the current revision. The source must provide a stable,
unique event ID for each movement. Retries of the same event must preserve its
entire payload, including expectedRevision. Adjustments must be nonzero integers
between -1,000,000 and 1,000,000. A distinct older movement can still apply; stock
movements are not discarded just because their timestamps arrive out of order.

## Resolve the receipt

An `applied` receipt records the quantity before and after the adjustment and the
new revision. Exact retries return the original receipt without applying twice.
Reusing an event ID with a different payload returns CONFLICT.

A recorded `conflict` has no stock or agent-brain effect. Its reason identifies a
revision mismatch, timestamp more than five minutes in the future, insufficient
stock, or integer quantity limit. Reconcile the source movement and current
quantity before submitting a new event ID with a fresh revision. Never blindly
retry a delta under new IDs: that can count one movement twice.

Successful adjustments invalidate existing agent recommendations. Subsequent
ranking reads current stock; checkout still checks current price, stock, budget,
and authorization. Stock adjustments never send messages, make purchases, or
change customer consent. Historical receipts describe the original outcome;
Catalog's current quantity can differ after a later purchase or adjustment.

## Current scope

Existing product/location mappings only. No product creation, absolute inventory
snapshots, stock reservation protocol, or live merchant connection is implied.
The private revision tables survive repeat installation without rebasing. Local
demo resets cascade their fixture data. Broad customer locking is suitable for
this small local workspace; a hosted rollout needs a scalable revision fence and
its own verification.

## Find stock shortages

Use **View stock by location** in Catalog to jump to the stock table. Search by
product name or exact mapping ID, narrow to online or San Francisco stock, and
select **Out of stock only** to find zero-quantity mappings. The count distinguishes
matching rows, loaded rows and the total source size; filters cover the loaded
snapshot, which is bounded to 400 mappings.

Refreshing stock preserves the filters and updates the matching rows. Filtering
the table does not change a Manager's selected product/location template or the
receipt history. No matching rows is different from an unavailable stock read;
a failed read keeps the last verified snapshot with its existing stale-state note.
