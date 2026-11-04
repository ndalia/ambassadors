// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { samplePlaybooks } from '../../src/fixtures/demo-data';
const session = vi.hoisted(() => ({ authMode: 'local', persona: 'operator_demo' as string | null, selectedCustomerId: 'maya', customers: [], busy: false }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/components/ReviewedKnowledge', () => ({ ReviewedKnowledge: () => null }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));
import Intelligence from '../../src/app/(workspace)/intelligence/page';
const metrics = { totalRequests: 0, completedOutcomes: 0, orders: 0, escalations: 0, operatorMinutes: 0, automatedPlaybookReuses: 0, a2aRequests: 0, topFailureCodes: [], dataMode: 'live_demo' };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
let root: Root; let host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); session.persona = 'operator_demo'; host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
it('ignores a local playbook read that completes after the staff role changes', async () => {
  let finishOld!: (value: Response) => void;
  let finishNew!: (value: Response) => void;
  let reads = 0;
  vi.stubGlobal('fetch', vi.fn((path: string) => path === '/api/v1/dashboard' ? Promise.resolve(ok(metrics)) : new Promise<Response>(resolve => { if (++reads === 1) finishOld = resolve; else finishNew = resolve; })));
  await act(async () => root.render(createElement(Intelligence)));
  session.persona = 'manager_demo';
  await act(async () => root.render(createElement(Intelligence)));
  await act(async () => finishOld(ok([{ ...samplePlaybooks[0], description: 'Outdated staff response' }])));
  expect(host.textContent).not.toContain('Outdated staff response');
  await act(async () => finishNew(ok([])));
  expect(host.textContent).toContain('No playbooks recorded.');
});
