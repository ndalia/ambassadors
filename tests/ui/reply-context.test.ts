// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CustomerRepliesPage from '../../src/app/(workspace)/customer-replies/page';
import { applyCustomerReplyContext, getCustomerReplyContext } from '../../src/lib/api-client';
import type { Customer, CustomerReply, CustomerReplyContextReceipt, CustomerReplyContextWorkspace } from '../../src/contracts';

const session = vi.hoisted(() => ({ authMode: 'local-demo', persona: 'operator_demo' as string | null, selectedCustomerId: 'maya', customers: [{ id: 'maya', name: 'Maya Chen' }, { id: 'alex', name: 'Alex Rivera' }] as Pick<Customer, 'id' | 'name' | 'beauty'>[], selectCustomer: vi.fn(), refreshCustomers: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('../../src/components/OperatorReplyComposer', () => ({ OperatorReplyComposer: () => null }));
const reply: CustomerReply = { id: 'reply-1', customerId: 'maya', customerName: 'Maya Chen', text: '<script>Choose lighter layers</script> I prefer technical styles now.', source: { kind: 'product_card', id: 'message-1', referenceId: 'task-1' }, status: 'open', version: 2, receivedAt: '2026-10-29T18:00:00Z', reviewNotes: null, reviewedBy: null, reviewedAt: null };
const otherReply: CustomerReply = { ...reply, id: 'reply-2', text: 'Another incoming observation.' };
const alexReply: CustomerReply = { ...reply, id: 'alex-reply', customerId: 'alex', customerName: 'Alex Rivera', text: 'Alex wants a relaxed fit.' };
const initial: CustomerReplyContextWorkspace['current'] = { preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, notes: 'Existing profile observation.', revision: 4 };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
const failure = (code: string, message: string) => new Response(JSON.stringify({ ok: false, error: { code, message } }), { status: 409 });
let current: Record<string, CustomerReplyContextWorkspace['current']>;
let receipts: Record<string, CustomerReplyContextReceipt>;
const fetchMock = vi.fn();
let root: Root; let container: HTMLDivElement;
const allReplies = [reply, otherReply, alexReply];
function workspace(id = reply.id): CustomerReplyContextWorkspace {
  const source = allReplies.find((item) => item.id === id)!;
  const receipt = receipts[id] ?? null;
  return { replyId: id, replyVersion: source.version, customerId: source.customerId, current: structuredClone(current[source.customerId]), receipt, canApply: session.persona === 'operator_demo' && !receipt, blockedReason: receipt ? 'ALREADY_APPLIED' : session.persona === 'manager_demo' ? 'OPERATOR_REQUIRED' : null };
}
async function defaultFetch(path: string, input: RequestInit): Promise<Response> {
  if (path.startsWith('/api/v1/customer-experiences?')) { const customerId = new URL(path, 'http://localhost').searchParams.get('customerId'); return ok({ customerId, commands: [], total: 0, limit: 50 }); }
  if (path.includes('/context')) {
    const id = decodeURIComponent(path.split('/')[4]);
    if (input.method !== 'POST') return ok(workspace(id));
    if (receipts[id]) return ok(receipts[id]);
    const source = allReplies.find((item) => item.id === id)!;
    const body = JSON.parse(input.body as string);
    const previous = current[source.customerId];
    const previousValues = Object.fromEntries(Object.keys(body.patch).map((field) => [field, previous[field as keyof typeof previous]]));
    const receipt: CustomerReplyContextReceipt = { id: 'context-' + id, replyId: id, replyVersion: body.expectedReplyVersion, customerId: source.customerId, previousContextRevision: body.expectedContextRevision, contextRevision: body.expectedContextRevision + 1, appliedFields: Object.keys(body.patch) as CustomerReplyContextReceipt['appliedFields'], previousValues, patch: body.patch, appliedBy: 'operator_demo', appliedAt: '2026-10-29T18:10:00Z' };
    current[source.customerId] = { ...previous, ...body.patch, revision: receipt.contextRevision }; receipts[id] = receipt;
    return ok(receipt);
  }
  const customerId = new URL(path, 'http://localhost').searchParams.get('customerId');
  return ok({ replies: allReplies.filter((item) => item.customerId === customerId) });
}
function panel() { return container.querySelector<HTMLElement>('[aria-label="Reply-linked customer context"]')!; }
function button(text: string) { const result = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === text || node.className.includes('item') && node.textContent?.includes(text)); if (!result) throw new Error('Missing button ' + text + '\n' + container.textContent); return result; }
// happy-dom misreports valid decimal number steps; dispatch the resulting submit event directly.
async function click(text: string) { await act(async () => { const node = button(text); if (node.disabled) return; if (node.type === 'submit') node.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); else node.click(); }); }
async function render() { await act(async () => root.render(createElement(CustomerRepliesPage))); }
async function open() { await click(session.persona === 'manager_demo' ? 'View reply context' : 'Use reply in customer context'); }
function input(label: string) { return Array.from(panel().querySelectorAll('label')).find((node) => node.textContent?.startsWith(label))!.querySelector<HTMLInputElement | HTMLTextAreaElement>('input,textarea')!; }
async function edit(label: string, value: string) { await act(async () => { const node = input(label); Object.getOwnPropertyDescriptor(node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); }); }
async function review() { await act(async () => panel().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()); }
const posts = () => fetchMock.mock.calls.filter(([path, init]) => path.includes('/context') && init.method === 'POST');
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.customers = [{ id: 'maya', name: 'Maya Chen' }, { id: 'alex', name: 'Alex Rivera' }]; session.authMode = 'local-demo'; session.persona = 'operator_demo'; session.selectedCustomerId = 'maya'; session.refreshCustomers.mockReset().mockResolvedValue(undefined); current = { maya: structuredClone(initial), alex: { ...structuredClone(initial), preferredStyles: ['relaxed'], revision: 8 } }; receipts = {}; fetchMock.mockReset().mockImplementation(defaultFetch); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each(['local-demo', 'supabase'])('applies only explicit reviewed field changes from immutable evidence in %s mode', async authMode => {
  session.authMode = authMode;
  await render(); expect(fetchMock.mock.calls.some(([path]) => path.includes('/context'))).toBe(false);
  await open(); expect(panel().textContent).toContain(reply.text); expect(panel().querySelector('script')).toBeNull();
  expect(input('Proposed context notes').value).toBe(initial.notes); expect(button('Apply context changes').disabled).toBe(true);
  await edit('Proposed styles', 'Technical, technical');
  const diff = panel().querySelector('[aria-label="Proposed context diff"]')!;
  expect(diff.textContent).toContain('BeforeminimalAftertechnical'); expect(button('Apply context changes').disabled).toBe(true);
  await review(); await click('Apply context changes');
  const body = JSON.parse(posts()[0][1].body); expect(body).toMatchObject({ expectedReplyVersion: 2, expectedContextRevision: 4, patch: { preferredStyles: ['technical'] } });
  expect(Object.keys(body).sort()).toEqual(['expectedContextRevision', 'expectedReplyVersion', 'idempotencyKey', 'patch']);
  expect(panel().querySelector('[aria-label="Saved reply context receipt"]')?.textContent).toContain('BeforeminimalAftertechnical');
  expect(panel().querySelector('[aria-label="Current saved context"]')?.textContent).toContain('Revision 5');
  expect(container.textContent).toContain('Open · 2'); expect(session.refreshCustomers).toHaveBeenCalledTimes(1);
});

it('appends a fully attributed observation only when explicitly requested', async () => {
  await render(); await open(); expect(input('Proposed context notes').value).not.toContain(reply.text);
  await click('Append attributed reply observation');
  expect(input('Proposed context notes').value).toBe(initial.notes + '\n\n' + `Reply from Maya Chen (${reply.receivedAt}; reply-1): ${reply.text}`);
  expect(posts()).toHaveLength(0); await review(); await click('Apply context changes');
  expect(JSON.parse(posts()[0][1].body).patch.notes).toContain(reply.id);
});

it('preserves all oversized legacy notes when omitted and never truncates an appended observation', async () => {
  current.maya.notes = 'Legacy observation. '.repeat(150);
  await render(); await open(); expect(panel().querySelector('[aria-label="Current saved context"]')?.textContent).toContain(current.maya.notes);
  expect(input('Proposed context notes').value).toBe(current.maya.notes); expect(button('Append attributed reply observation').disabled).toBe(true);
  await edit('Proposed size', 'L'); await review(); await click('Apply context changes');
  expect(JSON.parse(posts()[0][1].body).patch).toEqual({ size: 'L' }); expect(current.maya.notes).toBe('Legacy observation. '.repeat(150));
});

it('blocks replacement notes beyond 2000 and validates preference and budget limits', async () => {
  await render(); await open(); await edit('Proposed context notes', 'x'.repeat(2001)); expect(panel().textContent).toContain('Replacement context notes must be at most 2,000'); expect(button('Apply context changes').disabled).toBe(true);
  await edit('Proposed context notes', initial.notes); await edit('Proposed styles', 'x'.repeat(41)); expect(panel().textContent).toContain('each at most 40 characters');
  await edit('Proposed styles', 'minimal'); await edit('Proposed budget ($)', '10000.01'); expect(panel().textContent).toContain('Budget must be between'); expect(posts()).toHaveLength(0);
});

it('keeps the original unknown command across reply, role, and customer selections and recovers its identical body/key', async () => {
  let writes = 0; fetchMock.mockImplementation(async (path: string, init: RequestInit) => { if (path.includes('/context') && init.method === 'POST' && ++writes === 1) throw new TypeError('Lost before confirmation'); return defaultFetch(path, init); });
  await render(); await open(); await edit('Proposed colors', 'navy'); await review(); await click('Apply context changes'); expect(panel().textContent).toContain('outcome is not confirmed');
  await click(otherReply.text); await open(); expect(panel().textContent).not.toContain('original patch');
  session.persona = 'manager_demo'; await render(); await open(); expect(panel().querySelector('form')).toBeNull();
  session.selectedCustomerId = 'alex'; await render(); await open(); expect(panel().textContent).not.toContain(reply.text);
  session.persona = 'operator_demo'; session.selectedCustomerId = 'maya'; await render(); await open();
  expect(panel().textContent).toContain('original patch'); expect(panel().textContent).toContain('Held request · context revision 4 · reply version 2'); expect(input('Proposed colors').value).toBe('navy'); expect(input('Proposed colors').disabled).toBe(true);
  await click('Recover same context request'); expect(posts()).toHaveLength(2); expect(posts()[0][1].body).toBe(posts()[1][1].body); expect(panel().textContent).toContain('Context application recorded');
});

it('recovers a committed lost-response application through GET without another POST, including Manager inspection', async () => {
  let lost = true; fetchMock.mockImplementation(async (path: string, init: RequestInit) => { const result = await defaultFetch(path, init); if (path.includes('/context') && init.method === 'POST' && lost) { lost = false; throw new TypeError('Lost after commit'); } return result; });
  await render(); await open(); await edit('Proposed size', 'L'); await review(); await click('Apply context changes');
  session.persona = 'manager_demo'; await render(); await open(); expect(panel().querySelector('form')).toBeNull(); expect(panel().textContent).toContain('Context application recorded'); expect(posts()).toHaveLength(1);
  current.maya.size = 'XL'; current.maya.revision = 9; await click('Refresh context');
  expect(panel().querySelector('[aria-label="Current saved context"]')?.textContent).toContain('XL'); expect(panel().querySelector('[aria-label="Saved reply context receipt"]')?.textContent).toContain('BeforeMAfterL'); expect(panel().textContent).toContain('context 4 → 5');
});

it('finishes a pending context read before recovery and remains refreshable after a definitive conflict', async () => {
  let writes = 0, deferRead = false;
  let finishRead!: (response: Response) => void;
  fetchMock.mockImplementation((path: string, init: RequestInit) => {
    if (path.includes('/context') && init.method === 'POST') {
      if (++writes === 1) return Promise.reject(new TypeError('Unconfirmed application'));
      current.maya.revision = 6;
      return Promise.resolve(failure('CONFLICT', 'The context revision changed.'));
    }
    if (path.includes('/context') && deferRead) { deferRead = false; return new Promise<Response>((resolve) => { finishRead = resolve; }); }
    return defaultFetch(path, init);
  });
  await render(); await open(); await edit('Proposed colors', 'navy'); await review(); await click('Apply context changes');
  const originalBody = posts()[0][1].body;
  deferRead = true; await click('Refresh context'); await click('Recover same context request');
  await act(async () => finishRead(ok(workspace())));
  expect(panel().textContent).not.toContain('Reading current customer context');
  expect(posts()).toHaveLength(1);
  expect(button('Recover same context request').disabled).toBe(false);
  await click('Recover same context request');
  expect(posts()).toHaveLength(2); expect(posts()[1][1].body).toBe(originalBody);
  expect(panel().textContent).toContain('saved versions changed');
  expect(panel().textContent).not.toContain('Reading current customer context');
  expect(button('Refresh context').disabled).toBe(false);
  await click('Refresh context'); expect(input('Proposed colors').value).toBe('navy');
  expect(button('Apply context changes').disabled).toBe(true);
});

it('holds a conflict through role remount and requires explicit refresh and renewed review before using the new revision', async () => {
  let conflict = true; fetchMock.mockImplementation(async (path: string, init: RequestInit) => { if (path.includes('/context') && init.method === 'POST' && conflict) { conflict = false; current.maya.revision = 6; current.maya.preferredColors = ['olive']; return failure('CONFLICT', 'Context changed.'); } return defaultFetch(path, init); });
  await render(); await open(); await edit('Proposed colors', 'navy'); await review(); await click('Apply context changes'); expect(button('Apply context changes').disabled).toBe(true);
  session.persona = 'manager_demo'; await render(); session.persona = 'operator_demo'; await render(); await open();
  expect(panel().textContent).toContain('saved versions changed'); expect(button('Apply context changes').disabled).toBe(true);
  await click('Refresh context'); expect(input('Proposed colors').value).toBe('navy'); expect(panel().querySelector('[aria-label="Proposed context diff"]')?.textContent).toContain('BeforeoliveAfternavy'); expect(button('Apply context changes').disabled).toBe(true);
  await review(); await click('Apply context changes'); expect(JSON.parse(posts()[1][1].body).expectedContextRevision).toBe(6); expect(JSON.parse(posts()[1][1].body).idempotencyKey).not.toBe(JSON.parse(posts()[0][1].body).idempotencyKey);
});

it('drops a delayed prior-reply context snapshot after selecting another source', async () => {
  let finish!: (response: Response) => void; fetchMock.mockImplementation((path: string, init: RequestInit) => path === '/api/v1/customer-replies/reply-1/context' ? new Promise<Response>((resolve) => { finish = resolve; }) : defaultFetch(path, init));
  await render(); await open(); await click(otherReply.text); await open();
  await act(async () => finish(ok(workspace(reply.id)))); expect(panel().querySelector('[aria-label="Incoming reply evidence"]')?.textContent).toContain(otherReply.text); expect(panel().textContent).not.toContain(reply.text); expect(posts()).toHaveLength(0);
});

it('keeps a late mutation result bound to its source after switching customers', async () => {
  let finish!: () => void; fetchMock.mockImplementation((path: string, init: RequestInit) => path.includes('/context') && init.method === 'POST' ? new Promise<Response>((resolve) => { finish = () => { void defaultFetch(path, init).then(resolve); }; }) : defaultFetch(path, init));
  await render(); await open(); await edit('Proposed size', 'L'); await review(); await click('Apply context changes');
  session.selectedCustomerId = 'alex'; await render(); await open(); await act(async () => finish());
  expect(panel().textContent).not.toContain('Context application recorded'); expect(input('Proposed size').value).toBe('M');
  session.selectedCustomerId = 'maya'; await render(); await open(); expect(panel().textContent).toContain('Context application recorded'); expect(posts()).toHaveLength(1);
});

it('rejects a cross-customer snapshot and preserves unknown state for a mismatched mutation receipt', async () => {
  fetchMock.mockImplementation(async (path: string, init: RequestInit) => path.includes('/context') ? ok({ ...workspace(), customerId: 'alex' }) : defaultFetch(path, init));
  await render(); await open(); expect(panel().textContent).toContain('does not match this customer'); expect(panel().querySelector('form')).toBeNull();
  fetchMock.mockImplementation(async (path: string, init: RequestInit) => { const result = await defaultFetch(path, init); if (path.includes('/context') && init.method === 'POST') { const receipt = receipts[reply.id]; delete receipts[reply.id]; return ok({ ...receipt, customerId: 'alex' }); } return result; });
  await click('Refresh context'); await edit('Proposed size', 'L'); await review(); await click('Apply context changes'); expect(panel().textContent).toContain('outcome is not confirmed'); expect(button('Recover same context request').disabled).toBe(false);
});

it('reads disabled or withdrawn eligibility without an editable application form', async () => {
  fetchMock.mockImplementation(async (path: string, init: RequestInit) => path.includes('/context') ? ok({ ...workspace(), canApply: false, blockedReason: 'FEATURE_DISABLED' }) : defaultFetch(path, init));
  await render(); await open(); expect(panel().textContent).toContain('changes are disabled'); expect(panel().querySelector('form')).toBeNull(); expect(panel().textContent).toContain(initial.notes);
});

it('encodes source IDs and uses only the frozen POST body', async () => {
  fetchMock.mockImplementation(async (_path: string, init: RequestInit) => init.method === 'POST' ? ok({ id: 'r', replyId: 'source/one', replyVersion: 2, customerId: 'maya', previousContextRevision: 4, contextRevision: 5, patch: { size: 'L' }, previousValues: { size: 'M' }, appliedFields: ['size'], appliedBy: 'operator_demo', appliedAt: '' }) : ok({ ...workspace(), replyId: 'source/one' }));
  await getCustomerReplyContext('source/one'); const command = { expectedReplyVersion: 2, expectedContextRevision: 4, patch: { size: 'L' }, idempotencyKey: 'original-context-key' }; await applyCustomerReplyContext('source/one', command);
  expect(fetchMock.mock.calls.every(([path]) => path === '/api/v1/customer-replies/source%2Fone/context')).toBe(true); expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(command);
});

it('uses saved skincare identity to show only notes and budget without changing hidden apparel values', async () => {
  session.authMode = 'supabase'; session.customers[0].beauty = { routineInterests: ['hydration'], productPreferences: ['lightweight'], vipEarlyAccess: true, source: 'Canonical profile', updatedAt: '2026-11-01T20:00:00Z' };
  current.maya.preferredStyles = ['MIXED_CASE'];
  await render(); await open();
  for (const label of ['Proposed styles', 'Proposed colors', 'Proposed size', 'Preferred styles', 'Preferred colors']) expect(panel().textContent).not.toContain(label);
  expect(input('Proposed budget ($)')).toBeDefined(); expect(input('Proposed context notes')).toBeDefined();
  await edit('Proposed budget ($)', '100.00'); await edit('Proposed context notes', 'Customer prefers a simple, lightweight routine.'); await review(); await click('Apply context changes');
  expect(JSON.parse(posts()[0][1].body).patch).toEqual({ budgetCents: 10000, notes: 'Customer prefers a simple, lightweight routine.' });
  expect(current.maya.preferredStyles).toEqual(['MIXED_CASE']); expect(current.maya.size).toBe('M');
  expect(panel().textContent).not.toContain('Customer-confirmed styles and colors');
});
