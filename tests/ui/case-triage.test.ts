// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CaseTriageQueue } from '../../src/components/CaseTriageQueue';
import type { CaseTriageItem } from '../../src/contracts/case-triage';
import { caseTriageStorageKey, defaultCaseTriageFilters, normalizeCaseTriageFilters, serializeSavedCaseTriageViews } from '../../src/lib/client/case-triage';

const session = vi.hoisted(() => ({
  authMode: 'local-demo' as 'local-demo' | 'supabase',
  hostedSession: undefined as { actorId: string; role: 'operator' | 'manager'; orgId: 'northline'; expiresAt: number; simulated: false } | undefined,
  persona: 'operator_demo' as string | null,
  workspaceRole: 'operator' as 'operator' | 'manager',
  selectedCustomerId: 'maya',
  customers: [{ id: 'maya', name: 'Maya Chen' }, { id: 'jordan', name: 'Jordan Lee' }],
  busy: false,
  restoring: false,
}));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));

const item = (id: string, customerId = 'maya'): CaseTriageItem => ({
  case: { id, runId: 'run-' + id, customerId, failureCode: 'STORE_FULFILLMENT_RULE_MISSING', state: 'pending', productId: 'product-1', summary: 'Resolve fulfillment for ' + id },
  revision: 2,
  severity: 'high',
  dueAt: '2099-01-01T00:00:00.000Z',
  assignee: null,
});
const page = (items: CaseTriageItem[] = [item('case-1')], nextCursor: string | null = null) => ({ items, total: items.length + (nextCursor ? 1 : 0), nextCursor, limit: 20 });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
let root: Root;
let container: HTMLDivElement;
const render = () => act(async () => root.render(createElement(CaseTriageQueue)));
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
function select(id: string) { return container.querySelector<HTMLSelectElement>('#' + id)!; }
function button(text: string) { return Array.from(container.querySelectorAll('button')).find(node => node.textContent?.includes(text)); }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  session.authMode = 'local-demo'; session.hostedSession = undefined; session.persona = 'operator_demo'; session.workspaceRole = 'operator'; session.selectedCustomerId = 'maya'; session.busy = false; session.restoring = false;
  session.customers = [{ id: 'maya', name: 'Maya Chen' }, { id: 'jordan', name: 'Jordan Lee' }];
  window.localStorage.clear();
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

it('reads an organization-wide page with exact server totals and links to the existing case view', async () => {
  const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => ok(page([item('case-1'), item('case-2', 'jordan')])));
  vi.stubGlobal('fetch', fetchMock);
  await render(); await settle();
  expect(container.textContent).toContain('Organization-wide');
  expect(container.textContent).toContain('Resolve fulfillment for case-1');
  expect(container.textContent).toContain('Showing 2 of 2 matching cases');
  expect(container.querySelector('a[href="/operator?caseId=case-1"]')).not.toBeNull();
  const request = new URL(String(fetchMock.mock.calls[0][0]), 'http://localhost');
  expect(request.pathname).toBe('/api/v1/cases/triage/page');
  expect(request.searchParams.get('status')).toBe('open');
  expect(request.searchParams.get('customerId')).toBeNull();
  expect(request.searchParams.get('limit')).toBe('20');
  session.selectedCustomerId = 'jordan'; await render();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('resets the cursor when a filter changes and keeps pages bounded at twenty', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(ok(page([item('case-1')], 'cursor-2')))
    .mockResolvedValue(ok(page([item('case-2')] )));
  vi.stubGlobal('fetch', fetchMock);
  await render(); await settle();
  await act(async () => button('Next')?.click()); await settle();
  const second = new URL(String(fetchMock.mock.calls[1][0]), 'http://localhost');
  expect(second.searchParams.get('cursor')).toBe('cursor-2'); expect(second.searchParams.get('limit')).toBe('20');
  await act(async () => { select('triage-severity').value = 'urgent'; select('triage-severity').dispatchEvent(new Event('change', { bubbles: true })); }); await settle();
  const third = new URL(String(fetchMock.mock.calls[2][0]), 'http://localhost');
  expect(third.searchParams.get('severity')).toBe('urgent'); expect(third.searchParams.get('cursor')).toBeNull(); expect(third.searchParams.get('limit')).toBe('20');
});

it('fences a deferred response after the staff session changes', async () => {
  const pending: Array<(response: Response) => void> = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => pending.push(resolve))));
  await render();
  expect(pending).toHaveLength(1);
  session.persona = 'manager_demo'; session.workspaceRole = 'manager'; await render();
  expect(pending).toHaveLength(2);
  await act(async () => pending[0](ok(page([item('old-case')])))); await settle();
  expect(container.textContent).not.toContain('old-case');
  await act(async () => pending[1](ok(page([item('manager-case')])))); await settle();
  expect(container.textContent).toContain('manager-case');
});

it('ignores malformed saved views and keeps storage limited to filter preferences', async () => {
  window.localStorage.setItem(caseTriageStorageKey('operator_demo', 'operator'), JSON.stringify({ views: [
    { id: 'bad-q', name: 'Wildcard query', filters: { ...defaultCaseTriageFilters, q: 'urgent*' } },
    { id: 'bad-customer', name: 'Punctuated customer', filters: { ...defaultCaseTriageFilters, customerId: 'maya/notes' } },
    { id: 'bad-name', name: 'bad\nname', filters: defaultCaseTriageFilters },
  ] }));
  vi.stubGlobal('fetch', vi.fn(async (_path: string, _init?: RequestInit) => ok(page())));
  await render(); await settle();
  expect(container.textContent).toContain('No browser-only views saved yet.');
  expect(JSON.parse(window.localStorage.getItem(caseTriageStorageKey('operator_demo', 'operator'))!).views).toHaveLength(0);
  const input = container.querySelector<HTMLInputElement>('#triage-view-name')!;
  await act(async () => { const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; setValue.call(input, 'Urgent'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { select('triage-severity').value = 'urgent'; select('triage-severity').dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => button('Save current view')?.click());
  const stored = window.localStorage.getItem(caseTriageStorageKey('operator_demo', 'operator'))!;
  expect(stored).not.toContain('case-'); expect(stored).not.toContain('notes'); expect(stored).toContain('urgent');
  expect(container.textContent).toContain('Urgent');
  await act(async () => Array.from(container.querySelectorAll('button')).find(node => node.textContent === 'Delete')?.click());
  expect(container.textContent).toContain('No browser-only views saved yet.');
});

it('canonicalizes saved views instead of retaining arbitrary filter or view fields', () => {
  expect(normalizeCaseTriageFilters({ ...defaultCaseTriageFilters, q: 'a'.repeat(81) })).toBeNull();
  expect(normalizeCaseTriageFilters({ ...defaultCaseTriageFilters, customerId: 'a'.repeat(201) })).toBeNull();
  expect(normalizeCaseTriageFilters({ ...defaultCaseTriageFilters, q: 'bad\u0001query' })).toBeNull();
  expect(normalizeCaseTriageFilters({ ...defaultCaseTriageFilters, q: 'bad*query' })).toBeNull();
  expect(normalizeCaseTriageFilters({ ...defaultCaseTriageFilters, customerId: 'maya/notes' })).toBeNull();
  const serialized = serializeSavedCaseTriageViews([{
    id: 'safe-view',
    name: 'Safe view',
    filters: { ...defaultCaseTriageFilters, q: 'urgent', customerId: 'maya_1', unexpected: 'notes' } as typeof defaultCaseTriageFilters & { unexpected: string },
    unexpected: { caseId: 'case-1', notes: 'do not persist' },
  } as unknown as Parameters<typeof serializeSavedCaseTriageViews>[0][number]]);
  expect(serialized).not.toBeNull();
  const stored = JSON.parse(serialized!);
  expect(stored.views).toEqual([{ id: 'safe-view', name: 'Safe view', filters: { ...defaultCaseTriageFilters, q: 'urgent', customerId: 'maya_1' } }]);
});

it('does not read or expose the queue before a staff role is available', async () => {
  session.persona = null;
  const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => ok(page())); vi.stubGlobal('fetch', fetchMock);
  await render(); await settle();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(container.textContent).toContain('Choose Operator or Manager');
  expect(container.querySelector('[aria-label="Triage filters"]')).toBeNull();
});
