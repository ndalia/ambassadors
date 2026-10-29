import { afterEach, expect, it, vi } from 'vitest';
import { openPortalSession, purchasePortalProduct, updatePortalPreferences, type PortalPendingPurchase } from '../../src/lib/client/portal-api';
import type { Product } from '../../src/contracts';

const product: Product = { id: 'denim-wide-01', name: 'Wide Leg Denim', category: 'Denim', color: 'navy', tags: ['wide-leg'], priceCents: 8900, isSale: true, imageHint: '' };
const consent = { authorizationToken: 'scoped-approval-token', customerId: 'maya', productId: product.id, maxPriceCents: 8900, simulated: true, expiresAt: '2026-10-28T23:00:00.000Z' };
const order = { order: { run: { id: 'run-1' }, receipt: { id: 'receipt-1', totalCents: 8900 } }, outreach: { status: 'failed', reason: 'Bot unavailable.' } };
function response(data: unknown) { return new Response(JSON.stringify({ ok: true, data }), { status: 200 }); }
afterEach(() => vi.unstubAllGlobals());

it('opens only a separate portal session without switching the staff workspace role', async () => {
  const fetchMock = vi.fn().mockResolvedValue(response({ customerId: 'maya', role: 'customer' }));
  vi.stubGlobal('fetch', fetchMock);
  await openPortalSession('maya');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('/api/portal/session', expect.objectContaining({ method: 'POST', credentials: 'same-origin', body: JSON.stringify({ customerId: 'maya' }) }));
});

it('makes no order request without explicit confirmation', async () => {
  const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
  await expect(purchasePortalProduct(product, false, { consentKey: 'consent-1', orderKey: 'order-1' })).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('uses scoped consent and server price, and preserves completed purchase when follow-up fails', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(response(consent)).mockResolvedValueOnce(response(order));
  vi.stubGlobal('fetch', fetchMock);
  const result = await purchasePortalProduct(product, true, { consentKey: 'consent-1', orderKey: 'order-1' });
  expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/portal/consents', expect.objectContaining({ body: JSON.stringify({ productId: product.id, maxPriceCents: 8900, idempotencyKey: 'consent-1' }) }));
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/portal/orders', expect.objectContaining({ body: JSON.stringify({ productId: product.id, qty: 1, authorizationToken: consent.authorizationToken, idempotencyKey: 'order-1' }) }));
  expect(result.order.receipt?.id).toBe('receipt-1');
  expect(result.outreach?.status).toBe('failed');
});

it('retains consent and idempotency key after an interrupted order response', async () => {
  const pending: PortalPendingPurchase = { consentKey: 'consent-1', orderKey: 'order-1' };
  const fetchMock = vi.fn().mockResolvedValueOnce(response(consent)).mockRejectedValueOnce(new Error('Disconnected')).mockResolvedValueOnce(response(order));
  vi.stubGlobal('fetch', fetchMock);
  await expect(purchasePortalProduct(product, true, pending)).rejects.toThrow('Disconnected');
  await purchasePortalProduct(product, true, pending);
  expect(fetchMock.mock.calls.filter((call) => call[0] === '/api/portal/consents')).toHaveLength(1);
  expect(fetchMock.mock.calls[1][1].body).toBe(fetchMock.mock.calls[2][1].body);
});

it('saves customer messaging control through the separate portal API', async () => {
  const fetchMock = vi.fn().mockResolvedValue(response({ messagePreference: 'none' }));
  vi.stubGlobal('fetch', fetchMock);
  await updatePortalPreferences({ messagePreference: 'none', idempotencyKey: 'preference-1' });
  expect(fetchMock).toHaveBeenCalledWith('/api/portal/preferences', expect.objectContaining({ method: 'POST', body: JSON.stringify({ messagePreference: 'none', idempotencyKey: 'preference-1' }) }));
});
