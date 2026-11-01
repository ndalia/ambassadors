import { afterEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import { decideRecoveryOffer, getRecoveryCases, proposeRecoveryOffer, reportRecoveryCase, revokeRecoveryOffer } from '../../src/lib/api-client';
import { getPortalRecoveryOffers, purchasePortalProduct, purchasePortalRecoveryOffer, type PortalPendingPurchase } from '../../src/lib/client/portal-api';
import { customerRecoveryOffer as offer, recoveryConsent, recoveryDetail, recoveryOrder, recoveryProduct, errorResponse, okResponse } from './recovery-fixtures';

afterEach(() => vi.unstubAllGlobals());
it('uses governed staff APIs with evidence, CAS versions, notes and caller keys without supplying prices', async () => {
  const fetchMock = vi.fn().mockImplementation(async (path: string) => okResponse(path.includes('?') ? { cases: [] } : recoveryDetail)); vi.stubGlobal('fetch', fetchMock);
  await getRecoveryCases('maya');
  await reportRecoveryCase({ orderId: 'original-order', delayEvidence: 'Verified delay evidence.', idempotencyKey: 'report-key' });
  await proposeRecoveryOffer('case/1', { productId: recoveryProduct.id, expectedVersion: 2, idempotencyKey: 'propose-key' });
  await decideRecoveryOffer('offer/1', { decision: 'approve', expectedVersion: 1, reviewNotes: 'Reviewed exact item and net price.', idempotencyKey: 'review-key' });
  await revokeRecoveryOffer('offer/1', { expectedVersion: 2, reviewNotes: 'The customer no longer needs this.', idempotencyKey: 'revoke-key' });
  expect(fetchMock.mock.calls.map((call) => call[0])).toEqual(['/api/v1/recovery-cases?customerId=maya', '/api/v1/recovery-cases', '/api/v1/recovery-cases/case%2F1/proposals', '/api/v1/recovery-offers/offer%2F1/decision', '/api/v1/recovery-offers/offer%2F1/revoke']);
  const bodies = fetchMock.mock.calls.slice(1).map((call) => JSON.parse(call[1].body));
  expect(bodies[2]).toEqual({ decision: 'approve', expectedVersion: 1, reviewNotes: 'Reviewed exact item and net price.', idempotencyKey: 'review-key' });
  expect(bodies.every((body) => !('priceCents' in body) && !('discountPercent' in body))).toBe(true);
});

it('rejects cross-customer recovery reads and blocks purchase without explicit approval or availability', async () => {
  const fetchMock = vi.fn().mockResolvedValue(okResponse({ customerId: 'maya', offers: [{ ...offer, customerId: 'jordan' }] })); vi.stubGlobal('fetch', fetchMock);
  await expect(getPortalRecoveryOffers('maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  const pending = { consentKey: 'consent-key', orderKey: 'order-key' };
  await expect(purchasePortalRecoveryOffer('maya', offer, false, pending)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  await expect(purchasePortalRecoveryOffer('jordan', offer, true, pending)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  await expect(purchasePortalRecoveryOffer('maya', { ...offer, canPurchase: false }, true, pending)).rejects.toMatchObject({ code: 'CONFLICT' });
  await expect(purchasePortalRecoveryOffer('maya', { ...offer, expiresAt: new Date(0).toISOString() }, true, pending)).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('uses only offer version for special consent and refuses a consent price different from the approved UI total', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(okResponse({ customerId: 'maya' })).mockResolvedValueOnce(okResponse({ ...recoveryConsent, maxPriceCents: 8900 })); vi.stubGlobal('fetch', fetchMock);
  await expect(purchasePortalRecoveryOffer('maya', offer, true, { consentKey: 'consent-key', orderKey: 'order-key' })).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/portal/recovery-offers/offer-1/consents', expect.objectContaining({ body: JSON.stringify({ customerId: 'maya', expectedVersion: 2, idempotencyKey: 'consent-key' }) }));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each(['ordinary', 'recovery'])('recovers a lost %s consent response only on a later explicit confirmation without recovering the secret', async (kind) => {
  const pending: PortalPendingPurchase = { consentKey: 'original-consent', orderKey: 'original-order' };
  let consentCalls = 0;
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/api/portal/session') return okResponse({ customerId: 'maya' });
    if (path.includes('consents')) { consentCalls++; if (consentCalls === 1) throw new Error('Response lost'); if (consentCalls === 2) return errorResponse('CONFLICT', 'Credential already issued.', { reason: 'CREDENTIAL_ALREADY_ISSUED' }); return okResponse(kind === 'ordinary' ? { ...recoveryConsent, maxPriceCents: 8900 } : recoveryConsent); }
    if (path === '/api/portal/orders') return okResponse(recoveryOrder);
    throw new Error('Unexpected request');
  }); vi.stubGlobal('fetch', fetchMock);
  const buy = (confirmed: boolean) => kind === 'ordinary' ? purchasePortalProduct('maya', recoveryProduct, confirmed, pending) : purchasePortalRecoveryOffer('maya', offer, confirmed, pending);
  await expect(buy(true)).rejects.toThrow('Response lost');
  expect(pending.consentKey).toBe('original-consent');
  await expect(buy(true)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  expect(pending.consentKey).not.toBe('original-consent'); expect(pending.orderKey).not.toBe('original-order');
  expect(fetchMock.mock.calls.filter((call) => call[0] === '/api/portal/orders')).toHaveLength(0);
  const requestCount = fetchMock.mock.calls.length;
  await expect(buy(false)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' }); expect(fetchMock).toHaveBeenCalledTimes(requestCount);
  await buy(true);
  const consentBodies = fetchMock.mock.calls.filter((call) => (call[0] as string).includes('consents')).map((call) => JSON.parse(call[1].body));
  expect(consentBodies[0].idempotencyKey).toBe(consentBodies[1].idempotencyKey);
  expect(consentBodies[2].idempotencyKey).not.toBe(consentBodies[1].idempotencyKey);
});

it('preserves the known offer consent and exact order key after an unknown order response', async () => {
  const pending: PortalPendingPurchase = { consentKey: 'consent-key', orderKey: 'order-key' };
  let orders = 0;
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/api/portal/session') return okResponse({ customerId: 'maya' });
    if (path.includes('consents')) return okResponse(recoveryConsent);
    orders++; if (orders === 1) throw new Error('Order response unknown'); return okResponse(recoveryOrder);
  }); vi.stubGlobal('fetch', fetchMock);
  await expect(purchasePortalRecoveryOffer('maya', offer, true, pending)).rejects.toThrow('Order response unknown');
  expect(pending.orderSubmitted).toBe(true); expect(pending.orderKey).toBe('order-key'); expect(pending.consent?.authorizationToken).toBe(recoveryConsent.authorizationToken);
  await purchasePortalRecoveryOffer('maya', offer, true, pending);
  const writes = fetchMock.mock.calls.filter((call) => call[0] === '/api/portal/orders');
  expect(writes[0][1].body).toBe(writes[1][1].body);
  expect(fetchMock.mock.calls.filter((call) => (call[0] as string).includes('consents'))).toHaveLength(1);
});

it.each(['ordinary', 'recovery'])('clears a known invalid %s consent only for the next explicit confirmation while preserving unknown outcomes', async (kind) => {
  const initialConsent = kind === 'ordinary' ? { ...recoveryConsent, maxPriceCents: 8900 } : recoveryConsent;
  const pending: PortalPendingPurchase = { consentKey: 'expired-consent-key', orderKey: 'expired-order-key', consent: initialConsent };
  let orders = 0;
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/api/portal/session') return okResponse({ customerId: 'maya' });
    if (path.includes('consents')) return okResponse({ ...initialConsent, authorizationToken: 'fresh-approval-token' });
    orders++; if (orders === 1) return errorResponse('CONSENT_REQUIRED', 'The approval expired. Confirm this purchase again.');
    return okResponse(recoveryOrder);
  }); vi.stubGlobal('fetch', fetchMock);
  const buy = (confirmed: boolean) => kind === 'ordinary' ? purchasePortalProduct('maya', recoveryProduct, confirmed, pending) : purchasePortalRecoveryOffer('maya', offer, confirmed, pending);
  await expect(buy(true)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  expect(orders).toBe(1); expect(pending.consent).toBeUndefined(); expect(pending.orderSubmitted).toBe(false);
  expect(pending.consentKey).not.toBe('expired-consent-key'); expect(pending.orderKey).not.toBe('expired-order-key');
  const count = fetchMock.mock.calls.length;
  await expect(buy(false)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' }); expect(fetchMock).toHaveBeenCalledTimes(count);
  await buy(true);
  expect(orders).toBe(2);
  const writes = fetchMock.mock.calls.filter((call) => call[0] === '/api/portal/orders').map((call) => JSON.parse(call[1].body));
  expect(writes[0].authorizationToken).toBe(initialConsent.authorizationToken);
  expect(writes[1].authorizationToken).toBe('fresh-approval-token'); expect(writes[1].idempotencyKey).not.toBe(writes[0].idempotencyKey);
});
