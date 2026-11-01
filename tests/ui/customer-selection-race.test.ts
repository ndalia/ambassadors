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
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
function SelectionProbe() {
  const { selectedCustomerId, customers, error, selectCustomer } = useDemoSession();
  const [linkedResult, setLinkedResult] = useState('pending');
  return createElement('div', null,
    createElement('output', { 'data-testid': 'selected' }, selectedCustomerId),
    createElement('output', { 'data-testid': 'customers' }, customers.map((customer) => customer.id).join(',')),
    createElement('output', { 'data-testid': 'linked-result' }, linkedResult),
    createElement('output', { 'data-testid': 'error' }, error ?? ''),
    createElement('button', { onClick: () => { void selectCustomer('linked-customer').then((result) => setLinkedResult(String(result))); } }, 'Open linked customer'),
    createElement('button', { onClick: () => { void selectCustomer('alex'); } }, 'Choose Alex'));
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
    if (path === '/api/v1/customers') return ok([maya, alex]);
    if (path === '/api/v1/customers/linked-customer') return new Promise<Response>((resolve) => { finishLookup = resolve; });
    throw new Error('Unexpected request ' + path);
  }));
  await act(async () => root.render(createElement(DemoSessionProvider, null, createElement(SelectionProbe))));
  expect(output('customers')).toBe('maya,alex'); await click('Open linked customer'); await click('Choose Alex');
  expect(output('selected')).toBe('alex'); expect(localStorage.getItem('ambassadors.selectedCustomer')).toBe('alex');
  await act(async () => finishLookup(outcome === 'success' ? ok(target) : new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'The old linked customer is unavailable.' } }), { status: 404, headers: { 'Content-Type': 'application/json' } })));
  expect(output('selected')).toBe('alex'); expect(output('customers')).toBe('maya,alex'); expect(output('linked-result')).toBe('false'); expect(output('error')).toBe(''); expect(localStorage.getItem('ambassadors.selectedCustomer')).toBe('alex');
});
