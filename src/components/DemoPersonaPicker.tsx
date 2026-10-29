'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useDemoSession, type WorkspaceRole } from '@/components/DemoSessionProvider';

export function DemoPersonaPicker() {
  const { workspaceRole, selectedCustomerId, customers, busy, restoring, error, selectWorkspaceRole, selectCustomer } = useDemoSession();
  const pathname = usePathname();
  const router = useRouter();
  async function changeRole(role: WorkspaceRole) {
    if (await selectWorkspaceRole(role)) router.push(role === 'manager' ? '/approvals' : '/agent-lab');
  }
  async function changeCustomer(id: string) {
    if (!await selectCustomer(id)) return;
    if (pathname.startsWith('/customers/')) router.push('/customers/' + encodeURIComponent(id));
  }
  return <div className="workspace-selectors">
    <div className="persona-control"><label htmlFor="workspace-role">Role</label><select id="workspace-role" value={workspaceRole} disabled={busy || restoring} onChange={(event) => void changeRole(event.target.value as WorkspaceRole)}>
      <option value="operator">Operator</option><option value="manager">Manager</option>
    </select><p className="workspace-role-description">{workspaceRole === 'manager' ? 'Review approvals, inspect playbooks, and track team outcomes.' : 'Manage customer context, start conversations, and resolve exceptions.'}</p></div>
    <div className="persona-control"><label htmlFor="selected-customer">Customer</label><select id="selected-customer" value={selectedCustomerId} disabled={busy || restoring || !customers.length} onChange={(event) => void changeCustomer(event.target.value)}>
      {!customers.length && <option value={selectedCustomerId}>Loading customers…</option>}{customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
    </select></div>
    {busy && <span className="persona-status" role="status">Updating workspace…</span>}{error && <span className="error-text" role="alert">{error}</span>}
  </div>;
}
