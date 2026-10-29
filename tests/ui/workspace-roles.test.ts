import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ role: 'operator', push: vi.fn(), selectWorkspaceRole: vi.fn(), selectCustomer: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => '/customers', useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/components/DemoSessionProvider', () => ({ useDemoSession: () => ({
  persona: mocks.role === 'manager' ? 'manager_demo' : 'operator_demo', workspaceRole: mocks.role, selectedCustomerId: 'priya', customers: [{ id: 'priya', name: 'Priya Shah' }], busy: false, restoring: false, error: null,
  selectWorkspaceRole: mocks.selectWorkspaceRole, selectCustomer: mocks.selectCustomer,
}) }));
import { DemoPersonaPicker } from '../../src/components/DemoPersonaPicker';
import { WorkspaceNav } from '../../src/components/WorkspaceNav';

beforeEach(() => { vi.clearAllMocks(); mocks.role = 'operator'; mocks.selectWorkspaceRole.mockResolvedValue(true); });

it('offers staff roles only and gives each role a concrete purpose', () => {
  const operator = renderToStaticMarkup(createElement(DemoPersonaPicker));
  expect(operator).toContain('value="operator"');
  expect(operator).toContain('value="manager"');
  expect(operator).not.toContain('value="customer"');
  expect(operator).toContain('resolve exceptions');
  mocks.role = 'manager';
  expect(renderToStaticMarkup(createElement(DemoPersonaPicker))).toContain('Review approvals');
});

it('switches role to its working destination without changing the selected customer', async () => {
  const picker = DemoPersonaPicker();
  const roleSelect = picker.props.children[0].props.children[1];
  roleSelect.props.onChange({ target: { value: 'manager' } });
  await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/approvals'));
  expect(mocks.selectWorkspaceRole).toHaveBeenCalledWith('manager');
  expect(mocks.selectCustomer).not.toHaveBeenCalled();
});

it('separates customer storefront from staff navigation and prioritizes role-specific work', () => {
  const operator = renderToStaticMarkup(createElement(WorkspaceNav));
  expect(operator).toContain('Exception inbox');
  expect(operator).not.toContain('Customer experience');
  expect(operator).toContain('href="/shop/priya"');
  expect(operator).toContain('target="_blank"');
  mocks.role = 'manager';
  const manager = renderToStaticMarkup(createElement(WorkspaceNav));
  expect(manager).toContain('Approvals');
  expect(manager).toContain('Intelligence &amp; playbooks');
  expect(manager).not.toContain('Exception inbox');
});
