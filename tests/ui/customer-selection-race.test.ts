// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import { DemoSessionProvider, useDemoSession } from '../../src/components/DemoSessionProvider';
import type { Customer } from '../../src/contracts';

const maya: Customer = { id: 'maya', name: 'Maya Chen', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true, segment: 'loyal' };
const alex: Customer = { ...maya, id: 'alex', name: 'Alex Rivera' };
const target: Customer = { ...maya, id: 'linked-customer', name: 'Delayed linked customer' };
const firstPage = Array.from({ length: 20 }, (_, index) => ({ ...maya, id: 'customer-' + String(index).padStart(4, '0'), name: 'Customer ' + String(index).padStart(4, '0') }));
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
function SelectionProbe() {
  const { selectedCustomerId, customers, error, selectCustomer, selectWorkspaceRole } = useDemoSession();
  const [linkedResult, setLinkedResult] = useState('pending');
  return createElement('div', null,
    createElement('output', { 'data-testid': 'selected' }, selectedCustomerId),
    createElement('output', { 'data-testid': 'customers' }, customers.map((customer) => customer.id).join(',')),
    createElement('output', { 'data-testid': 'linked-result' }, linkedResult),
    createElement('output', { 'data-testid': 'error' }, error ?? ''),
    createElement('button', { onClick: () => { void selectCustomer('linked-customer').then((result) => setLinkedResult(String(result))); } }, 'Open linked customer'),
    createElement('button', { onClick: () => { void selectCustomer('alex'); } }, 'Choose Alex'),
    createElement('button', { onClick: () => { void selectWorkspaceRole('manager'); } }, 'Switch manager'));
}
let root: Root;
let container: HTMLDivElement;
function output(name: string) { return container.querySelector(`[data-testid="${name}"]`)!.textContent; }
async function click(label: string) { await act(async () => Array.from(container.querySelectorAll('button')).find((button) => button.textContent === label)!.click()); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each(['success', 'failure'] as const)('keeps the later manual customer selection after an earlier delayed lookup %s', async (outcome) => {
  let finishLookup: (value: Response) => void = () => {};
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => {
    if (path === '/api/v1/demo/session') return ok({ actorId: 'operator_demo', role: 'operator', expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(), simulated: true });
    if (path.startsWith('/api/v1/customers/page?')) return ok({ items: firstPage, total: 10000, nextCursor: 'next-customer-page', limit: 20 });
    if (path === '/api/v1/customers/maya') return ok(maya);
    if (path === '/api/v1/customers/alex') return ok(alex);
    if (path === '/api/v1/customers/linked-customer') return new Promise<Response>((resolve) => { finishLookup = resolve; });
    throw new Error('Unexpected request ' + path);
  }));
  await act(async () => root.render(createElement(DemoSessionProvider, null, createElement(SelectionProbe))));
  expect(output('customers')).toContain('maya'); expect(output('customers')!.split(',')).toHaveLength(21); await click('Open linked customer'); await click('Choose Alex');
  expect(output('selected')).toBe('alex'); expect(localStorage.getItem('ambassadors.selectedCustomer')).toBe('alex');
  await act(async () => finishLookup(outcome === 'success' ? ok(target) : new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'The old linked customer is unavailable.' } }), { status: 404, headers: { 'Content-Type': 'application/json' } })));
  expect(output('selected')).toBe('alex'); expect(output('customers')!.split(',')).toHaveLength(21); expect(output('customers')).not.toContain('linked-customer'); expect(output('linked-result')).toBe('false'); expect(output('error')).toBe(''); expect(localStorage.getItem('ambassadors.selectedCustomer')).toBe('alex');
});

it('ignores a late first-page response after the local role changes', async () => {
  let finishOldPage: (value: Response) => void = () => {};
  let pageReads = 0;
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string, input?: RequestInit) => {
    if (path === '/api/v1/demo/session') {
      const persona = JSON.parse(String(input?.body)).persona;
      return ok({ actorId: persona, role: persona === 'manager_demo' ? 'manager' : 'operator', expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(), simulated: true });
    }
    if (path.startsWith('/api/v1/customers/page?')) {
      if (++pageReads === 1) return new Promise<Response>(resolve => { finishOldPage = resolve; });
      return ok({ items: [alex], total: 1, nextCursor: null, limit: 20 });
    }
    if (path === '/api/v1/customers/maya') return ok(maya);
    throw new Error('Unexpected request ' + path);
  }));
  await act(async () => root.render(createElement(DemoSessionProvider, null, createElement(SelectionProbe))));
  await click('Switch manager');
  await act(async () => finishOldPage(ok({ items: firstPage, total: 10000, nextCursor: 'late', limit: 20 })));
  expect(pageReads).toBeGreaterThanOrEqual(2); expect(output('customers')).not.toContain('customer-0000'); expect(output('customers')).toContain('alex');
});

it('does not let deferred preferred-profile hydration overwrite a later selection', async () => {
  let finishMaya: (value: Response) => void = () => {};
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => {
    if (path === '/api/v1/demo/session') return ok({ actorId: 'operator_demo', role: 'operator', expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(), simulated: true });
    if (path.startsWith('/api/v1/customers/page?')) return ok({ items: firstPage, total: 10000, nextCursor: 'next-customer-page', limit: 20 });
    if (path === '/api/v1/customers/maya') return new Promise<Response>(resolve => { finishMaya = resolve; });
    if (path === '/api/v1/customers/alex') return ok(alex);
    throw new Error('Unexpected request ' + path);
  }));
  await act(async () => root.render(createElement(DemoSessionProvider, null, createElement(SelectionProbe))));
  await click('Choose Alex');
  expect(output('selected')).toBe('alex');
  await act(async () => finishMaya(ok(maya)));
  expect(output('selected')).toBe('alex'); expect(output('customers')).toContain('alex'); expect(output('customers')).not.toContain('maya'); expect(output('customers')!.split(',').length).toBeLessThanOrEqual(21);
});
