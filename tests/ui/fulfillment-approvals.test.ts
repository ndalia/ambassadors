// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import { PortalFulfillmentApprovals } from '../../src/components/PortalFulfillmentApprovals';
import { approvePortalFulfillment, getPortalFulfillmentApprovals } from '../../src/lib/client/portal-api';
import { getCasePurchaseApproval } from '../../src/lib/api-client';
import type { FulfillmentApproval, FulfillmentApprovalReceipt } from '../../src/contracts';

const approval: FulfillmentApproval = { caseId: '11111111-1111-4111-8111-111111111111', orderId: '22222222-2222-4222-8222-222222222222', customerId: 'maya', product: { id: 'cardigan-cream-01', name: 'Soft Knit Cardigan', color: 'cream' }, quantity: 1, unitPriceCents: 6800, totalCents: 6800, location: 'SF-STORE', consentReference: '33333333-3333-4333-8333-333333333333', expiresAt: '2026-10-29T07:00:00Z', approvalStatus: 'expired', canApprove: true, blockedReason: null };
const activeApproval: FulfillmentApproval = { ...approval, approvalStatus: 'active', consentReference: '44444444-4444-4444-8444-444444444444', expiresAt: '2026-10-29T08:15:00Z', canApprove: false, blockedReason: 'ACTIVE_APPROVAL' };
const receipt: FulfillmentApprovalReceipt = { id: '55555555-5555-4555-8555-555555555555', caseId: approval.caseId, orderId: approval.orderId, customerId: 'maya', totalCents: 6800, expiresAt: activeApproval.expiresAt!, simulated: true };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
const fail = (code: string, message: string) => new Response(JSON.stringify({ ok: false, error: { code, message } }), { status: 409, headers: { 'Content-Type': 'application/json' } });
const list = (cases: FulfillmentApproval[], customerId = 'maya') => ok({ customerId, cases });
const session = (customerId = 'maya') => ok({ customerId, role: 'customer', expiresAt: '2026-10-30T00:00:00Z', simulated: true });
let root: Root;
let container: HTMLDivElement;
function button(label: string) { const found = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === label); if (!found) throw new Error('Missing button ' + label + '\n' + container.textContent); return found; }
async function click(label: string) { await act(async () => button(label).click()); }
async function check() { await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()); }
function render(customerId = 'maya') { return createElement(PortalFulfillmentApprovals, { key: customerId, customerId }); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T08:00:00Z')); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('encodes reads and rejects foreign customer or case scope instead of accepting a fallback', async () => {
  let current = { customerId: 'maya', cases: [approval] };
  const fetchMock = vi.fn().mockImplementation(async () => ok(current)); vi.stubGlobal('fetch', fetchMock);
  await getPortalFulfillmentApprovals('maya'); expect(fetchMock.mock.calls[0]).toEqual(['/api/portal/fulfillment-approvals?customerId=maya', { method: 'GET', credentials: 'same-origin', cache: 'no-store' }]);
  current = { customerId: 'maya', cases: [{ ...approval, customerId: 'jordan' }] }; await expect(getPortalFulfillmentApprovals('maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  current = { customerId: 'jordan', cases: [] }; await expect(getPortalFulfillmentApprovals('maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  fetchMock.mockImplementation(async () => ok({ ...approval, caseId: 'another-case' })); await expect(getCasePurchaseApproval(approval.caseId)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});

it('requires explicit confirmation before a portal mutation and submits only the original consent reference', async () => {
  const fetchMock = vi.fn().mockImplementation(async (path: string) => path === '/api/portal/session' ? session() : ok(receipt)); vi.stubGlobal('fetch', fetchMock);
  const command = { customerId: 'maya', expectedConsentReference: approval.consentReference!, approved: false, idempotencyKey: 'fixed-approval' };
  await expect(approvePortalFulfillment(approval.caseId, command)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' }); expect(fetchMock).not.toHaveBeenCalled();
  await approvePortalFulfillment(approval.caseId, { ...command, approved: true });
  expect(fetchMock.mock.calls[0][0]).toBe('/api/portal/session'); expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ customerId: 'maya' });
  expect(fetchMock.mock.calls[1][0]).toBe('/api/portal/fulfillment-approvals/' + approval.caseId); expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ...command, approved: true }); expect(JSON.parse(fetchMock.mock.calls[1][1].body)).not.toHaveProperty('totalCents');
});

it('shows exact existing scope and requires a checkbox before recording approval, then refreshes without placing an order', async () => {
  let current = approval;
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => path === '/api/portal/session' ? session() : init.method === 'POST' ? (current = activeApproval, ok(receipt)) : list([current])); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); expect(container.textContent).toContain('Soft Knit Cardigan'); expect(container.textContent).toContain('quantity 1'); expect(container.textContent).toContain('$68.00'); expect(container.textContent).toContain('15 minutes'); expect(container.querySelector('article')?.id).toBe('fulfillment-' + approval.caseId);
  expect(button('Approve existing request').disabled).toBe(true); expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
  await check(); await click('Approve existing request');
  expect(container.textContent).toContain('Approval record saved · $68.00'); expect(container.textContent).toContain('does not complete fulfillment or create another order'); expect(container.textContent).toContain('Current approval is active until'); expect(container.querySelector('input')).toBeNull();
  const approvalPosts = fetchMock.mock.calls.filter((call) => call[0].startsWith('/api/portal/fulfillment-approvals/') && call[1].method === 'POST'); expect(approvalPosts).toHaveLength(1); expect(JSON.parse(approvalPosts[0][1].body)).toMatchObject({ customerId: 'maya', expectedConsentReference: approval.consentReference, approved: true });
  expect(fetchMock.mock.calls.some((call) => call[0].endsWith('/orders'))).toBe(false); expect(fetchMock.mock.calls.filter((call) => call[1].method === 'GET')).toHaveLength(2);
});

it('preserves confirmation through identical polling but invalidates it when consent or order scope changes', async () => {
  let current = approval; const fetchMock = vi.fn().mockImplementation(async () => list([current])); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); await check();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.querySelector<HTMLInputElement>('input')!.checked).toBe(true); expect(button('Approve existing request').disabled).toBe(false);
  current = { ...approval, consentReference: '66666666-6666-4666-8666-666666666666' }; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.querySelector<HTMLInputElement>('input')!.checked).toBe(false); expect(button('Approve existing request').disabled).toBe(true);
  await check(); current = { ...current, totalCents: 7000, unitPriceCents: 7000 }; await click('Refresh approvals'); expect(container.querySelector<HTMLInputElement>('input')!.checked).toBe(false); expect(button('Approve existing request').disabled).toBe(true); expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('freezes an uncertain approval command and replays its exact payload even after GET shows a newer active reference', async () => {
  let posts = 0; let current = approval;
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/api/portal/session') return session();
    if (init.method === 'POST') { if (++posts === 1) { current = activeApproval; throw new TypeError('lost approval response'); } return ok(receipt); }
    return list([current]);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); await check(); await click('Approve existing request'); expect(container.textContent).toContain('approval result is not confirmed'); expect(posts).toBe(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.textContent).toContain('Current approval is active until'); expect(posts).toBe(1);
  await click('Recover approval record'); const writes = fetchMock.mock.calls.filter((call) => call[0].startsWith('/api/portal/fulfillment-approvals/') && call[1].method === 'POST'); expect(writes).toHaveLength(2); expect(writes[0][1].body).toBe(writes[1][1].body); expect(container.textContent).toContain('Approval record saved'); expect(container.textContent).not.toContain('Recover approval record');
});

it('recovers a committed approval after structured INTERNAL_ERROR without issuing another grant', async () => {
  let posts = 0; let grants = 0; let current = approval;
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/api/portal/session') return session();
    if (init.method === 'POST') { if (++posts === 1) { grants++; current = activeApproval; return new Response(JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Connection lost after issuing approval.' } }), { status: 500, headers: { 'Content-Type': 'application/json' } }); } return ok(receipt); }
    return list([current]);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); await check(); await click('Approve existing request'); expect(container.textContent).toContain('Recover approval record');
  await click('Recover approval record'); const writes = fetchMock.mock.calls.filter((call) => call[0].startsWith('/api/portal/fulfillment-approvals/') && call[1].method === 'POST'); expect(writes).toHaveLength(2); expect(writes[0][1].body).toBe(writes[1][1].body); expect(grants).toBe(1); expect(container.textContent).toContain('Approval record saved');
});

it('shows a saved receipt after the follow-up GET fails without claiming current approval authority', async () => {
  let issued = false; const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/api/portal/session') return session();
    if (init.method === 'POST') { issued = true; return ok(receipt); }
    if (issued) throw new TypeError('read failed after commit'); return list([approval]);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); await check(); await click('Approve existing request');
  expect(container.textContent).toContain('Approval record saved'); expect(container.textContent).toContain('Current approval status is not confirmed.'); expect(container.textContent).not.toContain('Current approval is active until'); expect(button('Approve existing request').disabled).toBe(true); expect(container.querySelector<HTMLInputElement>('input')!.checked).toBe(false);
});

it('recovers an already expired original receipt without extending it or enabling another approval automatically', async () => {
  let posts = 0; let resolved = false;
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/api/portal/session') return session();
    if (init.method === 'POST') { if (++posts === 1) throw new TypeError('lost original response'); resolved = true; return ok({ ...receipt, expiresAt: '2026-10-29T07:15:00Z' }); }
    return list(resolved ? [] : [approval]);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); await check(); await click('Approve existing request'); await click('Recover approval record');
  expect(container.textContent).toContain('Approval record saved'); expect(container.textContent).not.toContain('Current approval is active until'); expect(Array.from(container.querySelectorAll('button')).some((node) => node.textContent === 'Approve existing request')).toBe(false); expect(posts).toBe(2);
});

it('refreshes after a stale reference conflict and requires a fresh explicit confirmation without automatic retry', async () => {
  let current = approval; let posts = 0;
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => path === '/api/portal/session' ? session() : init.method === 'POST' ? (++posts, current = activeApproval, fail('CONFLICT', 'The approval changed.')) : list([current])); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); await check(); await click('Approve existing request'); expect(posts).toBe(1); expect(container.textContent).toContain('The approval changed.'); expect(container.textContent).toContain('Current approval is active until'); expect(container.querySelector('input')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(posts).toBe(1);
});

it('keeps an active but physically blocked grant distinct from expiry and shows its current blocking reason', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => list([{ ...activeApproval, blockedReason: 'PRICE_CHANGED' }])));
  await act(async () => root.render(render())); expect(container.textContent).toContain('Your approval remains active, but fulfillment is blocked.'); expect(container.textContent).toContain('The item price changed.'); expect(container.textContent).not.toContain('approval has expired'); expect(container.textContent).not.toContain('Current approval is active until'); expect(container.querySelector('input')).toBeNull();
});

it.each(['missing', 'unrecognized'] as const)('does not offer approval for an ineligible or unknown status: %s', async (status) => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => list([{ ...approval, approvalStatus: status as FulfillmentApproval['approvalStatus'], consentReference: null, canApprove: true }])));
  await act(async () => root.render(render())); expect(container.querySelector('input')).toBeNull(); expect(Array.from(container.querySelectorAll('button')).some((node) => node.textContent === 'Approve existing request')).toBe(false);
});

it('does not expose foreign approval data or silently reopen another customer during reads', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => list([{ ...approval, customerId: 'jordan', product: { ...approval.product, name: 'FOREIGN PRIVATE PRODUCT' } }])); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); expect(container.textContent).toContain('do not match this customer'); expect(container.textContent).not.toContain('FOREIGN PRIVATE PRODUCT'); expect(container.querySelector('input')).toBeNull(); expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('ignores a deferred previous-customer mutation result and leaves the new customer unconfirmed', async () => {
  let finish: (value: Response) => void = () => {};
  const jordan = { ...approval, customerId: 'jordan', caseId: '77777777-7777-4777-8777-777777777777', product: { ...approval.product, name: 'Jordan existing hoodie' } };
  const fetchMock = vi.fn().mockImplementation((path: string, init: RequestInit) => {
    if (path === '/api/portal/session') return Promise.resolve(session(JSON.parse(init.body as string).customerId));
    if (init.method === 'POST') return new Promise<Response>((resolve) => { finish = resolve; });
    return Promise.resolve(path.includes('customerId=jordan') ? list([jordan], 'jordan') : list([approval]));
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); await check(); await click('Approve existing request');
  await act(async () => root.render(render('jordan'))); await act(async () => finish(ok(receipt)));
  expect(container.textContent).toContain('Jordan existing hoodie'); expect(container.textContent).not.toContain('Approval record saved'); expect(container.textContent).not.toContain('Soft Knit Cardigan'); expect(container.querySelector<HTMLInputElement>('input')!.checked).toBe(false); expect(button('Approve existing request').disabled).toBe(true);
});

it('treats a mismatched issuance receipt as uncertain and never adopts its item or total', async () => {
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => path === '/api/portal/session' ? session() : init.method === 'POST' ? ok({ ...receipt, totalCents: 9900 }) : list([approval])); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); await check(); await click('Approve existing request');
  expect(container.textContent).toContain('approval result is not confirmed'); expect(container.textContent).toContain('Recover approval record'); expect(container.textContent).not.toContain('$99.00'); expect(container.textContent).not.toContain('Approval record saved');
});

it('hides a disabled feature and stops background reads without fabricating an approval', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => fail('NOT_CONFIGURED', 'Disabled')); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); const reads = fetchMock.mock.calls.length; expect(container.textContent).toBe('');
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(reads);
});

it.each(['success', 'conflict'] as const)('queues the required fresh read behind an outstanding poll after approval %s', async (outcome) => {
  let reads = 0; let finishPoll: (value: Response) => void = () => {};
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/api/portal/session') return session();
    if (init.method === 'POST') return outcome === 'success' ? ok(receipt) : fail('CONFLICT', 'The approval changed.');
    if (++reads === 2) return new Promise<Response>((resolve) => { finishPoll = resolve; });
    return list([reads > 2 ? activeApproval : approval]);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(render())); await check();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(reads).toBe(2);
  await click('Approve existing request'); expect(reads).toBe(2); expect(container.textContent).toContain('Approval status is not confirmed.'); expect(button('Approve existing request').disabled).toBe(true);
  await act(async () => finishPoll(list([approval])));
  expect(reads).toBe(3); expect(container.textContent).toContain('Current approval is active until'); expect(container.textContent).not.toContain('Your earlier approval has expired.');
  expect(fetchMock.mock.calls.filter((call) => call[0].startsWith('/api/portal/fulfillment-approvals/') && call[1].method === 'POST')).toHaveLength(1);
});

it('does not let an old customer poll clear or flush the new customer queued refresh', async () => {
  let mayaReads = 0; let jordanReads = 0;
  let finishMaya: (value: Response) => void = () => {}; let finishJordan: (value: Response) => void = () => {};
  const jordan: FulfillmentApproval = { ...approval, customerId: 'jordan', caseId: '77777777-7777-4777-8777-777777777777', orderId: '88888888-8888-4888-8888-888888888888', product: { ...approval.product, name: 'Jordan existing hoodie' } };
  const jordanActive: FulfillmentApproval = { ...jordan, approvalStatus: 'active', canApprove: false, blockedReason: 'ACTIVE_APPROVAL', consentReference: activeApproval.consentReference, expiresAt: activeApproval.expiresAt };
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/api/portal/session') return session(JSON.parse(init.body as string).customerId);
    if (init.method === 'POST') return ok({ ...receipt, customerId: 'jordan', caseId: jordan.caseId, orderId: jordan.orderId });
    if (path.includes('customerId=maya')) return ++mayaReads === 2 ? new Promise<Response>((resolve) => { finishMaya = resolve; }) : list([approval]);
    if (++jordanReads === 2) return new Promise<Response>((resolve) => { finishJordan = resolve; });
    return list([jordanReads > 2 ? jordanActive : jordan], 'jordan');
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(PortalFulfillmentApprovals, { customerId: 'maya' })));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(mayaReads).toBe(2);
  await act(async () => root.render(createElement(PortalFulfillmentApprovals, { customerId: 'jordan' }))); await check();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(jordanReads).toBe(2);
  await click('Approve existing request'); expect(jordanReads).toBe(2);
  await act(async () => finishMaya(list([approval]))); expect(jordanReads).toBe(2); expect(container.textContent).toContain('Approval status is not confirmed.');
  await act(async () => finishJordan(list([jordan], 'jordan')));
  expect(jordanReads).toBe(3); expect(container.textContent).toContain('Jordan existing hoodie'); expect(container.textContent).toContain('Current approval is active until'); expect(container.textContent).not.toContain('Soft Knit Cardigan');
});
