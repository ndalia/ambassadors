// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
const controls = vi.hoisted(() => ({ recovery: vi.fn(), queued: vi.fn(), replies: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => ({ authMode: 'supabase', persona: 'manager_demo', workspaceRole: 'manager', selectedCustomerId: 'maya', customers: [], busy: false }) }));
vi.mock('../../src/components/RecoveryCasePanel', () => ({ RecoveryCasePanel: () => { controls.recovery(); return createElement('p', null, 'CANONICAL RECOVERY WORKSPACE'); } }));
vi.mock('../../src/components/QueuedCampaignsWorkspace', () => ({ QueuedCampaignsWorkspace: () => { controls.queued(); return null; } }));
vi.mock('../../src/components/CustomerReplyQueue', () => ({ CustomerReplyQueue: () => { controls.replies(); return null; } }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/agent-lab', useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
import AgentLab from '../../src/app/(workspace)/agent-lab/page';
import Workflows from '../../src/app/(workspace)/workflows/page';
import CampaignQueue from '../../src/app/(workspace)/campaigns/queued/page';
import ReplyQueue from '../../src/app/(workspace)/customer-replies/queue/page';
import { WorkspaceNav } from '../../src/components/WorkspaceNav';
it('does not mount excluded messaging or agent adapters from hosted deep links and keeps recovery accessible', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock); const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    for (const Page of [AgentLab, CampaignQueue, ReplyQueue]) { await act(async () => root.render(createElement(Page))); expect(host.textContent).toContain('unavailable'); }
    expect(controls.queued).not.toHaveBeenCalled(); expect(controls.replies).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => root.render(createElement(Workflows))); expect(host.textContent).toContain('Workflow directory'); await act(async () => Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Delayed shipments')!.click()); expect(host.textContent).toContain('CANONICAL RECOVERY WORKSPACE');
    await act(async () => root.render(createElement(WorkspaceNav))); expect(host.querySelector('a[href="/agent-lab"]')).toBeNull(); expect(host.querySelector('a[href="/customer-replies"]')).not.toBeNull(); expect(host.querySelector('a[href="/campaigns/queued"]')).toBeNull(); expect(host.querySelector('a[href="/workflows"]')).not.toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
