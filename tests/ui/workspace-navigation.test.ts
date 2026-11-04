// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
const session = vi.hoisted(() => ({ authMode: 'local-demo', role: 'operator', pathname: '/intelligence' }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
vi.mock('next/navigation', () => ({ usePathname: () => session.pathname }));
vi.mock('@/components/DemoSessionProvider', () => ({ useDemoSession: () => ({ authMode: session.authMode, workspaceRole: session.role, selectedCustomerId: 'maya', customers: [{ id: 'maya', name: 'Maya Chen' }] }) }));
import { WorkspaceNav } from '../../src/components/WorkspaceNav';
it('makes reviewed knowledge reachable for Operators while preserving Manager-only navigation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    session.authMode = 'local-demo'; session.role = 'operator'; await act(async () => root.render(createElement(WorkspaceNav)));
    expect(host.querySelector('nav a')?.getAttribute('href')).toBe('/workflows');
    const link = host.querySelector<HTMLAnchorElement>('a[href="/intelligence"]'); expect(link?.textContent).toBe('Intelligence & playbooks'); expect(link?.getAttribute('aria-current')).toBe('page'); expect(host.querySelector('a[href="/operator"]')).not.toBeNull(); expect(host.querySelector('a[href="/approvals"]')).toBeNull();
    session.role = 'manager'; await act(async () => root.render(createElement(WorkspaceNav)));
    expect(host.querySelector('nav a')?.getAttribute('href')).toBe('/workflows');
    expect(host.querySelectorAll('a[href="/intelligence"]')).toHaveLength(1); expect(host.querySelector('a[href="/approvals"]')).not.toBeNull(); expect(host.querySelector('a[href="/operator"]')?.textContent).toBe('Exception inbox');
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it('makes hosted recovery reachable for Operators and keeps Manager review in Approvals', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    session.authMode = 'supabase'; session.role = 'operator'; session.pathname = '/workflows';
    await act(async () => root.render(createElement(WorkspaceNav)));
    expect(host.querySelector('nav a')?.getAttribute('href')).toBe('/workflows');
    const recovery = host.querySelector<HTMLAnchorElement>('a[href="/workflows"]');
    expect(recovery?.textContent).toBe('Workflows'); expect(recovery?.getAttribute('aria-current')).toBe('page');
    expect(host.querySelector('a[href="/agent-lab"]')).toBeNull(); expect(host.querySelector('a[href="/customer-replies"]')).not.toBeNull();
    session.role = 'manager'; await act(async () => root.render(createElement(WorkspaceNav)));
    expect(host.querySelector('nav a')?.getAttribute('href')).toBe('/workflows');
    expect(host.querySelector('a[href="/workflows"]')).not.toBeNull(); expect(host.querySelector('a[href="/approvals"]')).not.toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); session.authMode = 'local-demo'; session.pathname = '/intelligence'; vi.unstubAllGlobals(); }
});
