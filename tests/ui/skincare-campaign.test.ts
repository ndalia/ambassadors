// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Campaigns from '../../src/app/(workspace)/campaigns/page';
import { ApiError } from '../../src/lib/api-client';

const api = vi.hoisted(() => ({ getCustomers: vi.fn(), getCatalog: vi.fn(), getCampaignRecommendations: vi.fn(), previewCampaign: vi.fn(), launchCampaign: vi.fn() }));
vi.mock('../../src/lib/api-client', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/api-client')>(), ...api, notifyWorkflowChanged: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => ({ persona: 'operator_demo' }) }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
let root: Root, host: HTMLDivElement;
const stamp = '2026-11-01T19:00:00Z';
function button(label: string) { const result = Array.from(host.querySelectorAll('button')).find(node => node.textContent?.trim() === label); if (!result) throw new Error('Missing ' + label); return result; }
async function render() { await act(async () => root.render(createElement(Campaigns))); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear();
  for (const mock of Object.values(api)) mock.mockReset();
  api.getCustomers.mockResolvedValue({ dataMode: 'live_demo', data: ['maya', 'jordan', 'priya'].map(id => ({ id, name: id, consented: true, segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 8000, beauty: { routineInterests: ['hydration'], productPreferences: ['lightweight'], vipEarlyAccess: id === 'maya', source: 'customer_confirmation', updatedAt: stamp } })) });
  api.getCatalog.mockResolvedValue({ dataMode: 'live_demo', data: [{ id: 'dew-essence', name: 'Daily Dew Essence', priceCents: 3200 }] });
  api.getCampaignRecommendations.mockRejectedValue(new ApiError('NOT_FOUND', 'No saved offers'));
  api.previewCampaign.mockImplementation(async ({ campaignId, customerId }) => ({ dataMode: 'live_demo', data: { campaignId, customerId, generatedAt: stamp, recommendations: [{ productId: 'dew-essence', score: 80, reason: 'Matches saved hydration preferences.' }] } }));
  api.launchCampaign.mockResolvedValue({ dataMode: 'live_demo', data: { campaignId: 'dew-drop', customersTargeted: 3, eventIds: ['event-1'], simulated: true } });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.unstubAllGlobals(); });
it('saves every customer offer through the canonical campaign API before enabling launch', async () => {
  await render(); expect(button('Record launch').disabled).toBe(true);
  await act(async () => button('Preview all customers').click());
  expect(api.previewCampaign.mock.calls.map(([input]) => input)).toEqual(['maya', 'jordan', 'priya'].map(customerId => ({ campaignId: 'dew-drop', customerId })));
  expect(button('Record launch').disabled).toBe(false);
  await act(async () => button('Record launch').click());
  expect(api.launchCampaign).toHaveBeenCalledWith(expect.objectContaining({ campaignId: 'dew-drop', idempotencyKey: expect.any(String) }));
  expect(host.textContent).toContain('Launch recorded.'); expect(host.textContent).toContain('no messages were sent');
});
it('keeps launch blocked after a partial preview failure and preserves successful offers', async () => {
  const original = api.previewCampaign.getMockImplementation()!;
  api.previewCampaign.mockImplementation(input => input.customerId === 'jordan' ? Promise.reject(new Error('Customer context unavailable')) : original(input));
  await render(); await act(async () => button('Preview all customers').click());
  expect(host.textContent).toContain('Customer context unavailable'); expect(host.textContent).toContain('2 of 3 previewed'); expect(button('Record launch').disabled).toBe(true); expect(api.launchCampaign).not.toHaveBeenCalled();
});
