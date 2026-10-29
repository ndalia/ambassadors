// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Customer, CustomerExperience, QueuedCampaignReceipt, QueuedCampaignSnapshot } from '../../src/contracts';
import { QueuedCampaignsWorkspace } from '../../src/components/QueuedCampaignsWorkspace';
import { WorkspaceNav } from '../../src/components/WorkspaceNav';
import { campaignCounts, normalizeCampaignBody, QUEUED_CAMPAIGN_JOURNAL_KEY, readCampaignJournal, validateCampaignList, validateCampaignReceipt, validateCampaignSnapshot } from '../../src/lib/client/queued-campaigns';

const session = vi.hoisted(() => ({ persona: 'operator_demo' as 'operator_demo' | 'manager_demo', busy: false, restoring: false, selectedCustomerId: 'maya', workspaceRole: 'operator' }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/navigation', () => ({ usePathname: () => '/campaigns/queued' }));
const at = '2026-10-29T17:00:00Z';
const campaignId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const commands = ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'];
const profiles: Customer[] = ['maya', 'jordan', ...Array.from({ length: 9 }, (_, index) => 'customer-' + index)].map((id) => ({ id, name: id === 'maya' ? 'Maya Chen' : id === 'jordan' ? 'Jordan Lee' : id, segment: 'loyal', preferredStyles: ['Relaxed'], preferredColors: ['Neutral'], size: 'M', budgetCents: 15000, consented: true }));
const command = (id = 'maya', index = 0, patch: Partial<CustomerExperience> = {}): CustomerExperience => ({ id: commands[index], customerId: id, customerName: id === 'maya' ? 'Maya Chen' : 'Jordan Lee', state: 'queued', step: 'queued', version: 1, attempt: 0, reasonCode: null, effectiveOutcome: null, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: at, updatedAt: at, expiresAt: at, ...patch });
const savedReceipt = (ids = ['maya'], name = 'October edit', id = campaignId): QueuedCampaignReceipt => ({ id, name, createdAt: at, recipients: ids.map((customerId, index) => ({ customerId, commandId: commands[index] })) });
const snapshot = (ids = ['maya'], name = 'October edit'): QueuedCampaignSnapshot => ({ receipt: savedReceipt(ids, name), members: ids.map((id, index) => command(id, index)) });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
let root: Root; let container: HTMLDivElement; let campaigns: QueuedCampaignSnapshot[];
let postHandler: null | ((body: { name: string; customerIds: string[]; idempotencyKey: string; expectedActorId: 'operator_demo' | 'manager_demo' }) => Response | Promise<Response>);
let readHandler: null | (() => Response | Promise<Response>);
const fetchMock = vi.fn();
const posts = () => fetchMock.mock.calls.filter(([, init]) => init.method === 'POST');
const lists = () => fetchMock.mock.calls.filter(([path, init]) => path === '/api/v1/queued-campaigns' && init.method === 'GET');
const listResult = () => ok({ asOf: at, limit: 20, total: campaigns.length, campaigns });
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent === label);
async function click(label: string) { await act(async () => { const target = button(label); if (!target) throw new Error('Missing ' + label); target.click(); }); }
async function render(strict = false) { await act(async () => root.render(strict ? createElement(StrictMode, null, createElement(QueuedCampaignsWorkspace)) : createElement(QueuedCampaignsWorkspace))); }
async function remount() { await act(async () => root.unmount()); root = createRoot(container); await render(); }
async function choose(ids: string[] = ['maya'], name = 'October edit') {
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>('input[name="campaignName"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  for (const id of ids) await act(async () => { const check = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).find((item) => item.parentElement?.textContent?.includes(profiles.find((profile) => profile.id === id)!.name)); check!.click(); });
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); localStorage.clear();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  Object.assign(session, { persona: 'operator_demo', busy: false, restoring: false, selectedCustomerId: 'maya', workspaceRole: 'operator' });
  campaigns = []; postHandler = null; readHandler = null; fetchMock.mockReset();
  fetchMock.mockImplementation((path: string, init: RequestInit) => {
    if (path === '/api/v1/customers') return ok(profiles);
    if (path === '/api/v1/queued-campaigns' && init.method === 'GET') return readHandler ? readHandler() : listResult();
    if (path.startsWith('/api/v1/queued-campaigns/') && init.method === 'GET') return ok({ ...campaigns.find((item) => path.endsWith(item.receipt.id)), asOf: at });
    if (path === '/api/v1/queued-campaigns' && init.method === 'POST') {
      const body = JSON.parse(init.body as string); if (postHandler) return postHandler(body);
      const item = snapshot(body.customerIds, body.name); campaigns = [item, ...campaigns.filter((c) => c.receipt.id !== item.receipt.id)]; return ok(item.receipt);
    }
    throw new Error('Unexpected request ' + path);
  }); vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('requires an explicit exact audience and saves normalized name and sorted IDs before one API call', async () => {
  postHandler = (body) => { const journal = readCampaignJournal(localStorage)!; expect(body).toEqual({ ...journal.body, expectedActorId: journal.actorId }); expect(Object.keys(journal.body).sort()).toEqual(['customerIds', 'idempotencyKey', 'name']); campaigns = [snapshot(body.customerIds, body.name)]; return ok(campaigns[0].receipt); };
  await render(); expect(container.querySelectorAll('input:checked')).toHaveLength(0); expect(button('Queue personalized messages')?.disabled).toBe(true);
  await choose(['maya', 'jordan'], '  October edit  '); await click('Queue personalized messages');
  expect(posts()).toHaveLength(1); const body = JSON.parse(posts()[0][1].body); expect(body.customerIds).toEqual(['jordan', 'maya']); expect(body.name).toBe('October edit');
  expect(Object.keys(body).sort()).toEqual(['customerIds', 'expectedActorId', 'idempotencyKey', 'name']); expect(body.expectedActorId).toBe('operator_demo'); expect(container.textContent).toContain('Campaign saved');
  expect(container.textContent).toContain('no proof of delivery or reading'); expect(container.textContent).toContain('Queued'); expect(localStorage.length).toBe(0);
  expect(container.textContent).not.toContain('Start a new experience'); expect(container.textContent).not.toContain('Resend');
});
it('restores a lost POST after full unmount and recovers the exact body and key once', async () => {
  let attempts = 0; postHandler = (body) => { campaigns = [snapshot(body.customerIds, body.name)]; if (++attempts === 1) throw new Error('Lost response after commit'); return ok(campaigns[0].receipt); };
  await render(); await choose(); await click('Queue personalized messages'); expect(readCampaignJournal(localStorage)?.actorId).toBe('operator_demo');
  await remount(); expect(button('Recover saved campaign request')).toBeDefined(); expect(container.querySelector<HTMLInputElement>('input[name="campaignName"]')?.disabled).toBe(true);
  await click('Queue personalized messages'); expect(posts()).toHaveLength(1);
  await click('Recover saved campaign request'); expect(posts()).toHaveLength(2); expect(posts()[1][1].body).toBe(posts()[0][1].body); expect(campaigns).toHaveLength(1); expect(localStorage.length).toBe(0);
});
it('blocks replay and new launch under another actor and ignores a deferred original actor POST', async () => {
  let finish!: (response: Response) => void; postHandler = (body) => { campaigns = [snapshot(body.customerIds, body.name)]; return new Promise((resolve) => { finish = resolve; }); };
  await render(); await choose(); await click('Queue personalized messages');
  session.persona = 'manager_demo'; session.workspaceRole = 'manager'; await render();
  expect(container.textContent).toContain('Switch to Operator'); expect(button('Recover saved campaign request')).toBeUndefined(); expect(button('Queue personalized messages')?.disabled).toBe(true);
  await act(async () => finish(ok(campaigns[0].receipt))); expect(container.textContent).not.toContain('Campaign saved'); expect(localStorage.length).toBe(1);
  session.persona = 'operator_demo'; session.workspaceRole = 'operator'; postHandler = () => ok(campaigns[0].receipt); await render(); await click('Recover saved campaign request'); expect(posts()).toHaveLength(2);
});
it('retains the original journal for an unbound or malformed receipt', async () => {
  postHandler = () => ok(savedReceipt(['jordan'], 'Another name'));
  await render(); await choose(); await click('Queue personalized messages');
  expect(localStorage.length).toBe(1); expect(container.textContent).toContain('submission response is unconfirmed'); expect(button('Create another campaign')).toBeUndefined();
  await remount(); expect(readCampaignJournal(localStorage)?.body.customerIds).toEqual(['maya']); expect(button('Queue personalized messages')?.disabled).toBe(true);
});
it('blocks corrupt journals and storage failures without sending', async () => {
  localStorage.setItem(QUEUED_CAMPAIGN_JOURNAL_KEY, '{broken'); await render(); expect(button('Queue personalized messages')?.disabled).toBe(true); expect(container.textContent).toContain('saved campaign request is invalid');
  localStorage.clear(); await remount(); await choose(); const originalStorage = window.localStorage; Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => { throw new Error('Storage unavailable'); } } }); try { await click('Queue personalized messages'); } finally { Object.defineProperty(window, 'localStorage', { configurable: true, value: originalStorage }); }
  expect(posts()).toHaveLength(0); expect(button('Queue personalized messages')?.disabled).toBe(true);
});
it('rereads the org journal before submit and blocks a competing actor request', async () => {
  await render(); await choose(); localStorage.setItem(QUEUED_CAMPAIGN_JOURNAL_KEY, JSON.stringify({ version: 1, org: 'northline', actorId: 'manager_demo', body: normalizeCampaignBody('Manager edit', ['jordan'], 'manager-key') }));
  await click('Queue personalized messages'); expect(posts()).toHaveLength(0); expect(container.textContent).toContain('Switch to Manager');
});
it('keeps an explicit HTTP conflict pending and does not unfreeze after a storage event removes the request', async () => {
  postHandler = () => new Response(JSON.stringify({ ok:false, error:{ code:'CONFLICT', message:'An audience member is already active.' } }), { status:409 });
  await render(); await choose(); await click('Queue personalized messages'); expect(readCampaignJournal(localStorage)).not.toBeNull(); expect(container.textContent).toContain('This submission was declined. The original request remains saved; resolve the issue and recover it.');
  localStorage.removeItem(QUEUED_CAMPAIGN_JOURNAL_KEY); await act(async () => window.dispatchEvent(new Event('storage')));
  expect(button('Queue personalized messages')?.disabled).toBe(true); expect(button('Recover saved campaign request')?.disabled).toBe(true); expect(posts()).toHaveLength(1);
});
it('shows policy skips and unproven acceptance as distinct read-only member outcomes', async () => {
  const item = snapshot(['maya','jordan']); item.members = [command('maya',0,{ state:'accepted' }), command('jordan',1,{ state:'skipped', reasonCode:'PROMOTIONS_DISABLED' })]; campaigns = [item];
  await render(); expect(container.textContent).toContain('Outcome needs investigation'); expect(container.textContent).toContain('does not allow promotional messages');
  const values = Object.fromEntries(Array.from(container.querySelectorAll('dl>div')).map((element) => [element.querySelector('dt')?.textContent, element.querySelector('dd')?.textContent]));
  expect(values['Accepted by Telegram']).toBe('0'); expect(values['Needs attention']).toBe('1'); expect(values.Skipped).toBe('1');
  expect(container.querySelector('article li button')).toBeNull(); expect(posts()).toHaveLength(0);
});
it('keeps a historical snapshot after a current read failure and rejects missing members', async () => {
  campaigns = [snapshot()]; await render(); expect(container.textContent).toContain('October edit');
  readHandler = () => ok({ asOf: at, limit: 20, total: 1, campaigns: [{ ...snapshot(), members: [] }] });
  await click('Refresh status'); expect(container.textContent).toContain('Showing a historical snapshot'); expect(container.textContent).toContain('Maya Chen');
});
it('preserves a validated creation receipt if subsequent list and exact status cannot be read', async () => {
  await render(); await choose(); readHandler = () => Promise.reject(new Error('Offline')); await click('Queue personalized messages');
  expect(container.textContent).toContain('Campaign saved'); expect(container.textContent).toContain(campaignId); expect(container.textContent).toContain('Current campaign status is unavailable');
});
it('ignores old-role reads and does not refetch global campaigns for customer selection changes', async () => {
  let finish!: (response: Response) => void; readHandler = () => new Promise((resolve) => { finish = resolve; }); await render();
  readHandler = null; session.persona = 'manager_demo'; session.workspaceRole = 'manager'; await render();
  await act(async () => finish(ok({ asOf: at, total: 1, limit: 20, campaigns: [snapshot(['maya'], 'Old actor result')] })));
  expect(container.textContent).not.toContain('Old actor result'); const count = lists().length;
  session.selectedCustomerId = 'jordan'; await render(); expect(lists()).toHaveLength(count);
});
it('polls visible status every five seconds without overlap, refreshes on focus and ignores StrictMode completions', async () => {
  const finishes: ((response: Response) => void)[] = []; readHandler = () => new Promise((resolve) => { finishes.push(resolve); }); await render(true);
  expect(lists()).toHaveLength(2); await act(async () => vi.advanceTimersByTimeAsync(15000)); expect(lists()).toHaveLength(2);
  readHandler = null; await act(async () => finishes[1](listResult()));
  expect(container.textContent).toContain('No campaigns have been queued');
  await act(async () => finishes[0](ok({ asOf: at, limit: 20, total: 1, campaigns: [snapshot(['maya'], 'Discarded read')] })));
  expect(lists()).toHaveLength(2); expect(container.textContent).not.toContain('Discarded read');
  Object.defineProperty(document, 'hidden', { configurable: true, value: true }); await act(async () => { await vi.advanceTimersByTimeAsync(15000); window.dispatchEvent(new Event('focus')); }); expect(lists()).toHaveLength(2);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false }); await act(async () => document.dispatchEvent(new Event('visibilitychange'))); expect(lists()).toHaveLength(3);
  await act(async () => vi.advanceTimersByTimeAsync(5000)); expect(lists()).toHaveLength(4);
});
it('supports a second separately named and explicitly selected campaign after known receipt', async () => {
  let index = 0; postHandler = (body) => { const item = snapshot(body.customerIds, body.name); item.receipt.id = ++index === 1 ? campaignId : 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'; campaigns = [item, ...campaigns]; return ok(item.receipt); };
  await render(); await choose(); await click('Queue personalized messages'); const firstKey = JSON.parse(posts()[0][1].body).idempotencyKey;
  await click('Create another campaign'); expect(container.querySelectorAll('input:checked')).toHaveLength(0); expect(container.querySelector<HTMLInputElement>('input[name="campaignName"]')?.value).toBe('');
  await choose(['jordan'], 'November edit'); await click('Queue personalized messages');
  expect(posts()).toHaveLength(2); expect(JSON.parse(posts()[1][1].body).idempotencyKey).not.toBe(firstKey); expect(campaigns).toHaveLength(2);
});
it('limits explicit selection to ten with no automatic batching and exposes Campaigns to both staff roles', async () => {
  await render(); await choose(profiles.slice(0,10).map((p) => p.id)); expect(container.querySelectorAll('input:checked')).toHaveLength(10); expect(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[10].disabled).toBe(true);
  for (const role of ['operator', 'manager']) { session.workspaceRole = role; await act(async () => root.render(createElement(WorkspaceNav))); const link = Array.from(container.querySelectorAll('a')).find((item) => item.textContent === 'Campaigns'); expect(link?.getAttribute('href')).toBe('/campaigns/queued'); }
});
it('counts proof before raw states and partitions every member without treating queued as accepted', () => {
  const members = [command('maya',0,{ state:'needs_attention', effectiveOutcome:'accepted' }), command('jordan',1,{ state:'queued', effectiveOutcome:'failed' }), command('maya',0,{ state:'accepted' }), command(), command('maya',0,{ state:'skipped', reasonCode:'PROMOTIONS_DISABLED' })];
  const counts = campaignCounts(members); expect(counts).toEqual({ accepted:1, failed:1, attention:1, queued:1, running:0, skipped:1, cancelled:0 }); expect(Object.values(counts).reduce((a,b)=>a+b,0)).toBe(members.length);
});
it('rejects duplicate command proof, missing membership, unknown outcomes and a forged receipt audience', () => {
  expect(() => validateCampaignReceipt(savedReceipt(['maya']), normalizeCampaignBody('October edit',['jordan'],'request-key'))).toThrow();
  expect(() => validateCampaignSnapshot({ ...snapshot(), members:[] })).toThrow();
  expect(() => validateCampaignSnapshot({ ...snapshot(['maya','jordan']), members:[command(),command()] })).toThrow();
  expect(() => validateCampaignSnapshot({ ...snapshot(), members:[{ ...command(), effectiveOutcome:'delivered' }] })).toThrow();
  expect(() => validateCampaignList({ asOf:at,total:2,limit:20,campaigns:[snapshot()] })).toThrow();
  expect(() => validateCampaignSnapshot({ ...snapshot(), members:[{ ...command(), taskId:'not-a-uuid' }] })).toThrow();
  expect(() => normalizeCampaignBody('October edit',['maya'],'short')).toThrow();
  expect(() => normalizeCampaignBody('October\u0085edit',['maya'],'request-key')).toThrow();
});
