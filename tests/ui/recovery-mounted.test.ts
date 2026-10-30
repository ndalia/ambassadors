// @vitest-environment happy-dom
import { StrictMode, act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PortalRecoveryOffers } from '../../src/components/PortalRecoveryOffers';
import { RecoveryApprovalQueue } from '../../src/components/RecoveryApprovalQueue';
import { RecoveryCasePanel } from '../../src/components/RecoveryCasePanel';
import { customerRecoveryOffer as offer, recoveryConsent, recoveryDetail, recoveryOrder, errorResponse, okResponse } from './recovery-fixtures';

const session = vi.hoisted(() => ({ persona: 'manager_demo' as string | null, workspaceRole: 'manager', selectedCustomerId: 'maya' }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
let root: Root;
let container: HTMLDivElement;
function button(label: string) { const found = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === label); if (!found) throw new Error('Missing button ' + label + '\n' + container.textContent); return found; }
async function click(label: string) { await act(async () => button(label).click()); }
async function checkbox() { await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()); }
async function enterNotes(text: string) {
  await act(async () => { const area = container.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text); area.dispatchEvent(new Event('input', { bubbles: true })); });
}
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); session.persona = 'manager_demo'; session.workspaceRole = 'manager'; session.selectedCustomerId = 'maya'; });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('requires a new one-item net-price approval and resets it when the server offer version or price changes', async () => {
  vi.useFakeTimers();
  let currentOffer = { ...offer, reviewNotes: 'INTERNAL STAFF NOTES MUST NOT RENDER' };
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path.includes('/recovery-offers?')) return okResponse({ customerId: 'maya', offers: [currentOffer] });
    if (path === '/api/portal/session') return okResponse({ customerId: 'maya' });
    if (path.includes('/consents')) return okResponse({ ...recoveryConsent, maxPriceCents: currentOffer.priceCents });
    if (path === '/api/portal/orders') return okResponse({ ...recoveryOrder, order: { ...recoveryOrder.order, receipt: { ...recoveryOrder.order.receipt!, totalCents: currentOffer.priceCents } } });
    throw new Error('Unexpected request ' + path);
  }); vi.stubGlobal('fetch', fetchMock);
  const onPurchased = vi.fn();
  await act(async () => root.render(createElement(StrictMode, null, createElement(PortalRecoveryOffers, { customerId: 'maya', onPurchased }))));
  expect(container.textContent).toContain('new one-item purchase'); expect(container.textContent).toContain('$80.10'); expect(container.textContent).not.toContain('INTERNAL STAFF NOTES');
  expect(button('Confirm new order').disabled).toBe(true);
  await checkbox(); expect(button('Confirm new order').disabled).toBe(false);
  currentOffer = { ...currentOffer, version: 3, priceCents: 7900 };
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.querySelector<HTMLInputElement>('input')!.checked).toBe(false); expect(button('Confirm new order').disabled).toBe(true); expect(container.textContent).toContain('$79.00');
  expect(fetchMock.mock.calls.filter((call) => call[0] === '/api/portal/orders')).toHaveLength(0);
  await checkbox(); await click('Confirm new order');
  expect(onPurchased).toHaveBeenCalledTimes(1);
  const consentCall = fetchMock.mock.calls.find((call) => (call[0] as string).endsWith('/consents'))!;
  const consentInput = JSON.parse(consentCall[1].body); expect(consentInput).toMatchObject({ customerId: 'maya', expectedVersion: 3 }); expect(consentInput).not.toHaveProperty('priceCents'); expect(consentInput).not.toHaveProperty('discountPercent');
  const orderInput = JSON.parse(fetchMock.mock.calls.find((call) => call[0] === '/api/portal/orders')![1].body); expect(orderInput).toMatchObject({ customerId: 'maya', productId: offer.product.id, qty: 1, authorizationToken: recoveryConsent.authorizationToken }); expect(orderInput).not.toHaveProperty('priceCents');
});

it('ignores a deferred previous-customer read after storefront switching', async () => {
  let resolveMaya: (value: Response) => void = () => {};
  vi.stubGlobal('fetch', vi.fn().mockImplementation((path: string) => path.includes('customerId=maya') ? new Promise<Response>((resolve) => { resolveMaya = resolve; }) : Promise.resolve(okResponse({ customerId: 'jordan', offers: [{ ...offer, id: 'jordan-offer', customerId: 'jordan', originalProductName: 'Jordan original item' }] }))));
  const onPurchased = vi.fn();
  await act(async () => root.render(createElement(PortalRecoveryOffers, { key: 'maya', customerId: 'maya', onPurchased })));
  await act(async () => root.render(createElement(PortalRecoveryOffers, { key: 'jordan', customerId: 'jordan', onPurchased })));
  await act(async () => resolveMaya(okResponse({ customerId: 'maya', offers: [offer] })));
  expect(container.textContent).toContain('Jordan original item'); expect(container.textContent).not.toContain(offer.originalProductName); expect(onPurchased).not.toHaveBeenCalled();
});

it('preserves a typed stock failure after refresh and does not invent a receipt or auto-retry the order', async () => {
  const fetchMock = vi.fn().mockImplementation(async (path: string) => path.includes('/recovery-offers?') ? okResponse({ customerId: 'maya', offers: [offer] }) : path === '/api/portal/session' ? okResponse({ customerId: 'maya' }) : path.includes('/consents') ? okResponse(recoveryConsent) : errorResponse('INSUFFICIENT_STOCK', 'Online stock is no longer available.'));
  vi.stubGlobal('fetch', fetchMock); const onPurchased = vi.fn();
  await act(async () => root.render(createElement(PortalRecoveryOffers, { customerId: 'maya', onPurchased })));
  await checkbox(); await click('Confirm new order');
  expect(container.textContent).toContain('Online stock is no longer available.'); expect(container.textContent).not.toContain('Offer redeemed'); expect(onPurchased).not.toHaveBeenCalled();
  expect(fetchMock.mock.calls.filter((call) => call[0] === '/api/portal/orders')).toHaveLength(1);
});

it('keeps disabled recovery sections hidden and stops background reads', async () => {
  vi.useFakeTimers(); const fetchMock = vi.fn().mockImplementation(async () => errorResponse('NOT_CONFIGURED', 'Recovery is disabled.')); vi.stubGlobal('fetch', fetchMock);
  const availability = vi.fn();
  await act(async () => root.render(createElement('div', null, createElement(PortalRecoveryOffers, { customerId: 'maya', onPurchased: vi.fn() }), createElement(RecoveryApprovalQueue), createElement(RecoveryCasePanel, { onAvailability: availability }))));
  const count = fetchMock.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(container.textContent).toBe(''); expect(fetchMock).toHaveBeenCalledTimes(count); expect(availability).toHaveBeenCalledWith(false);
});

it('shows recovery evidence read-only for an operator and never submits manager decisions', async () => {
  session.persona = 'operator_demo'; session.workspaceRole = 'operator'; const fetchMock = vi.fn().mockImplementation(async () => okResponse({ cases: [recoveryDetail.recoveryCase] })); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(RecoveryApprovalQueue)));
  expect(container.textContent).toContain(recoveryDetail.recoveryCase.delayEvidence); expect(container.textContent).toContain('Read-only. A manager applies'); expect(container.querySelector('form')).toBeNull(); expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('requires scope and notes for manager review, uses the offer version, and preserves failed decisions as pending', async () => {
  const fetchMock = vi.fn().mockImplementation(async (_path: string, init?: RequestInit) => init?.method === 'POST' ? errorResponse('CONFLICT', 'The offer changed. Refresh before reviewing.') : okResponse({ cases: [recoveryDetail.recoveryCase] })); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(RecoveryApprovalQueue)));
  expect(button('Approve offer').disabled).toBe(true);
  await enterNotes('Reviewed exact item, net total, evidence and expiry.'); await checkbox();
  expect(button('Approve offer').disabled).toBe(false);
  await click('Approve offer');
  expect(container.textContent).toContain('The offer changed. Refresh before reviewing.'); expect(container.textContent).toContain('proposed · version 1'); expect(container.textContent).not.toContain('Offer decision recorded: approved');
  const writes = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(writes).toHaveLength(1); expect(JSON.parse(writes[0][1].body)).toMatchObject({ decision: 'approve', expectedVersion: 1, reviewNotes: 'Reviewed exact item, net total, evidence and expiry.' });
});

it('reports only a selected completed order with evidence, then explicitly proposes a matched item with case CAS', async () => {
  session.persona = 'operator_demo'; session.workspaceRole = 'operator';
  const reported = { ...recoveryDetail, recoveryCase: { ...recoveryDetail.recoveryCase, state: 'reported', version: 1, offer: undefined } };
  const fetchMock = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/api/v1/recovery-cases?customerId=maya') return okResponse({ cases: [] });
    if (path.endsWith('/context')) return okResponse({ customer: { id: 'maya' }, purchaseHistory: [{ orderId: 'original-order', productName: 'Original Navy Trousers', totalCents: 9000, purchasedAt: '2026-10-28T20:00:00Z' }] });
    if (path === '/api/v1/recovery-cases' && init?.method === 'POST') return okResponse(reported);
    if (path.endsWith('/proposals')) return okResponse(recoveryDetail);
    throw new Error('Unexpected request ' + path);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(RecoveryCasePanel)));
  expect(button('Report shipment delay').disabled).toBe(true); expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
  expect(container.textContent).toContain('A new delay report records an order-update workflow.'); expect(container.textContent).toContain('Any matching-item goodwill offer is separate and requires manager approval.'); expect(container.textContent).not.toContain('Message accepted');
  await enterNotes('Customer reported that the shipment is five days late.'); await click('Report shipment delay');
  expect(container.textContent).toContain('Shipment delay reported.'); expect(container.textContent).toContain('Same navy color');
  await click('Propose for manager review');
  expect(container.textContent).toContain('Offer proposed for manager review. It is not available to the customer yet.');
  const writes = fetchMock.mock.calls.filter((call) => call[1].method === 'POST');
  expect(JSON.parse(writes[0][1].body)).toMatchObject({ orderId: 'original-order', delayEvidence: 'Customer reported that the shipment is five days late.' });
  expect(JSON.parse(writes[1][1].body)).toMatchObject({ productId: offer.product.id, expectedVersion: 1 });
  expect(JSON.parse(writes[1][1].body)).not.toHaveProperty('priceCents');
});

it('records manager approval and revocation only after explicit separate decisions with the current offer version', async () => {
  let record = recoveryDetail.recoveryCase;
  const fetchMock = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return okResponse({ cases: [record] });
    const revoke = path.endsWith('/revoke'); record = { ...record, state: revoke ? 'revoked' : 'approved', offer: { ...record.offer!, status: revoke ? 'revoked' : 'approved', version: revoke ? 3 : 2, approvedBy: 'manager_demo' } };
    return okResponse({ recoveryCase: record, matches: [] });
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(RecoveryApprovalQueue)));
  await enterNotes('Reviewed the exact offer and evidence.'); await checkbox(); await click('Approve offer');
  expect(container.textContent).toContain('Offer decision recorded: approved.'); expect(button('Revoke offer').disabled).toBe(true);
  expect(fetchMock.mock.calls.filter((call) => call[1].method === 'POST')).toHaveLength(1);
  await checkbox(); await click('Revoke offer');
  expect(container.textContent).toContain('Offer decision recorded: revoked.');
  const writes = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(writes).toHaveLength(2); expect(JSON.parse(writes[1][1].body)).toMatchObject({ expectedVersion: 2, reviewNotes: 'Reviewed the exact offer and evidence.' });
  expect(container.textContent).not.toContain('Shipment resolved'); expect(container.textContent).not.toContain('Replacement shipped');
});
