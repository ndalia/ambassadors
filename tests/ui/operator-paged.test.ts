// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Operator from '../../src/app/(workspace)/operator/page';
import type { Customer, HumanCase, Product } from '../../src/contracts';

const session = vi.hoisted(() => ({ persona: 'operator_demo' as string | null, authMode: 'supabase' as string }));
const navigation = vi.hoisted(() => ({ query: '', replace: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, useSearchParams: () => new URLSearchParams(navigation.query) }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));

const customer: Customer = { id: 'jordan', name: 'Jordan Lee', segment: 'loyal', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true };
const product: Product = { id: 'cream-top', name: 'Cream top', category: 'tops', color: 'cream', tags: ['minimal'], priceCents: 5500, isSale: false, imageHint: 'Cream top' };
const target: HumanCase = { id: 'case-target', runId: 'run-target', customerId: customer.id, productId: product.id, state: 'resolved', failureCode: 'STORE_FULFILLMENT_RULE_MISSING', summary: 'Targeted Jordan case', resolution: 'Completed.', evidence: 'Verified.' };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
const page = (items: unknown[], total = items.length, nextCursor: string | null = null) => ({ items, total, nextCursor, limit: 20 });

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  session.persona = 'operator_demo'; session.authMode = 'supabase'; navigation.query = 'caseId=case-target';
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('uses bounded case pages and an exact deep-link lookup instead of the legacy whole-table read', async () => {
  const requests: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    requests.push(path);
    if (path.startsWith('/api/v1/cases/page?id=')) return ok(page([target]));
    if (path.startsWith('/api/v1/cases/page?status=resolved')) return ok(page([target]));
    if (path.startsWith('/api/v1/cases/page?')) return ok(page([], 0));
    if (path === '/api/v1/catalog') return ok([product]);
    if (path === '/api/v1/customers/jordan') return ok(customer);
    if (path.startsWith('/api/v1/playbooks/page')) return ok(page([]));
    if (path === '/api/v1/runs/run-target/summary') return ok({ id: 'run-target', customerId: customer.id, state: 'completed', task: 'Fulfill' });
    if (path === '/api/v1/runs/run-target/events/page?limit=20') return ok(page([]));
    throw new Error('Unexpected request ' + path);
  }));
  await act(async () => { root.render(createElement(Operator)); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(container.querySelector('.case-detail')?.textContent).toContain(target.summary);
  expect(requests.some(path => path.startsWith('/api/v1/cases?'))).toBe(false);
  expect(requests.some(path => path.startsWith('/api/v1/cases/page?id=case-target'))).toBe(true);
  expect(requests.filter(path => path.startsWith('/api/v1/cases/page')).length).toBeGreaterThanOrEqual(5);
});

it('keeps an exact deep-link case visible when its filtered page is outside the first page', async () => {
  navigation.query = 'caseId=case-target';
  const firstPage: HumanCase = { ...target, id: 'case-first', summary: 'First case', runId: 'run-first' };
  const requests: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    requests.push(path);
    if (path.startsWith('/api/v1/cases/page?id=')) return ok(page([target]));
    if (path.startsWith('/api/v1/cases/page?status=resolved')) return ok(page([firstPage], 21, 'later'));
    if (path.startsWith('/api/v1/cases/page?')) return ok(page([firstPage], 21, 'later'));
    if (path === '/api/v1/catalog') return ok([product]);
    if (path === '/api/v1/customers/jordan') return ok(customer);
    if (path.startsWith('/api/v1/playbooks/page')) return ok(page([]));
    if (path.endsWith('/summary')) return ok({ id: path.split('/').at(-2), customerId: customer.id, state: 'completed', task: 'Fulfill' });
    if (path.includes('/events/page?')) return ok(page([]));
    throw new Error('Unexpected request ' + path);
  }));
  await act(async () => { root.render(createElement(Operator)); await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(container.querySelector('.case-detail')?.textContent).toContain(target.summary);
  expect(requests.some(path => path.startsWith('/api/v1/cases/page?status=resolved'))).toBe(true);
});

it('ignores a late customer read from an older queue refresh', async () => {
  navigation.query = '';
  const oldCase: HumanCase = { ...target, id: 'case-old', runId: 'run-old', state: 'pending', summary: 'Old queue case' };
  const newCase: HumanCase = { ...target, id: 'case-new', runId: 'run-new', state: 'pending', summary: 'New queue case' };
  let openReads = 0;
  let customerReads = 0;
  let releaseOldCustomer!: () => void;
  const oldCustomer = new Promise<Response>(resolve => { releaseOldCustomer = () => resolve(ok(customer)); });
  vi.stubGlobal('fetch', vi.fn((path: string) => {
    if (path.startsWith('/api/v1/cases/page?status=open')) return Promise.resolve(ok(page([++openReads === 1 ? oldCase : newCase])));
    if (path.startsWith('/api/v1/cases/page?')) return Promise.resolve(ok(page([], 0)));
    if (path === '/api/v1/catalog') return Promise.resolve(ok([product]));
    if (path === '/api/v1/customers/jordan') return ++customerReads === 1 ? oldCustomer : Promise.resolve(ok(customer));
    if (path.startsWith('/api/v1/playbooks/page')) return Promise.resolve(ok(page([])));
    if (path.endsWith('/summary')) return Promise.resolve(ok({ id: path.split('/').at(-2), customerId: customer.id, state: 'needs_human', task: 'Fulfill' }));
    if (path.includes('/events/page?')) return Promise.resolve(ok(page([])));
    return Promise.reject(new Error('Unexpected request ' + path));
  }));
  await act(async () => { root.render(createElement(Operator)); await new Promise(resolve => setTimeout(resolve, 10)); });
  await act(async () => { window.dispatchEvent(new Event('ambassadors:workflow-updated')); await new Promise(resolve => setTimeout(resolve, 10)); releaseOldCustomer(); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(container.querySelector('.case-detail')?.textContent).toContain(newCase.summary);
  expect(container.querySelector('.case-detail')?.textContent).not.toContain(oldCase.summary);
});

it('refreshes an off-page deep link instead of resurrecting its old case state', async () => {
  let resolved = false;
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path.startsWith('/api/v1/cases/page?id=')) return ok(page([{ ...target, state: resolved ? 'resolved' : 'pending' }]));
    if (path.startsWith('/api/v1/cases/page?')) return ok(page([], 21, 'later'));
    if (path === '/api/v1/catalog') return ok([product]);
    if (path === '/api/v1/customers/jordan') return ok(customer);
    if (path.startsWith('/api/v1/playbooks/page')) return ok(page([]));
    if (path.endsWith('/summary')) return ok({ id: target.runId, customerId: customer.id, state: resolved ? 'completed' : 'needs_human', task: 'Fulfill' });
    if (path.includes('/events/page?')) return ok(page([]));
    return new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Fixture approval is unavailable.' } }), { status: 503 });
  }));
  await act(async () => root.render(createElement(Operator)));
  expect(container.querySelector('.case-detail')?.textContent).not.toContain('Fulfillment completed.');
  resolved = true;
  await act(async () => window.dispatchEvent(new Event('ambassadors:workflow-updated')));
  expect(container.querySelector('.case-detail')?.textContent).toContain('Fulfillment completed.');
});
