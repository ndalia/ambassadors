// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import ApprovalsPage from '../../src/app/(workspace)/approvals/page';
import { recoveryDetail, okResponse } from './recovery-fixtures';

const session = vi.hoisted(() => ({ persona: 'manager_demo' as string | null, workspaceRole: 'manager', customers: [] }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));

it('loads a fresh recovery queue through manager/operator switches while the old manager mutation is deferred', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  let finishDecision: (value: Response) => void = () => {};
  const fetchMock = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Promise<Response>((resolve) => { finishDecision = resolve; });
    if (path === '/api/v1/recovery-cases') return okResponse({ cases: [recoveryDetail.recoveryCase] });
    if (path === '/api/v1/dashboard') return okResponse({ dataMode: 'live_demo' });
    if (path === '/api/v1/playbooks' || path === '/api/v1/cases') return okResponse([]);
    throw new Error('Unexpected request ' + path);
  }); vi.stubGlobal('fetch', fetchMock);
  const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
  const findButton = (label: string) => Array.from(container.querySelectorAll('button')).find((node) => node.textContent === label)!;
  try {
    await act(async () => root.render(createElement(ApprovalsPage)));
    await act(async () => {
      const area = container.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Reviewed exact recovery item, price and evidence.');
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    await act(async () => findButton('Approve offer').click());
    expect(container.textContent).toContain('Recording decision…');
    session.persona = 'operator_demo'; session.workspaceRole = 'operator';
    await act(async () => root.render(createElement(ApprovalsPage)));
    expect(container.textContent).toContain('Read-only. A manager applies this decision.');
    session.persona = 'manager_demo'; session.workspaceRole = 'manager';
    await act(async () => root.render(createElement(ApprovalsPage)));
    expect(container.textContent).toContain('1 shipment recovery offer awaiting review');
    expect(container.textContent).not.toContain('Recording decision…');
    expect(findButton('Refresh offers').disabled).toBe(false);
    expect(container.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);
    await act(async () => finishDecision(okResponse({ ...recoveryDetail, recoveryCase: { ...recoveryDetail.recoveryCase, offer: { ...recoveryDetail.recoveryCase.offer!, status: 'approved', version: 2 } } })));
    expect(container.textContent).not.toContain('Offer decision recorded: approved.');
    expect(container.textContent).toContain('proposed · version 1');
    expect(findButton('Refresh offers').disabled).toBe(false);
    expect(fetchMock.mock.calls.filter((call) => call[1].method === 'POST')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  }
});
