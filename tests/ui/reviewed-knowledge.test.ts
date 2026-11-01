// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReviewedKnowledge } from '../../src/components/ReviewedKnowledge';
import type { KnowledgeDetailWorkspace, KnowledgeHeadSummary, KnowledgeReceipt, KnowledgeRevision, KnowledgeScope, KnowledgeSource } from '../../src/contracts';
const stamp = '2026-11-01T18:00:00Z';
const future = () => new Date(Date.now() + 15 * 86400000).toISOString();
const scope: KnowledgeScope = { kind: 'business' };
const source: KnowledgeSource = { kind: 'product', id: 'cream', revision: 'digest-current', label: 'Cloud Cream · published product facts', scope, recordedAt: stamp, trust: 'canonical_record' };
function revision(number = 1): KnowledgeRevision { return { id: 'rev-' + number, noteId: 'note-1', revision: number, title: 'Reserve handoff guidance', body: 'Ask the operations team to check the saved fulfillment evidence.', state: 'proposed', createdAt: stamp, expiresAt: future(), sourceValidity: { status: 'current', checkedAt: stamp, invalidRefs: [] }, eligibility: { eligible: false, reason: 'PENDING_REVIEW' }, scope, tags: ['fulfillment'], supersedesRevisionId: number > 1 ? 'rev-' + (number - 1) : null, author: { kind: 'operator_authored', actorId: 'operator_demo', recordedAt: stamp }, sources: [source], review: null, retraction: null, trust: 'operator_proposed_context', authority: 'context_only' }; }
function workspace(): KnowledgeDetailWorkspace { const pending = revision(); return { asOf: stamp, head: { id: 'note-1', scope, version: 1, updatedAt: stamp, latestRevision: pending, pendingRevision: pending, currentReviewedRevision: null }, pendingRevision: pending, currentReviewedRevision: null, history: [], historyLimit: 20, hasMoreHistory: false, nextBeforeRevision: null }; }
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });
const fail = () => new Response(JSON.stringify({ ok: false, error: { code: 'CONFLICT', message: 'The knowledge revision changed.' } }), { status: 409 });
let host: HTMLDivElement, root: Root, actor: 'operator_demo' | 'manager_demo', customerId: string;
let current: KnowledgeDetailWorkspace | null; let fetchMock: ReturnType<typeof vi.fn>; let lose: boolean; let denial: boolean; let receiptPatch: Partial<KnowledgeReceipt> | null;
let heldRead: ((url: string) => Promise<Response>) | null;
const ledger = new Map<string, { signature: string; receipt: KnowledgeReceipt }>();
const button = (text: string) => { const found = Array.from(host.querySelectorAll('button')).find(node => node.textContent?.trim() === text || node.getAttribute('aria-label') === text); if (!found) throw new Error('Missing ' + text + '\n' + host.textContent); return found; };
const click = async (text: string) => { await act(async () => button(text).click()); };
const writes = () => fetchMock.mock.calls.filter(([, init]) => init.method === 'POST');
async function render(strict = false) { const panel = createElement(ReviewedKnowledge, { actorId: actor, customerId, customerName: customerId === 'maya' ? 'Maya Chen' : 'Jordan Lee' }); await act(async () => root.render(strict ? createElement(StrictMode, null, panel) : panel)); }
async function input(label: string, value: string) { await act(async () => { const container = Array.from(host.querySelectorAll('label')).find(node => node.firstChild?.textContent?.trim() === label)!; const field = container.querySelector('input,textarea')!; Object.getOwnPropertyDescriptor(field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); }); }
async function propose() { await click('Propose note'); await input('Title', 'Care guidance'); await input('Staff-authored context', 'Use the current saved sources when reviewing the customer case.'); await act(async () => host.querySelector<HTMLInputElement>('fieldset input[type=checkbox]')!.click()); await act(async () => host.querySelector('form[aria-label="Knowledge proposal"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear(); actor = 'operator_demo'; customerId = 'maya'; current = null; lose = false; denial = false; receiptPatch = null; heldRead = null; ledger.clear();
  fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const query = new URL(url, 'http://local').searchParams;
    if (init.method === 'GET') {
      if (heldRead) return heldRead(url);
      if (url.startsWith('/api/v1/knowledge/sources?')) { const requested: KnowledgeScope = query.get('scope') === 'customer' ? { kind: 'customer', customerId: query.get('customerId')! } : scope; return ok({ scope: requested, sources: [source], limit: 20, hasMore: false, nextCursor: null }); }
      if (url.startsWith('/api/v1/knowledge?')) { const requested = query.get('scope'); return ok({ asOf: stamp, filter: query.get('filter'), scope: requested, customerId: requested === 'customer' ? query.get('customerId') : null, counts: { heads: current ? 1 : 0, needsReview: current?.pendingRevision ? 1 : 0, active: current?.currentReviewedRevision?.eligibility.eligible ? 1 : 0, expired: 0, retracted: 0, sourceInvalid: 0 }, heads: current && current.head.scope.kind === requested ? [current.head] : [], limit: 20, hasMore: false, nextCursor: null }); }
      return ok(current);
    }
    const body = JSON.parse(init.body as string); if (denial) return fail();
    const action = url.endsWith('/review') ? 'review' : url.endsWith('/retract') ? 'retract' : url.endsWith('/revisions') ? 'correct' : 'propose';
    const signature = JSON.stringify([url, body]); let saved = ledger.get(body.idempotencyKey);
    if (saved && saved.signature !== signature) return fail();
    if (!saved) {
      if (action === 'propose') { current = workspace(); current.head.scope = body.scope; current.pendingRevision = { ...revision(), ...body, scope: body.scope }; current.head.latestRevision = current.pendingRevision!; current.head.pendingRevision = current.pendingRevision; }
      else { current!.head.version++;
        if (action === 'correct') { const next = { ...revision(current!.head.latestRevision.revision + 1), ...body, scope: current!.head.scope }; current!.pendingRevision = next; current!.head.pendingRevision = next; current!.head.latestRevision = next; }
        if (action === 'review') { const pending = current!.pendingRevision!; pending.review = { decision: body.decision, actorId: body.expectedActorId, decidedAt: stamp, notes: body.notes }; pending.state = body.decision === 'approve' ? 'active' : 'rejected'; pending.eligibility = { eligible: body.decision === 'approve', reason: body.decision === 'approve' ? null : 'REJECTED' }; if (body.decision === 'approve') { pending.trust = 'manager_reviewed_context'; current!.currentReviewedRevision = pending; current!.head.currentReviewedRevision = pending; } current!.head.latestRevision = pending; current!.history.push(pending); current!.pendingRevision = null; current!.head.pendingRevision = null; }
        if (action === 'retract') { current!.currentReviewedRevision!.retraction = { actorId: body.expectedActorId, retractedAt: stamp, reason: body.reason }; current!.currentReviewedRevision!.state = 'retracted'; current!.currentReviewedRevision!.eligibility = { eligible: false, reason: 'RETRACTED' }; }
      }
      const revisionId = action === 'review' ? url.split('/').at(-2)! : action === 'retract' ? body.currentReviewedRevisionId : current!.pendingRevision!.id;
      const receipt = { id: 'receipt-' + ledger.size, noteId: current!.head.id, revisionId, scope: current!.head.scope, headVersion: current!.head.version, actorId: body.expectedActorId, idempotencyKey: body.idempotencyKey, createdAt: stamp, action, decision: action === 'review' ? body.decision : null } as KnowledgeReceipt;
      saved = { signature, receipt }; ledger.set(body.idempotencyKey, saved);
    }
    if (lose) { lose = false; throw new Error('Lost response after commit'); }
    return ok({ receipt: { ...saved.receipt, ...receiptPatch }, workspace: current });
  }); vi.stubGlobal('fetch', fetchMock); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('filters knowledge on the server before discovery and reads without mutations', async () => {
  await render(); expect(fetchMock.mock.calls[0][0]).toContain('scope=business&filter=needs_review'); await click('Customer staff notes'); expect(fetchMock.mock.calls.at(-1)![0]).toContain('scope=customer&filter=needs_review&customerId=maya'); await click('All statuses / history'); expect(fetchMock.mock.calls.at(-1)![0]).toContain('filter=all'); expect(host.textContent).toContain('Staff notes for Maya Chen only.'); expect(host.textContent).toContain('not customer-confirmed facts or executable policy'); expect(writes()).toHaveLength(0);
});
it('submits an operator-authored note with the exact picked source token and expiry', async () => {
  await render(); await propose(); expect(writes()).toHaveLength(1); const body = JSON.parse(writes()[0][1].body as string); expect(body).toMatchObject({ title: 'Care guidance', scope: { kind: 'business' }, expectedActorId: 'operator_demo', sourceRefs: [{ kind: 'product', id: 'cream', expectedRevision: 'digest-current' }] }); expect(Number.isFinite(Date.parse(body.expiresAt))).toBe(true); expect(host.textContent).toContain('Pending review · inactive'); expect(host.textContent).not.toContain('Approve for context'); expect(ledger.size).toBe(1);
});
it('recovers the exact original command after a lost create response and remount', async () => {
  await render(); lose = true; await propose(); const first = writes()[0]; expect(localStorage.getItem('ambassadors.knowledge.v1.operator_demo.business')).not.toBeNull();
  await act(async () => root.unmount()); root = createRoot(host); await render(); expect(button('Propose note').disabled).toBe(true); await click('Recover saved knowledge request'); expect(writes()[1]).toEqual(first); expect(ledger.size).toBe(1); expect(localStorage.getItem('ambassadors.knowledge.v1.operator_demo.business')).toBeNull();
});
it('keeps uncertain recovery through a definitive recovery denial and does not replace its key', async () => {
  await render(); lose = true; await propose(); const saved = localStorage.getItem('ambassadors.knowledge.v1.operator_demo.business'); denial = true; await click('Recover saved knowledge request'); expect(localStorage.getItem('ambassadors.knowledge.v1.operator_demo.business')).toBe(saved); expect(button('Propose note').disabled).toBe(true); denial = false; await click('Recover saved knowledge request'); expect(ledger.size).toBe(1);
});
it('preserves active context while a correction awaits review and binds the latest base revision', async () => {
  current = workspace(); const active = revision(); active.state = 'active'; active.review = { decision: 'approve', actorId: 'manager_demo', notes: 'Reviewed source evidence.', decidedAt: stamp }; active.eligibility = { eligible: true, reason: null }; current.currentReviewedRevision = active; current.head.currentReviewedRevision = active; current.pendingRevision = null; current.head.pendingRevision = null; const rejected = revision(2); rejected.state = 'rejected'; current.head.latestRevision = rejected; current.history = [rejected];
  await render(); await click('Open note Reserve handoff guidance'); await click('Propose correction'); expect(host.textContent).toContain('current reviewed revision stays'); await act(async () => host.querySelector<HTMLInputElement>('fieldset input[type=checkbox]')!.click()); await act(async () => host.querySelector('form[aria-label="Knowledge proposal"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const body = JSON.parse(writes()[0][1].body as string); expect(body).toMatchObject({ expectedHeadVersion: 1, baseRevisionId: 'rev-2' }); expect(body).not.toHaveProperty('scope'); expect(current.currentReviewedRevision!.id).toBe('rev-1'); expect(current.pendingRevision!.id).toBe('rev-3'); expect(host.textContent).toContain('Current reviewed revision'); expect(host.textContent).toContain('Pending review · inactive'); expect(button('Propose correction').disabled).toBe(true);
});
it('requires a manager review of this exact revision and explicit context-only confirmation', async () => {
  current = workspace(); actor = 'manager_demo'; await render(); expect(host.textContent).not.toContain('Propose note'); await click('Open note Reserve handoff guidance'); expect(button('Approve for context').disabled).toBe(true); await input('Manager review notes', 'Sources, scope and expiry were checked.'); await act(async () => host.querySelector<HTMLInputElement>('[aria-label="Selected knowledge note"] input[type=checkbox]')!.click()); await act(async () => host.querySelector('[aria-label="Selected knowledge note"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(JSON.parse(writes()[0][1].body as string)).toMatchObject({ expectedActorId: 'manager_demo', expectedHeadVersion: 1, decision: 'approve' }); expect(writes()[0][0]).toContain('/note-1/revisions/rev-1/review'); expect(current.currentReviewedRevision!.authority).toBe('context_only'); expect(current.pendingRevision).toBeNull();
});
it('keeps malformed or mismatched receipts uncertain instead of confirming the wrong scope', async () => {
  await render(); receiptPatch = { scope: { kind: 'customer', customerId: 'jordan' } }; await propose(); expect(host.textContent).toContain('receipt does not match this request'); expect(localStorage.getItem('ambassadors.knowledge.v1.operator_demo.business')).not.toBeNull(); expect(button('Propose note').disabled).toBe(true);
});
it('fails closed before writing when browser recovery storage cannot save the command', async () => {
  await render(); await click('Propose note'); await input('Title', 'Valid note'); await input('Staff-authored context', 'This context has enough characters.'); await act(async () => host.querySelector<HTMLInputElement>('fieldset input[type=checkbox]')!.click()); const storage = localStorage;
  Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: storage.getItem.bind(storage), setItem() { throw new Error('Storage unavailable'); } } });
  try { await act(async () => host.querySelector('form[aria-label="Knowledge proposal"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); expect(writes()).toHaveLength(0); expect(host.textContent).toContain('Storage unavailable'); } finally { Object.defineProperty(window, 'localStorage', { configurable: true, value: storage }); }
});
it('ignores late old-scope reads under StrictMode and never shows another customer note', async () => {
  let finish!: (response: Response) => void; heldRead = () => new Promise(resolve => { finish = resolve; }); await render(true);
  heldRead = null; customerId = 'jordan'; await render(true); await click('Customer staff notes');
  const foreign = workspace(); foreign.head.scope = { kind: 'customer', customerId: 'maya' }; const foreignHead: KnowledgeHeadSummary = { ...foreign.head, latestRevision: { ...foreign.head.latestRevision, title: 'OLD MAYA ONLY' } };
  await act(async () => finish(ok({ asOf: stamp, scope: 'business', customerId: null, filter: 'needs_review', counts: { heads: 1, needsReview: 1, active: 0, expired: 0, retracted: 0, sourceInvalid: 0 }, heads: [foreignHead], limit: 20, hasMore: false, nextCursor: null })));
  expect(host.textContent).not.toContain('OLD MAYA ONLY'); expect(host.textContent).toContain('Staff notes for Jordan Lee only.'); expect(writes()).toHaveLength(0);
});

it('shows a changed source and prevents approving its pending context', async () => {
  current = workspace(); current.pendingRevision!.sourceValidity = { status: 'changed', checkedAt: stamp, invalidRefs: [{ kind: 'product', id: 'cream', reason: 'changed' }] }; actor = 'manager_demo'; await render(); await click('Open note Reserve handoff guidance'); await input('Manager review notes', 'The published source has changed.'); await act(async () => host.querySelector<HTMLInputElement>('[aria-label="Selected knowledge note"] input[type=checkbox]')!.click()); expect(button('Approve for context').disabled).toBe(true); expect(button('Reject context').disabled).toBe(false); expect(host.textContent).toContain('Source validity: changed'); await click('Reject context'); expect(JSON.parse(writes()[0][1].body as string).decision).toBe('reject');
});
it('retracts the exact reviewed revision with a manager reason, including after expiry', async () => {
  current = workspace(); const expired = revision(); expired.state = 'expired'; expired.eligibility = { eligible: false, reason: 'EXPIRED' }; expired.expiresAt = new Date(Date.now() - 86400000).toISOString(); current.pendingRevision = null; current.head.pendingRevision = null; current.currentReviewedRevision = expired; current.head.currentReviewedRevision = expired; actor = 'manager_demo';
  await render(); await click('Open note Reserve handoff guidance'); await input('Retraction reason', 'This context should no longer be used.'); await click('Retract context'); expect(writes()[0][0]).toBe('/api/v1/knowledge/note-1/retract'); expect(JSON.parse(writes()[0][1].body as string)).toMatchObject({ currentReviewedRevisionId: 'rev-1', expectedHeadVersion: 1, expectedActorId: 'manager_demo' }); expect(host.textContent).toContain('retracted'); expect(host.textContent).toContain('No older revisions.');
});
it.each([{ idempotencyKey: 'another-key' }, { actorId: 'manager_demo' }, { id: '' }, { headVersion: 99 }])('retains exact recovery for a receipt that fails binding %j', async patch => {
  await render(); receiptPatch = patch; await propose(); expect(host.textContent).toContain('receipt does not match this request'); expect(localStorage.getItem('ambassadors.knowledge.v1.operator_demo.business')).not.toBeNull(); expect(button('Propose note').disabled).toBe(true);
});
it('restores uncertain knowledge recovery only in the original staff role', async () => {
  await render(); lose = true; await propose(); const original = writes()[0]; actor = 'manager_demo'; await render(); expect(host.textContent).not.toContain('Recover saved knowledge request'); expect(localStorage.getItem('ambassadors.knowledge.v1.operator_demo.business')).not.toBeNull(); actor = 'operator_demo'; await render(); await click('Recover saved knowledge request'); expect(writes()[1]).toEqual(original); expect(ledger.size).toBe(1);
});

it('labels a failed selected-note refresh as historical and blocks review until a fresh read', async () => {
  current = workspace(); actor = 'manager_demo'; await render(); await click('Open note Reserve handoff guidance'); await input('Manager review notes', 'All source evidence was reviewed.'); await act(async () => host.querySelector<HTMLInputElement>('[aria-label="Selected knowledge note"] input[type=checkbox]')!.click()); expect(button('Approve for context').disabled).toBe(false);
  const original = fetchMock.getMockImplementation()! as (url: string, init: RequestInit) => Promise<Response>; fetchMock.mockImplementation((url: string, init: RequestInit) => init.method === 'GET' && url === '/api/v1/knowledge/note-1' ? Promise.resolve(fail()) : original(url, init)); await click('Refresh knowledge'); expect(host.textContent).toContain('Showing the last verified note snapshot; actions need a fresh read.'); expect(button('Approve for context').disabled).toBe(true); await act(async () => host.querySelector('[aria-label="Selected knowledge note"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); expect(writes()).toHaveLength(0);
  fetchMock.mockImplementation(original); current.head.version = 2; await click('Refresh knowledge'); expect(host.textContent).not.toContain('actions need a fresh read'); expect(button('Approve for context').disabled).toBe(true); expect(host.querySelector<HTMLInputElement>('[aria-label="Selected knowledge note"] input[type=checkbox]')!.checked).toBe(false);
});
it('retries a failed canonical source picker without closing or submitting the draft', async () => {
  await render(); const original = fetchMock.getMockImplementation()! as (url: string, init: RequestInit) => Promise<Response>; fetchMock.mockImplementation((url: string, init: RequestInit) => url.startsWith('/api/v1/knowledge/sources?') ? Promise.resolve(fail()) : original(url, init)); await click('Propose note'); expect(host.textContent).toContain('Retry sources'); expect(button('Submit for manager review').disabled).toBe(true); fetchMock.mockImplementation(original); await click('Retry sources'); expect(host.textContent).toContain('Cloud Cream · published product facts'); expect(host.textContent).not.toContain('Retry sources'); expect(writes()).toHaveLength(0);
});
it('fences an older list response after a reviewed mutation returns its fresh detail', async () => {
  current = workspace(); actor = 'manager_demo'; await render(); await click('Open note Reserve handoff guidance'); await input('Manager review notes', 'This exact source revision was checked.'); await act(async () => host.querySelector<HTMLInputElement>('[aria-label="Selected knowledge note"] input[type=checkbox]')!.click());
  const oldHead = structuredClone(current.head); const original = fetchMock.getMockImplementation()! as (url: string, init: RequestInit) => Promise<Response>; let finish!: (response: Response) => void; let hold = true;
  fetchMock.mockImplementation((url: string, init: RequestInit) => { if (hold && init.method === 'GET' && url.startsWith('/api/v1/knowledge?')) { hold = false; return new Promise<Response>(resolve => { finish = resolve; }); } return original(url, init); });
  await click('Refresh knowledge'); expect(button('Approve for context').disabled).toBe(false); await act(async () => host.querySelector('[aria-label="Selected knowledge note"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await act(async () => finish(ok({ asOf: stamp, scope: 'business', customerId: null, filter: 'needs_review', counts: { heads: 1, needsReview: 1, active: 0, expired: 0, retracted: 0, sourceInvalid: 0 }, heads: [oldHead], limit: 20, hasMore: false, nextCursor: null })));
  expect(host.textContent).toContain('Current reviewed revision'); expect(host.textContent).not.toContain('Pending review · inactive'); expect(host.querySelector('[aria-label="Open note Reserve handoff guidance"]')!.textContent).not.toContain('Pending revision'); expect(writes()).toHaveLength(1);
});
