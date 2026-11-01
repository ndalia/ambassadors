import { afterEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import { getPortalCatalogAvailability, getPortalCustomer, openPortalSession, purchasePortalProduct, updatePortalPreferences, type PortalPendingPurchase } from '../../src/lib/client/portal-api';
import type { Product } from '../../src/contracts';

const product: Product = { id: 'denim-wide-01', name: 'Wide Leg Denim', category: 'Denim', color: 'navy', tags: ['wide-leg'], priceCents: 8900, isSale: true, imageHint: '' };
const session = { customerId: 'maya', role: 'customer' };
const consent = { authorizationToken: 'scoped-approval-token', customerId: 'maya', productId: product.id, maxPriceCents: 8900, simulated: true, expiresAt: '2026-10-28T23:00:00.000Z' };
const order = { order: { orderId: 'order-1', run: { id: 'run-1', customerId: 'maya', state: 'completed' }, receipt: { id: 'receipt-1', productId: product.id, runId: 'run-1', totalCents: 8900, status: 'completed', simulated: true, kind: 'simulated_order', completedAt: '2026-10-29T18:00:00Z' } }, outreach: { status: 'failed', reason: 'Bot unavailable.' } };
function response(data: unknown) { return new Response(JSON.stringify({ ok: true, data }), { status: 200 }); }
function mismatch() { return new Response(JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Portal customer does not match this request.' } }), { status: 403 }); }
afterEach(() => vi.unstubAllGlobals());

it('opens only a separate portal session without switching the staff workspace role', async () => {
  const fetchMock = vi.fn().mockResolvedValue(response(session)); vi.stubGlobal('fetch', fetchMock);
  await openPortalSession('maya');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('/api/portal/session', expect.objectContaining({ method: 'POST', credentials: 'same-origin', body: JSON.stringify({ customerId: 'maya' }) }));
});

it('makes no request without explicit purchase confirmation', async () => {
  const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
  await expect(purchasePortalProduct('maya', product, false, { consentKey: 'consent-1', orderKey: 'order-1' })).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('reopens the displayed customer and binds both consent and order to that customer', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(response(session)).mockResolvedValueOnce(response(consent)).mockResolvedValueOnce(response(order));
  vi.stubGlobal('fetch', fetchMock);
  const result = await purchasePortalProduct('maya', product, true, { consentKey: 'consent-1', orderKey: 'order-1' });
  expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/portal/session', expect.objectContaining({ body: JSON.stringify({ customerId: 'maya' }) }));
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/portal/consents', expect.objectContaining({ body: JSON.stringify({ customerId: 'maya', productId: product.id, maxPriceCents: 8900, idempotencyKey: 'consent-1' }) }));
  expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/portal/orders', expect.objectContaining({ body: JSON.stringify({ customerId: 'maya', productId: product.id, qty: 1, authorizationToken: consent.authorizationToken, idempotencyKey: 'order-1' }) }));
  expect(result.order.receipt?.id).toBe('receipt-1');
  expect(result.outreach?.status).toBe('failed');
});

it('retains the same approval and order key when the user resumes an interrupted response', async () => {
  const pending: PortalPendingPurchase = { consentKey: 'consent-1', orderKey: 'order-1' };
  const fetchMock = vi.fn().mockResolvedValueOnce(response(session)).mockResolvedValueOnce(response(consent)).mockRejectedValueOnce(new Error('Disconnected')).mockResolvedValueOnce(response(session)).mockResolvedValueOnce(response(order));
  vi.stubGlobal('fetch', fetchMock);
  await expect(purchasePortalProduct('maya', product, true, pending)).rejects.toThrow('Disconnected');
  await purchasePortalProduct('maya', product, true, pending);
  expect(fetchMock.mock.calls.filter((call) => call[0] === '/api/portal/consents')).toHaveLength(1);
  expect(fetchMock.mock.calls[2][1].body).toBe(fetchMock.mock.calls[4][1].body);
});

it('fails closed without retry when another portal tab changes customer between consent and order', async () => {
  let cookieCustomer = 'maya';
  let completedOrders = 0;
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    const input = JSON.parse(init.body as string);
    if (path === '/api/portal/session') { cookieCustomer = input.customerId; return response(session); }
    if (path === '/api/portal/consents') { cookieCustomer = 'jordan'; return response(consent); }
    if (path === '/api/portal/orders') {
      if (input.customerId !== cookieCustomer) return mismatch();
      completedOrders++; return response(order);
    }
    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch', fetchMock);
  const pending = { consentKey: 'consent-1', orderKey: 'order-1' };
  await expect(purchasePortalProduct('maya', product, true, pending)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(completedOrders).toBe(0);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(pending.orderKey).toBe('order-1');
});

it('rejects an approval from another customer before submitting an order', async () => {
  const fetchMock = vi.fn().mockResolvedValue(response(session)); vi.stubGlobal('fetch', fetchMock);
  await expect(purchasePortalProduct('maya', product, true, { consentKey: 'consent-1', orderKey: 'order-1', consent: { ...consent, customerId: 'jordan', simulated: true } })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('binds context reads to the displayed customer and rejects a mismatched response', async () => {
  const fetchMock = vi.fn().mockResolvedValue(response({ customer: { id: 'jordan' } })); vi.stubGlobal('fetch', fetchMock);
  await expect(getPortalCustomer('maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(fetchMock).toHaveBeenCalledWith('/api/portal/customer?customerId=maya', expect.objectContaining({ method: 'GET' }));
});

it('reopens and binds preference changes to the displayed customer', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(response(session)).mockResolvedValueOnce(response({ customer: { id: 'maya' }, messagePreference: 'none' }));
  vi.stubGlobal('fetch', fetchMock);
  await updatePortalPreferences({ customerId: 'maya', messagePreference: 'none', idempotencyKey: 'preference-1' });
  expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/portal/session', expect.objectContaining({ body: JSON.stringify({ customerId: 'maya' }) }));
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/portal/preferences', expect.objectContaining({ method: 'POST', body: JSON.stringify({ customerId: 'maya', messagePreference: 'none', idempotencyKey: 'preference-1' }) }));
});

it('does not retry preference mutation if another customer session wins the race', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(response(session)).mockResolvedValueOnce(mismatch()); vi.stubGlobal('fetch', fetchMock);
  await expect(updatePortalPreferences({ customerId: 'maya', messagePreference: 'none', idempotencyKey: 'preference-1' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('rejects checkout workflow snapshots belonging to another customer before displaying them', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(response(session)).mockResolvedValueOnce(response(consent)).mockResolvedValueOnce(response({ ...order, order: { ...order.order, orderId: 'order-1' }, workflowJobs: [{ id: 'job-1', customerId: 'jordan', orderId: 'order-1' }] }));
  vi.stubGlobal('fetch', fetchMock);
  await expect(purchasePortalProduct('maya', product, true, { consentKey: 'consent-1', orderKey: 'order-1' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('reads customer-bound availability without stock quantities or mutation and rejects a mismatched customer', async () => {
  const snapshot = { customerId: 'maya', checkedAt: '2026-10-29T18:00:00Z', products: [{ productId: 'cardigan', onlineAvailable: false, storeAvailable: true }] };
  const fetchMock = vi.fn().mockResolvedValue(response(snapshot)); vi.stubGlobal('fetch', fetchMock); expect(await getPortalCatalogAvailability('maya')).toEqual(snapshot);
  expect(fetchMock).toHaveBeenCalledWith('/api/portal/catalog-availability?customerId=maya', expect.objectContaining({ method: 'GET', credentials: 'same-origin', cache: 'no-store' }));
  fetchMock.mockResolvedValue(response({ ...snapshot, customerId: 'jordan' })); await expect(getPortalCatalogAvailability('maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  fetchMock.mockResolvedValue(response({ ...snapshot, products: [{ productId: 'cardigan', onlineAvailable: 'yes', storeAvailable: false }] })); await expect(getPortalCatalogAvailability('maya')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});
