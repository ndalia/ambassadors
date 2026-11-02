'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useDemoSession, type WorkspaceRole } from '@/components/DemoSessionProvider';

export function DemoPersonaPicker() {
  const { authMode, hostedSession, signOut, persona, workspaceRole, selectedCustomerId, customers, busy, restoring, error, selectWorkspaceRole, selectCustomer } = useDemoSession();
  const pathname = usePathname();
  const router = useRouter();
  async function changeRole(role: WorkspaceRole) {
    if (await selectWorkspaceRole(role)) router.push(role === 'manager' ? '/approvals' : '/agent-lab');
  }
  async function changeCustomer(id: string) {
    if (!await selectCustomer(id)) return;
    if (pathname.startsWith('/customers/')) router.push('/customers/' + encodeURIComponent(id));
  }
  if (authMode === 'supabase') return <div className="workspace-selectors"><div className="persona-control"><label>Signed-in role</label><strong>{hostedSession?.role === 'manager' ? 'Manager' : 'Operator'}</strong><p className="workspace-role-description" role={busy ? 'status' : undefined}>{busy ? 'Checking your session…' : 'Your account’s workspace access is assigned by the team.'}</p><button type="button" className="button button-secondary" disabled={Boolean(!hostedSession)} onClick={() => void signOut?.()}>Sign out</button></div><div className="persona-control"><label htmlFor="selected-customer">Customer view</label><select id="selected-customer" value={selectedCustomerId} disabled={busy || !customers.length} onChange={event => void changeCustomer(event.target.value)}>{!customers.length && <option value="">No customer records</option>}{customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></div>{error && <span className="error-text" role="alert">{error}</span>}</div>;
  return <div className="workspace-selectors">
    <div className="persona-control"><label htmlFor="workspace-role">Role</label><select id="workspace-role" value={persona ? workspaceRole : ''} disabled={busy || restoring} onChange={(event) => void changeRole(event.target.value as WorkspaceRole)}>
      {!persona && <option value="" disabled>Select a role</option>}
      <option value="operator">Operator</option><option value="manager">Manager</option>
    </select><p className="workspace-role-description">{!persona ? 'Select a role to continue.' : workspaceRole === 'manager' ? 'Review approvals, inspect playbooks, and track team outcomes.' : 'Manage customer context, start conversations, and resolve exceptions.'}</p></div>
    <div className="persona-control"><label htmlFor="selected-customer">Customer</label><select id="selected-customer" value={selectedCustomerId} disabled={busy || restoring || !customers.length} onChange={(event) => void changeCustomer(event.target.value)}>
      {!customers.length && <option value={selectedCustomerId}>{persona ? 'Loading customers…' : 'Select a role first'}</option>}{customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
    </select></div>
    {busy && <span className="persona-status" role="status">Updating workspace…</span>}{error && <span className="error-text" role="alert">{error}</span>}
  </div>;
}
