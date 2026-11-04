// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CaseWorkWorkspace } from '../../src/contracts/case-work';

const session = vi.hoisted(() => ({ persona: 'operator_demo' as 'operator_demo' | 'manager_demo' | null }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));

import { CaseWorkPanel } from '../../src/components/CaseWorkPanel';

const at = '2026-11-03T20:00:00.000Z';
const workspace = (caseId: string, assignee: 'operator_demo' | 'manager_demo' | null, revision = 0): CaseWorkWorkspace => ({
  asOf: at,
  caseId,
  state: 'pending',
  revision,
  severity: 'normal',
  dueAt: null,
  assignee: assignee ? { actorId: assignee, role: assignee === 'manager_demo' ? 'manager' : 'operator' } : null,
  staff: [{ actorId: 'operator_demo', role: 'operator' }, { actorId: 'manager_demo', role: 'manager' }],
  audit: [],
  auditCount: 0,
  nextCursor: null,
});
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
let root: Root;
let container: HTMLDivElement;
const fetchMock = vi.fn();

async function render(caseId: string, caseState: CaseWorkWorkspace['state'] = 'pending') {
  await act(async () => { root.render(createElement(CaseWorkPanel, { caseId, caseState })); await Promise.resolve(); });
}
const ownerLabel = () => container.querySelector('label')?.textContent ?? '';
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent === label);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  session.persona = 'operator_demo';
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it('does not let an older selected-case read overwrite the newer case', async () => {
  const pending = new Map<string, (response: Response) => void>();
  fetchMock.mockImplementation((url: string) => new Promise<Response>(resolve => { pending.set(url, resolve); }));
  await render('case-a');
  await render('case-b');
  const caseA = '/api/v1/cases/case-a/work?limit=20'; const caseB = '/api/v1/cases/case-b/work?limit=20';
  await act(async () => pending.get(caseB)!(ok(workspace('case-b', 'manager_demo'))));
  expect(ownerLabel()).toContain('manager_demo');
  await act(async () => pending.get(caseA)!(ok(workspace('case-a', 'operator_demo'))));
  expect(ownerLabel()).toContain('manager_demo');
});

it('fences a pending mutation when the signed-in staff actor changes', async () => {
  let resolveMutation!: (response: Response) => void;
  fetchMock.mockImplementation(async (url: string, input: RequestInit) => {
    if (input.method === 'GET') return ok(workspace('case-a', session.persona === 'manager_demo' ? 'manager_demo' : null));
    expect(url).toBe('/api/v1/cases/case-a/work/claim');
    return new Promise<Response>(resolve => { resolveMutation = resolve; });
  });
  await render('case-a');
  await act(async () => { button('Claim case')!.click(); await Promise.resolve(); });
  const body = JSON.parse(fetchMock.mock.calls.find(([, init]) => init.method === 'POST')![1].body as string);
  expect(body.expectedActorId).toBe('operator_demo');
  session.persona = 'manager_demo';
  await render('case-a');
  expect(ownerLabel()).toContain('manager_demo');
  await act(async () => resolveMutation(ok({ receipt: { id: 'receipt-a', action: 'claim', caseId: 'case-a', actorId: 'operator_demo', version: 1, idempotencyKey: body.idempotencyKey, createdAt: at }, workspace: workspace('case-a', 'operator_demo', 1) })));
  expect(ownerLabel()).toContain('manager_demo');
});
