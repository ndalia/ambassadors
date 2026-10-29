// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CustomerRepliesPage from '../../src/app/(workspace)/customer-replies/page';
import type { CustomerReply } from '../../src/contracts';

const session = vi.hoisted(() => ({ persona: 'operator_demo' as string | null, selectedCustomerId: 'maya', customers: [{ id: 'maya', name: 'Maya Chen' }, { id: 'alex', name: 'Alex Rivera' }], selectCustomer: vi.fn() }));
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), query: '' }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, useSearchParams: () => new URLSearchParams(navigation.query) }));
vi.mock('../../src/components/OperatorReplyComposer', () => ({ OperatorReplyComposer: () => null }));
const openReply: CustomerReply = { id: 'open-reply', customerId: 'maya', customerName: 'Maya Chen', text: 'Open reply from Maya', source: { kind: 'product_card', id: 'receipt-1', referenceId: 'task-1' }, status: 'open', version: 1, receivedAt: '2026-10-29T06:00:00Z', reviewNotes: null, reviewedBy: null, reviewedAt: null };
const resolvedReply: CustomerReply = { ...openReply, id: 'resolved-reply', text: 'Resolved reply with response needing attention', status: 'resolved', version: 3 };
const alexReply: CustomerReply = { ...openReply, id: 'alex-reply', customerId: 'alex', customerName: 'Alex Rivera', text: 'Alex current incoming reply' };
const ok = (replies: CustomerReply[]) => new Response(JSON.stringify({ ok: true, data: { replies } }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
let root: Root;
let container: HTMLDivElement;
function buttonContaining(text: string) { return Array.from(container.querySelectorAll('button')).find((node) => node.textContent?.includes(text))!; }
async function click(text: string) { await act(async () => buttonContaining(text).click()); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'operator_demo'; session.selectedCustomerId = 'maya'; session.selectCustomer.mockReset().mockResolvedValue(true); navigation.push.mockReset(); navigation.replace.mockReset(); navigation.query = ''; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('opens the exact requested incoming turn using its actual current status, including resolved replies', async () => {
  navigation.query = 'customerId=maya&replyId=resolved-reply&status=open'; const fetchMock = vi.fn().mockImplementation(async () => ok([openReply, resolvedReply])); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage)));
  const detail = container.querySelector('[aria-label="Selected customer reply"]')!; expect(detail.textContent).toContain(resolvedReply.text); expect(detail.textContent).toContain('This reply is resolved'); expect(buttonContaining('Resolved · 1').getAttribute('aria-pressed')).toBe('true'); expect(session.selectCustomer).not.toHaveBeenCalled(); expect(fetchMock.mock.calls.every((call) => call[0] === '/api/v1/customer-replies?customerId=maya')).toBe(true);
});

it('selects the exact query customer before reading their inbox, without a bulk or previous-customer read', async () => {
  navigation.query = 'customerId=alex&replyId=alex-reply'; let finish: (value: boolean) => void = () => {};
  session.selectCustomer.mockImplementation(() => new Promise<boolean>((resolve) => { finish = resolve; })); const fetchMock = vi.fn().mockImplementation(async () => ok([alexReply])); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage))); expect(container.textContent).toContain("Opening the requested customer's replies"); expect(fetchMock).not.toHaveBeenCalled(); expect(session.selectCustomer).toHaveBeenCalledWith('alex');
  session.selectedCustomerId = 'alex'; await act(async () => { finish(true); root.render(createElement(CustomerRepliesPage)); });
  expect(container.querySelector('[aria-label="Selected customer reply"]')?.textContent).toContain(alexReply.text); expect(fetchMock.mock.calls.every((call) => call[0] === '/api/v1/customer-replies?customerId=alex')).toBe(true);
});

it('does not silently select a different reply when the requested ID is absent', async () => {
  navigation.query = 'customerId=maya&replyId=missing-reply'; vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok([openReply])));
  await act(async () => root.render(createElement(CustomerRepliesPage))); expect(container.textContent).toContain('That reply was not found for the selected customer.'); expect(container.querySelector('[aria-label="Selected customer reply"]')).toBeNull();
  await click(openReply.text); expect(container.querySelector('[aria-label="Selected customer reply"]')?.textContent).toContain(openReply.text);
});

it('consumes the initial target when the customer is manually changed and ignores the old read', async () => {
  navigation.query = 'customerId=maya&replyId=resolved-reply'; let finishMaya: (value: Response) => void = () => {};
  const fetchMock = vi.fn().mockImplementation((path: string) => path.includes('customerId=maya') ? new Promise<Response>((resolve) => { finishMaya = resolve; }) : Promise.resolve(ok([alexReply]))); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage))); session.selectedCustomerId = 'alex'; await act(async () => root.render(createElement(CustomerRepliesPage)));
  await act(async () => finishMaya(ok([resolvedReply])));
  expect(navigation.replace).toHaveBeenCalledWith('/customer-replies'); expect(session.selectCustomer).not.toHaveBeenCalled(); expect(container.querySelector('[aria-label="Selected customer reply"]')?.textContent).toContain(alexReply.text); expect(container.textContent).not.toContain('That reply was not found'); expect(container.textContent).not.toContain(resolvedReply.text);
});

it('does not reapply the query target after manual inbox filtering and a background refresh', async () => {
  vi.useFakeTimers(); navigation.query = 'customerId=maya&replyId=resolved-reply'; vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok([openReply, resolvedReply])));
  await act(async () => root.render(createElement(CustomerRepliesPage))); await click('Open · 1');
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(buttonContaining('Open · 1').getAttribute('aria-pressed')).toBe('true'); expect(container.querySelector('[aria-label="Selected customer reply"]')?.textContent).toContain(openReply.text);
});

it.each(['customerId=maya', 'replyId=open-reply', 'customerId=maya&customerId=alex&replyId=open-reply', 'customerId=..%2Fother&replyId=open-reply'])('rejects malformed target parameters without selection or reads: %s', async (query) => {
  navigation.query = query; const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage))); expect(container.textContent).toContain('This reply link is invalid'); expect(fetchMock).not.toHaveBeenCalled(); expect(session.selectCustomer).not.toHaveBeenCalled();
  await click('Open reply inbox'); expect(navigation.replace).toHaveBeenCalledWith('/customer-replies');
});

it('keeps a failed customer target separate until the user chooses the current inbox', async () => {
  navigation.query = 'customerId=unknown-customer&replyId=unknown-reply'; session.selectCustomer.mockResolvedValue(false); const fetchMock = vi.fn().mockImplementation(async () => ok([openReply])); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage))); expect(container.textContent).toContain('customer in this reply link could not be opened'); expect(fetchMock).not.toHaveBeenCalled();
  await click('Use selected customer'); navigation.query = ''; await act(async () => root.render(createElement(CustomerRepliesPage))); expect(container.textContent).not.toContain('could not be opened'); expect(container.querySelector('[aria-label="Selected customer reply"]')?.textContent).toContain(openReply.text);
});

it('clears an old target error when the customer is changed manually', async () => {
  navigation.query = 'customerId=unknown-customer&replyId=unknown-reply'; session.selectCustomer.mockResolvedValue(false); vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok([alexReply])));
  await act(async () => root.render(createElement(CustomerRepliesPage))); expect(container.textContent).toContain('could not be opened');
  session.selectedCustomerId = 'alex'; await act(async () => root.render(createElement(CustomerRepliesPage)));
  expect(navigation.replace).toHaveBeenCalledWith('/customer-replies'); expect(container.textContent).not.toContain('could not be opened'); expect(container.querySelector('[aria-label="Selected customer reply"]')?.textContent).toContain(alexReply.text);
});
