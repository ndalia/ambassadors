// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Operator from '../../src/app/(workspace)/operator/page';
import type { Customer, HumanCase, Product } from '../../src/contracts';

const session = vi.hoisted(() => ({ persona: 'operator_demo' as string | null }));
const navigation = vi.hoisted(() => ({ query: '', replace: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, useSearchParams: () => new URLSearchParams(navigation.query) }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));
const maya: Customer = { id: 'maya', name: 'Maya Chen', segment: 'loyal', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true };
const jordan: Customer = { ...maya, id: 'jordan', name: 'Jordan Lee' };
const product: Product = { id: 'cream-top', name: 'Cream top', category: 'tops', color: 'cream', tags: ['minimal'], priceCents: 5500, isSale: false, imageHint: 'Cream top' };
const first: HumanCase = { id: 'case-first', runId: 'run-first', customerId: 'maya', productId: product.id, state: 'pending', failureCode: 'STORE_FULFILLMENT_RULE_MISSING', summary: 'First pending fulfillment case' };
const target: HumanCase = { ...first, id: 'case-target', runId: 'run-target', customerId: 'jordan', state: 'in_progress', summary: 'Targeted Jordan fulfillment case' };
const resolved: HumanCase = { ...first, id: 'case-resolved', runId: 'run-resolved', state: 'resolved', summary: 'Resolved fulfillment case', resolution: 'Completed within policy.', evidence: 'Checked stock and consent.' };
const cases = [first, target, resolved];
const caseWork = {
  asOf: '2026-11-03T20:00:00.000Z',
  caseId: target.id,
  state: 'in_progress',
  revision: 3,
  severity: 'normal',
  dueAt: null,
  assignee: { actorId: 'operator_demo', role: 'operator' },
  staff: [{ actorId: 'operator_demo', role: 'operator' }, { actorId: 'manager_demo', role: 'manager' }],
  audit: [],
  auditCount: 0,
  nextCursor: null,
};
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
function responseFor(path: string) {
  if (path === '/api/v1/cases') return ok(cases);
  if (path === '/api/v1/customers') return ok([maya, jordan]);
  if (path === '/api/v1/catalog') return ok([product]);
  if (path === '/api/v1/playbooks') return ok([]);
  if (path === '/api/v1/cases/case-target/work?limit=20') return ok(caseWork);
  if (path.endsWith('/summary')) {
    const runId = path.split('/').at(-2)!;
    return ok({ id: runId, customerId: runId === target.runId ? 'jordan' : 'maya', state: 'needs_human', task: 'Purchase requested item' });
  }
  if (path.includes('/events/page?')) return ok({ items: [], total: 0, nextCursor: null, limit: 20 });
  throw new Error('Unexpected request ' + path);
}
let root: Root;
let container: HTMLDivElement;
function detail() { return container.querySelector('.case-detail'); }
async function chooseCase(text: string) { await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('.case-select')).find((button) => button.textContent?.includes(text))!.click()); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); session.persona = 'operator_demo'; navigation.query = ''; navigation.replace.mockReset(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('opens the exact persisted fulfillment case and its actual customer and trace', async () => {
  navigation.query = 'caseId=case-target'; const fetchMock = vi.fn().mockImplementation(async (path: string) => responseFor(path)); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(Operator)));
  expect(detail()?.textContent).toContain(target.summary); expect(detail()?.textContent).toContain('Jordan Lee'); expect(detail()?.textContent).toContain('in progress'); expect(detail()?.textContent).not.toContain(first.summary);
  expect(fetchMock.mock.calls.some((call) => call[0] === '/api/v1/runs/run-target/summary')).toBe(true); expect(fetchMock.mock.calls.some((call) => call[0] === '/api/v1/runs/run-target/events/page?limit=20')).toBe(true); expect(fetchMock.mock.calls.some((call) => call[0] === '/api/v1/runs/run-first/summary')).toBe(false); expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('uses the returned case state for a resolved deep link', async () => {
  navigation.query = 'caseId=case-resolved'; vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => responseFor(path)));
  await act(async () => root.render(createElement(Operator))); expect(detail()?.textContent).toContain(resolved.summary); expect(detail()?.textContent).toContain('Fulfillment completed.'); expect(container.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.textContent).toBe('Resolved · 1');
});

it('lets a Manager inspect ownership and unassign without exposing fulfillment resolution', async () => {
  session.persona = 'manager_demo'; navigation.query = 'caseId=case-target';
  const fetchMock = vi.fn().mockImplementation(async (path: string) => responseFor(path)); vi.stubGlobal('fetch', fetchMock);
  await act(async () => { root.render(createElement(Operator)); await new Promise(resolve => setTimeout(resolve, 20)); });

  const work = container.querySelector<HTMLElement>('[aria-label="Case work"]');
  expect(work?.textContent).toContain('operator_demo');
  const handoff = work?.querySelector<HTMLSelectElement>('select[aria-label="Handoff target"]');
  expect(handoff).not.toBeNull();
  expect(handoff?.disabled).toBe(false);
  expect(handoff?.querySelector<HTMLOptionElement>('option[value=""]')?.disabled).toBe(false);
  expect(container.querySelector('.resolution-form')).toBeNull();
  expect(container.querySelector('form')).toBeNull();
  expect(fetchMock.mock.calls.some(([path, init]) => path.endsWith('/resolve') && init?.method === 'POST')).toBe(false);
});

it('does not open the first case when a targeted case is absent and allows explicit manual selection', async () => {
  navigation.query = 'caseId=case-missing'; const fetchMock = vi.fn().mockImplementation(async (path: string) => responseFor(path)); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(Operator))); expect(container.textContent).toContain('That fulfillment case was not found.'); expect(detail()).toBeNull(); expect(fetchMock.mock.calls.some((call) => call[0].startsWith('/api/v1/runs/'))).toBe(false);
  await chooseCase('Maya Chen'); expect(detail()?.textContent).toContain(first.summary); expect(container.textContent).not.toContain('That fulfillment case was not found.');
});

it('consumes the initial target after manual case selection so refresh does not force it again', async () => {
  navigation.query = 'caseId=case-target'; vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => responseFor(path)));
  await act(async () => root.render(createElement(Operator))); await chooseCase('Maya Chen');
  await act(async () => window.dispatchEvent(new Event('ambassadors:workflow-updated')));
  expect(detail()?.textContent).toContain(first.summary); expect(detail()?.textContent).not.toContain(target.summary);
});

it('ignores a late old-target queue read after a new case query is opened', async () => {
  navigation.query = 'caseId=case-target'; let finish: (value: Response) => void = () => {}; let reads = 0;
  vi.stubGlobal('fetch', vi.fn().mockImplementation((path: string) => path === '/api/v1/cases' && ++reads === 1 ? new Promise<Response>((resolve) => { finish = resolve; }) : Promise.resolve(responseFor(path))));
  await act(async () => root.render(createElement(Operator))); navigation.query = 'caseId=case-resolved'; await act(async () => root.render(createElement(Operator)));
  await act(async () => finish(ok(cases))); expect(detail()?.textContent).toContain(resolved.summary); expect(detail()?.textContent).not.toContain(target.summary);
});

it.each(['caseId=..%2Fsecret', 'caseId=case-first&caseId=case-target', 'caseId='])('rejects a malformed case query before reading or mutating: %s', async (query) => {
  navigation.query = query; const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock); await act(async () => root.render(createElement(Operator)));
  expect(container.textContent).toContain('This fulfillment case link is invalid.'); expect(fetchMock).not.toHaveBeenCalled();
});
