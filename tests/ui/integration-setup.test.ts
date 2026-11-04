// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IntegrationSetupPanel } from '../../src/components/IntegrationSetupPanel';
import type { IntegrationSetup } from '../../src/contracts/integration-setup';

const session = vi.hoisted(() => ({
  authMode: 'local-demo' as 'local-demo' | 'supabase',
  hostedSession: undefined as { actorId: string; expiresAt: string } | undefined,
  persona: 'operator_demo' as 'operator_demo' | 'manager_demo' | null,
  workspaceRole: 'operator' as 'operator' | 'manager',
}));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));

const capabilities: IntegrationSetup['zapier']['capabilities'] = [
  { id: 'customer_updates', state: 'server_configured', endpointTemplate: '/api/integrations/zapier/customer-updates' },
  { id: 'order_events', state: 'disabled', endpointTemplate: '/api/integrations/zapier/order-events' },
  { id: 'shipment_delays', state: 'local_constraints_incomplete', endpointTemplate: '/api/integrations/zapier/shipment-delay-events' },
  { id: 'catalog_updates', state: 'server_configured', endpointTemplate: '/api/integrations/zapier/catalog-updates' },
  { id: 'stock_adjustments', state: 'hosted_unavailable', endpointTemplate: '/api/integrations/zapier/stock-adjustments' },
];
const data: IntegrationSetup = {
  asOf: '2026-11-04T20:00:00Z',
  workspaceMode: 'local_demo',
  zapier: { transport: 'local_only', providerConnection: 'not_checked', capabilities },
  sms: { state: 'disabled', purpose: 'demo_notification', providerCapability: 'not_checked', senderRegistration: 'not_checked', deliveryEvidence: 'not_checked' },
};
const ok = (value: unknown) => new Response(JSON.stringify({ ok: true, data: value }), { status: 200, headers: { 'content-type': 'application/json' } });
let root: Root;
let container: HTMLDivElement;
const render = () => act(async () => root.render(createElement(IntegrationSetupPanel)));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  session.authMode = 'local-demo'; session.hostedSession = undefined; session.persona = 'operator_demo'; session.workspaceRole = 'operator';
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

it('reads configuration for both staff roles and only exposes manager endpoint templates', async () => {
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => ok(data));
  vi.stubGlobal('fetch', fetchMock);
  await render();
  expect(container.textContent).toContain('Local demo workspace');
  expect(container.textContent).toContain('Server configured');
  expect(container.textContent).not.toContain('/api/integrations/zapier/customer-updates');
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/integrations/setup', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }));

  session.persona = 'manager_demo'; session.workspaceRole = 'manager';
  await render();
  expect(container.textContent).toContain('/api/integrations/zapier/customer-updates');
  expect(container.textContent).toContain('Credentials are never shown');
  expect((fetchMock.mock.calls as unknown as Array<[string, RequestInit | undefined]>).every((call) => call[0] === '/api/v1/integrations/setup' && call[1]?.method === 'GET')).toBe(true);
});

it('refreshes with GET only and states that provider and delivery checks are not performed', async () => {
  const fetchMock = vi.fn(async () => ok(data));
  vi.stubGlobal('fetch', fetchMock);
  await render();
  expect(container.textContent).toContain('Provider connection');
  expect(container.textContent).toContain('Not checked');
  const button = container.querySelector('button[aria-label="Refresh integration configuration"]') as HTMLButtonElement;
  await act(async () => { button.click(); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect((fetchMock.mock.calls as unknown as Array<[string, RequestInit | undefined]>).every((call) => call[1]?.method === 'GET')).toBe(true);
});

it('does not apply a response from a previous role/session scope', async () => {
  const pending: Array<(response: Response) => void> = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))));
  await render();
  expect(container.textContent).toContain('Loading configuration status');
  session.persona = 'manager_demo'; session.workspaceRole = 'manager';
  await render();
  await act(async () => { pending[0](ok(data)); });
  expect(container.textContent).not.toContain('Local demo workspace');
  await act(async () => { pending[1](ok({ ...data, workspaceMode: 'hosted' })); });
  expect(container.textContent).toContain('Hosted workspace');
});

it('rejects malformed configuration without rendering private or arbitrary fields', async () => {
  const malformed = { ...data, sms: { ...data.sms, state: 'enabled', token: 'PRIVATE TOKEN' }, zapier: { ...data.zapier, capabilities: capabilities.slice(0, 4) } };
  vi.stubGlobal('fetch', vi.fn(async () => ok(malformed)));
  await render();
  expect(container.textContent).toContain('could not be verified');
  expect(container.textContent).not.toContain('PRIVATE TOKEN');
  expect(container.textContent).not.toContain('Local demo workspace');
});

it('clears configuration when the staff session disappears', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ok(data)));
  await render();
  expect(container.textContent).toContain('Local demo workspace');
  session.persona = null;
  await render();
  expect(container.textContent).toContain('Choose Operator or Manager');
  expect(container.textContent).not.toContain('Local demo workspace');
});
