// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ workspaceRole: 'operator', selectedCustomerId: 'maya', selectCustomer: vi.fn(), experience: vi.fn() }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: {children: React.ReactNode}) => createElement('a', props, children) }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => ({ persona: 'operator_demo', authMode: 'supabase', workspaceRole: state.workspaceRole, selectedCustomerId: state.selectedCustomerId, busy: false, customers: [{id:'maya',name:'Maya Chen'}, {id:'jordan',name:'Jordan Lee'}], selectCustomer: state.selectCustomer }) }));
vi.mock('../../src/components/CustomerExperienceControl', () => ({ CustomerExperienceControl: (props: unknown) => { state.experience(props); return createElement('p', null, 'Existing governed experience control'); } }));
import DemoLoop from '../../src/app/(workspace)/demo-loop/page';

it('keeps the journey on existing governed actions and copies an owned storefront link without changing staff identity', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const writeText = vi.fn().mockResolvedValue(undefined); vi.stubGlobal('navigator', { clipboard: { writeText } });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    state.workspaceRole = 'operator'; state.selectedCustomerId = 'maya'; await act(async () => root.render(createElement(DemoLoop)));
    expect(state.experience).toHaveBeenLastCalledWith(expect.objectContaining({customerId:'maya',hosted:true,persona:'operator_demo'}));
    expect(host.textContent).toContain('separate browser profiles'); expect(host.querySelector('a[href="/operator"]')).not.toBeNull();
    expect(host.querySelector('a[href="/analytics?view=recorded"]')).not.toBeNull();
    await act(async () => host.querySelector('button')!.click());
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/\/shop\/maya$/)); expect(host.textContent).toContain('Storefront link copied');
    state.workspaceRole = 'manager'; await act(async () => root.render(createElement(DemoLoop)));
    expect(host.querySelector('a[href="/approvals"]')).not.toBeNull(); expect(host.querySelector('a[href="/operator"]')).toBeNull();
    writeText.mockRejectedValueOnce(new Error('Clipboard denied')); await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Copy unavailable');
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});


it('follows the selected customer across journey navigation without selecting Maya', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const writeText = vi.fn().mockResolvedValue(undefined); vi.stubGlobal('navigator', { clipboard: { writeText } });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  state.selectCustomer.mockClear(); state.experience.mockClear();
  try {
    state.selectedCustomerId = 'jordan'; await act(async () => root.render(createElement(DemoLoop)));
    expect(host.querySelector('h1')?.textContent).toBe('Customer journey');
    expect(host.textContent).toContain('Selected customer: Jordan Lee'); expect(host.textContent).not.toContain('Maya');
    expect(state.experience).toHaveBeenLastCalledWith(expect.objectContaining({ customerId: 'jordan', customerName: 'Jordan Lee' }));
    expect(host.querySelector('a[href="/customers/jordan"]')).not.toBeNull();
    expect(host.querySelector('a[href="/customer-replies"]')).not.toBeNull();
    await act(async () => host.querySelector('button')!.click());
    expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/\/shop\/jordan$/));
    state.selectedCustomerId = 'maya'; await act(async () => root.render(createElement(DemoLoop)));
    expect(host.textContent).not.toContain('Storefront link copied');
    expect(host.querySelector('a[href="/customers/maya"]')).not.toBeNull();
    await act(async () => root.render(null));
    state.selectedCustomerId = 'jordan'; await act(async () => root.render(createElement(DemoLoop)));
    expect(host.textContent).toContain('Selected customer: Jordan Lee'); expect(state.selectCustomer).not.toHaveBeenCalled();
    state.selectedCustomerId = 'missing'; await act(async () => root.render(createElement(DemoLoop)));
    expect(host.querySelector('button')?.disabled).toBe(true); expect(host.querySelector('a[href^="/customers/"]')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
