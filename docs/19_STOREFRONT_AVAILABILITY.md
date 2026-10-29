# Storefront availability

Each storefront product shows whether it is currently available online, in the
San Francisco store, or out of stock. A customer-specific authenticated read
refreshes this information every five seconds while the page is visible. The
snapshot exposes availability only, not inventory counts or merchant receipts.

Availability does not reserve a unit. The server checks stock, current price,
budget and authorization again when the customer submits an order. Store stock
may require fulfillment review; it does not promise pickup or immediate delivery.

When availability cannot be checked, product cards say so and prevent starting a
new checkout. The rest of the storefront remains readable, including existing
orders. Opening a checkout preserves the displayed item, approved amount,
confirmation and request keys when the catalog refreshes.

While the storefront session is open, an uncertain submitted order remains
recoverable through **Check previous order**, even when stock is now zero or unavailable. That attempt may
have consumed the last unit. Recovery uses the original item, amount and keys;
it does not create a replacement purchase.

The read endpoint is `GET /api/portal/catalog-availability?customerId=:id`. It
requires the customer storefront cookie and an exact customer match. It requires
the configured database and never substitutes illustrative fixture stock for
current availability. Existing catalog and checkout wire contracts are unchanged.
