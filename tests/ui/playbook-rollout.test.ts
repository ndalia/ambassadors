// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Playbook } from '../../src/contracts';
import type { PlaybookRollbackTargetsPage, PlaybookVersionDetail } from '../../src/contracts/playbook-rollout';
import { PlaybookRolloutDetail } from '../../src/components/PlaybookRolloutDetail';

const api = vi.hoisted(() => ({
  getPlaybookVersionPage: vi.fn(),
  getPlaybookRollbackTargetsPage: vi.fn(),
  applyPlaybookRollout: vi.fn(),
  getBrowserSessionRevision: vi.fn(() => 0),
  createIdempotencyKey: vi.fn((prefix: string) => prefix + '-fixed'),
  notifyWorkflowChanged: vi.fn(),
  errorMessage: vi.fn((error: Error) => error.message),
}));

const session = vi.hoisted(() => ({
  authMode: 'local-demo' as 'local-demo' | 'supabase',
  hostedSession: undefined as { actorId: string; role: 'operator' | 'manager'; expiresAt: string } | undefined,
  persona: 'manager_demo' as string | null,
  workspaceRole: 'manager' as 'operator' | 'manager',
  busy: false,
  restoring: false,
}));

vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/lib/api-client', () => ({
  getBrowserSessionRevision: api.getBrowserSessionRevision,
  createIdempotencyKey: api.createIdempotencyKey,
  notifyWorkflowChanged: api.notifyWorkflowChanged,
  errorMessage: api.errorMessage,
  isStaffPersona: (value: string | null) => value === 'operator_demo' || value === 'manager_demo',
}));
vi.mock('../../src/lib/client/playbook-rollout', () => ({
  getPlaybookVersionPage: api.getPlaybookVersionPage,
  getPlaybookRollbackTargetsPage: api.getPlaybookRollbackTargetsPage,
  applyPlaybookRollout: api.applyPlaybookRollout,
  PLAYBOOK_ROLLOUT_PAGE_SIZE: 20,
}));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));

const stamp = '2026-11-04T12:00:00.000Z';
const playbook: Playbook = {
  id: 'playbook-2', code: 'FULFILLMENT_RETRY', status: 'approved', description: 'Retry the recorded store transfer within policy.',
  constraints: { maxOrderValueCents: 2800, storeStockGte: 2, customerConsentRequired: true }, approvedBy: 'manager_demo', sourceCaseId: 'case-1', enabled: false,
};
const evaluation = {
  id: 'evaluation-2', policyDigest: 'sha256:current', vectorSet: 'store-transfer-v1' as const, status: 'passed' as const,
  vectors: ['tenant', 'consent', 'price', 'budget', 'quantity', 'stock'].map(name => ({ name, expectedAllowed: true, actualAllowed: true, passed: true })), evaluatedBy: 'manager_demo', createdAt: stamp,
};
const stagedRollout = { id: 'rollout-2', playbookId: playbook.id, playbookRevision: 2, version: 4, state: 'staged' as const, evaluationId: evaluation.id, policyDigest: evaluation.policyDigest, updatedAt: stamp, updatedBy: 'manager_demo' };
const activeRollout = { ...stagedRollout, state: 'active' as const };
const auditItem = { id: 'audit-1', action: 'stage' as const, actorId: 'manager_demo', rolloutVersion: 4, fromState: null, toState: 'staged' as const, targetPlaybookId: null, createdAt: stamp };
const rollbackTarget = { playbookId: 'playbook-1', revision: 1, rolloutVersion: 3, policyDigest: 'sha256:previous' };

function detail(overrides: Partial<PlaybookVersionDetail> = {}): PlaybookVersionDetail {
  return {
    asOf: stamp, playbook, revision: 2, policyDigest: evaluation.policyDigest, evaluation, rollout: stagedRollout, activeVersion: null,
    audit: { items: [auditItem], total: 3, nextCursor: 'audit-next', limit: 20 }, ...overrides,
  };
}
function targets(overrides: Partial<PlaybookRollbackTargetsPage> = {}): PlaybookRollbackTargetsPage {
  return { asOf: stamp, playbookId: playbook.id, targets: { items: [rollbackTarget], total: 1, nextCursor: null, limit: 20 }, ...overrides };
}
function result<T>(data: T) { return { data, dataMode: 'live_demo' as const }; }

let root: Root;
let container: HTMLDivElement;

async function settle() { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); }
function button(label: string): HTMLButtonElement {
  const item = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes(label));
  if (!item) throw new Error('Missing button ' + label + '\n' + container.textContent);
  return item;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  session.authMode = 'local-demo'; session.hostedSession = undefined; session.persona = 'manager_demo'; session.workspaceRole = 'manager'; session.busy = false; session.restoring = false;
  api.getBrowserSessionRevision.mockReturnValue(0); api.createIdempotencyKey.mockImplementation((prefix: string) => prefix + '-fixed');
  api.getPlaybookVersionPage.mockReset().mockResolvedValue(result(detail()));
  api.getPlaybookRollbackTargetsPage.mockReset().mockResolvedValue(result(targets()));
  api.applyPlaybookRollout.mockReset().mockResolvedValue(result({ id: 'receipt-activate', playbookId: playbook.id, action: 'activate' as const, rollout: activeRollout, activeVersion: { playbookId: playbook.id, revision: 2, rolloutId: stagedRollout.id }, createdAt: stamp }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});

afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('renders persisted evaluation, rollout, exact audit and server-listed target data, then sends explicit activation input', async () => {
  await act(async () => root.render(createElement(PlaybookRolloutDetail, { playbookId: playbook.id }))); await settle();
  expect(container.textContent).toContain('Six-vector transfer check');
  expect(container.textContent).toContain('Revision 2'); expect(container.textContent).toContain('Policy digestsha256:current');
  expect(container.textContent).toContain('Showing 1 of 3 transitions'); expect(container.textContent).toContain('Revision 1 · rollout version 3');
  const activate = button('Activate rollout'); expect(activate.disabled).toBe(true);
  const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]'); expect(checkbox).not.toBeNull();
  await act(async () => checkbox!.click()); expect(button('Activate rollout').disabled).toBe(false);
  await act(async () => button('Activate rollout').click()); await settle();
  expect(api.applyPlaybookRollout).toHaveBeenCalledWith(playbook.id, expect.objectContaining({ action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 4, policyDigest: 'sha256:current', idempotencyKey: 'playbook-rollout-activate-fixed' }), expect.any(AbortSignal));
  expect(container.textContent).toContain('activate receipt recorded');
  expect(api.notifyWorkflowChanged).toHaveBeenCalled();
});

it('keeps operators read-only and does not expose an action button', async () => {
  session.persona = 'operator_demo'; session.workspaceRole = 'operator';
  await act(async () => root.render(createElement(PlaybookRolloutDetail, { playbookId: playbook.id }))); await settle();
  expect(container.textContent).toContain('Operator access is read-only');
  expect(container.textContent).not.toContain('Activate rollout'); expect(api.applyPlaybookRollout).not.toHaveBeenCalled();
});

it('requires a listed older target and sends its digest for rollback', async () => {
  api.getPlaybookVersionPage.mockResolvedValue(result(detail({ rollout: activeRollout, activeVersion: { playbookId: playbook.id, revision: 2, rolloutId: activeRollout.id } })));
  api.applyPlaybookRollout.mockResolvedValue(result({ id: 'receipt-rollback', playbookId: playbook.id, action: 'rollback' as const, rollout: { ...activeRollout, state: 'rolled_back' as const }, activeVersion: rollbackTarget && { playbookId: rollbackTarget.playbookId, revision: rollbackTarget.revision, rolloutId: 'rollout-1' }, createdAt: stamp }));
  await act(async () => root.render(createElement(PlaybookRolloutDetail, { playbookId: playbook.id }))); await settle();
  const radio = container.querySelector<HTMLInputElement>('input[type="radio"]'); expect(radio).not.toBeNull();
  await act(async () => radio!.click());
  const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]'); expect(checkbox).not.toBeNull();
  await act(async () => checkbox!.click()); await act(async () => button('Rollback rollout').click()); await settle();
  expect(api.applyPlaybookRollout).toHaveBeenCalledWith(playbook.id, expect.objectContaining({ action: 'rollback', expectedVersion: 4, policyDigest: 'sha256:current', targetPlaybookId: 'playbook-1' }), expect.any(AbortSignal));
});

it('blocks activation while a different revision is active and keeps rollback target evidence readable', async () => {
  api.getPlaybookVersionPage.mockResolvedValue(result(detail({ activeVersion: { playbookId: 'playbook-1', revision: 1, rolloutId: 'rollout-1' } })));
  await act(async () => root.render(createElement(PlaybookRolloutDetail, { playbookId: playbook.id }))); await settle();
  expect(container.textContent).toContain('Activation is unavailable while another revision is active');
  expect(button('Activate rollout').disabled).toBe(true);
  expect(container.textContent).toContain('Playbook playbook-1');
  expect(container.querySelector<HTMLAnchorElement>('a[href="/workflows/playbooks/playbook-1"]')?.textContent).toBe('Inspect active revision');
});

it('labels persisted store-transfer vectors without hiding unknown evidence names', async () => {
  const vectorNames = [
    'northline/SF-STORE/10000/stock=1/consent=true', 'amount=10001', 'store-stock=0',
    'customer-consent=false', 'store=OTHER-STORE', 'unexpected_vector_name',
  ];
  api.getPlaybookVersionPage.mockResolvedValue(result(detail({ evaluation: { ...evaluation, vectors: vectorNames.map(name => ({ name, expectedAllowed: true, actualAllowed: true, passed: true })) } })));
  await act(async () => root.render(createElement(PlaybookRolloutDetail, { playbookId: playbook.id }))); await settle();
  expect(container.textContent).toContain('Within $100 limit');
  expect(container.textContent).toContain('Over $100 limit');
  expect(container.textContent).toContain('No stock');
  expect(container.textContent).toContain('Missing consent');
  expect(container.textContent).toContain('Other store');
  expect(container.textContent).toContain('unexpected vector name');
});

it('resets audit and target cursors and ignores a late response after role scope changes', async () => {
  let resolveOld!: (value: ReturnType<typeof result<PlaybookVersionDetail>>) => void;
  api.getPlaybookVersionPage.mockReset().mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; })).mockResolvedValue(result(detail({ playbook: { ...playbook, description: 'Current manager snapshot' } })));
  await act(async () => root.render(createElement(PlaybookRolloutDetail, { playbookId: playbook.id }))); await settle();
  session.persona = 'operator_demo'; session.workspaceRole = 'operator';
  await act(async () => root.render(createElement(PlaybookRolloutDetail, { playbookId: playbook.id })));
  await settle();
  await act(async () => resolveOld(result(detail({ playbook: { ...playbook, description: 'Late manager snapshot' } }))));
  expect(container.textContent).not.toContain('Late manager snapshot');
  expect(container.textContent).toContain('Operator access is read-only');
});

it('uses bounded older and newer audit pages with exact totals', async () => {
  api.getPlaybookVersionPage.mockReset().mockImplementation((_id: string, input: { cursor?: string }) => Promise.resolve(result(input.cursor ? detail({ audit: { items: [], total: 3, nextCursor: null, limit: 20 } }) : detail())));
  await act(async () => root.render(createElement(PlaybookRolloutDetail, { playbookId: playbook.id }))); await settle();
  const audit = container.querySelector('[aria-label="Rollout audit pages"]')!;
  await act(async () => (audit.querySelector('button:last-of-type') as HTMLButtonElement).click()); await settle();
  expect(api.getPlaybookVersionPage).toHaveBeenLastCalledWith(playbook.id, { cursor: 'audit-next', limit: 20 }, expect.any(AbortSignal));
  expect(container.textContent).toContain('3 total');
  await act(async () => (audit.querySelector('button:first-of-type') as HTMLButtonElement).click()); await settle();
  expect(api.getPlaybookVersionPage).toHaveBeenLastCalledWith(playbook.id, { limit: 20 }, expect.any(AbortSignal));
});
