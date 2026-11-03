// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ workspaceRole: 'operator', experience: vi.fn() }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: {children: React.ReactNode}) => createElement('a', props, children) }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => ({ persona: 'operator_demo', authMode: 'supabase', workspaceRole: state.workspaceRole, busy: false, customers: [{id:'maya',name:'Maya Chen'}], selectCustomer: vi.fn() }) }));
vi.mock('../../src/components/CustomerExperienceControl', () => ({ CustomerExperienceControl: (props: unknown) => { state.experience(props); return createElement('p', null, 'Existing governed experience control'); } }));
import DemoLoop from '../../src/app/(workspace)/demo-loop/page';

it('keeps the journey on existing governed actions and copies an owned storefront link without changing staff identity', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const writeText = vi.fn().mockResolvedValue(undefined); vi.stubGlobal('navigator', { clipboard: { writeText } });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    state.workspaceRole = 'operator'; await act(async () => root.render(createElement(DemoLoop)));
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
