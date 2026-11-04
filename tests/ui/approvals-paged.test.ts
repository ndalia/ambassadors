// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { samplePlaybooks, sampleCases } from '../../src/fixtures/demo-data';

vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => ({ authMode: 'supabase', persona: 'manager_demo', customers: [] }) }));
vi.mock('../../src/components/RecoveryApprovalQueue', () => ({ RecoveryApprovalQueue: () => null }));
vi.mock('../../src/components/PlaybookReviewCard', () => ({ PlaybookReviewCard: ({ playbook }: { playbook: { id: string } }) => createElement('article', null, playbook.id) }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));
import Approvals from '../../src/app/(workspace)/approvals/page';
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
let root: Root; let host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
it('counts the full proposed queue and reads only each page and its exact source cases', async () => {
  const fetcher = vi.fn(async (path: string) => {
    if (path.startsWith('/api/v1/playbooks/page?')) {
      const later = path.includes('cursor=');
      return ok({ items: [{ ...samplePlaybooks[0], id: later ? 'later-proposal' : 'first-proposal', status: 'proposed', sourceCaseId: sampleCases[0].id }], total: 1500, nextCursor: later ? null : 'next-cursor', limit: 20 });
    }
    if (path.startsWith('/api/v1/cases/page?')) return ok({ items: [sampleCases[0]], total: 1, nextCursor: null, limit: 1 });
    if (path.startsWith('/api/v1/runs/')) return ok({ events: [], id: sampleCases[0].runId });
    if (path === '/api/v1/dashboard') return ok({ dataMode: 'live_demo' });
    throw new Error('Unexpected unbounded request: ' + path);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(Approvals)));
  expect(host.textContent).toContain('1500 playbook proposals awaiting review');
  expect(host.textContent).toContain('first-proposal');
  expect(fetcher.mock.calls.some(([path]) => path.includes('/cases/page?') && path.includes('id='))).toBe(true);
  await act(async () => Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Next')!.click());
  expect(host.textContent).toContain('later-proposal'); expect(host.textContent).not.toContain('first-proposal');
  expect(fetcher.mock.calls.some(([path]) => path.includes('cursor=next-cursor'))).toBe(true);
  expect(fetcher.mock.calls.some(([path]) => path === '/api/v1/playbooks' || path === '/api/v1/cases')).toBe(false);
});
