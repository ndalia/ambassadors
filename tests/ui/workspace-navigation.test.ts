// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
const session = vi.hoisted(() => ({ role: 'operator', pathname: '/intelligence' }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
vi.mock('next/navigation', () => ({ usePathname: () => session.pathname }));
vi.mock('@/components/DemoSessionProvider', () => ({ useDemoSession: () => ({ workspaceRole: session.role, selectedCustomerId: 'maya', customers: [{ id: 'maya', name: 'Maya Chen' }] }) }));
import { WorkspaceNav } from '../../src/components/WorkspaceNav';
it('makes reviewed knowledge reachable for Operators while preserving Manager-only navigation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    session.role = 'operator'; await act(async () => root.render(createElement(WorkspaceNav)));
    const link = host.querySelector<HTMLAnchorElement>('a[href="/intelligence"]'); expect(link?.textContent).toBe('Intelligence & playbooks'); expect(link?.getAttribute('aria-current')).toBe('page'); expect(host.querySelector('a[href="/operator"]')).not.toBeNull(); expect(host.querySelector('a[href="/approvals"]')).toBeNull();
    session.role = 'manager'; await act(async () => root.render(createElement(WorkspaceNav)));
    expect(host.querySelectorAll('a[href="/intelligence"]')).toHaveLength(1); expect(host.querySelector('a[href="/approvals"]')).not.toBeNull(); expect(host.querySelector('a[href="/operator"]')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
