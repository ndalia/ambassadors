// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WorkflowsPage from '../../src/app/(workspace)/workflows/page';
import type { WorkflowProposalActivation, WorkflowProposalActivationCommand, WorkflowWorkspace } from '../../src/contracts';
import { WORKFLOW_ACTIVATION_STORAGE_KEY, readWorkflowActivations } from '../../src/lib/client/workflow-proposal-activation-journal';

const session = vi.hoisted(() => ({ persona: 'manager_demo' as string | null, workspaceRole: 'manager', selectedCustomerId: 'maya', customers: [{ id: 'maya', name: 'Maya' }, { id: 'jordan', name: 'Jordan' }] }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/components/RecoveryCasePanel', () => ({ RecoveryCasePanel: () => null }));
vi.mock('../../src/components/AutomationInvestigations', () => ({ AutomationInvestigations: () => null }));
vi.mock('../../src/components/WorkflowRunInspector', () => ({ WorkflowRunInspector: () => null }));
vi.mock('../../src/components/CustomerExperienceControl', () => ({ CustomerExperienceControl: () => null }));
vi.mock('../../src/components/WorkerHealthPanel', () => ({ WorkerHealthPanel: () => null }));
const asOf = '2026-10-29T20:00:00Z';
const activation: WorkflowProposalActivation = { id: 'activation-1', proposalId: 'purchase_confirmation-enable-r1', workflowId: 'purchase_confirmation', expectedRevision: 1, action: 'activated', actorId: 'manager_demo', scope: 'organization', createdAt: asOf, before: { enabled: false, revision: 1 }, after: { enabled: true, revision: 2 }, evidence: { asOf, periodHours: 24, completedPurchases: 6, permittingCustomers: 3 } };
const activated = (key: string): WorkflowProposalActivationCommand => ({ id: 'command-1', proposalId: activation.proposalId, workflowId: activation.workflowId, expectedRevision: 1, idempotencyKey: key, actorId: 'manager_demo', scope: 'organization', createdAt: asOf, status: 'activated', reasonCode: null, activation });
const notApplied = (key: string): WorkflowProposalActivationCommand => ({ ...activated(key), status: 'not_applied', reasonCode: 'RULE_CHANGED', activation: null });
const workspace: WorkflowWorkspace = { workflows: [{ id: 'purchase_confirmation', name: 'Order confirmation', description: 'Confirmation rule.', trigger: 'purchase_completed', enabled: false, revision: 1, contactPolicy: 'transactional_or_proactive', updatedAt: asOf }], signals: { periodHours: 24, completedPurchases: 6, proactiveCustomers: 2, transactionalCustomers: 1, optedOutCustomers: 1, confirmationsAccepted: 0, followupsAccepted: 0, failedDeliveries: 0 }, proposals: [{ id: 'purchase_confirmation-enable-r1', workflowId: 'purchase_confirmation', expectedRevision: 1, title: 'Enable order confirmation', rationale: 'Review confirmation.', enabled: true, evidence: [{ label: 'Historical purchases', count: 6 }] }], proposalDecisions: { asOf, matching: [], history: [] }, proposalActivations: { asOf, matching: [], history: [] } };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const failure = (code: string, status = 409) => new Response(JSON.stringify({ ok: false, error: { code, message: 'Request denied.' } }), { status });
const deferred = () => { let resolve!: (response: Response) => void; let reject!: (error: Error) => void; const promise = new Promise<Response>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const originalStorage = window.sessionStorage;
const restoreStorage = () => Object.defineProperty(window, 'sessionStorage', { configurable: true, value: originalStorage });
const blockStorageWrites = () => Object.defineProperty(window, 'sessionStorage', { configurable: true, value: { getItem: (key: string) => originalStorage.getItem(key), setItem: () => { throw new Error('Storage blocked'); } } });
let root: Root; let container: HTMLDivElement;
const render = () => act(async () => root.render(createElement(WorkflowsPage)));
const button = (label: string) => Array.from(container.querySelectorAll('button')).find(node => node.textContent === label)!;
const click = (node: HTMLButtonElement) => act(async () => node.click());
const recovery = () => container.querySelector('[aria-label="Saved activation requests"]');
const remount = async () => { await act(async () => root.unmount()); root = createRoot(container); await render(); };
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'manager_demo'; session.workspaceRole = 'manager'; session.selectedCustomerId = 'maya'; restoreStorage(); window.sessionStorage.clear(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); restoreStorage(); window.sessionStorage.clear(); });

it('persists a minimal random intent before attributed POST and keeps current rule state separate from activation history', async () => {
  let postBody: unknown; let data = workspace;
  const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
    if (init.method === 'POST') {
      postBody = JSON.parse(init.body as string); const pending = readWorkflowActivations(); expect(pending).toHaveLength(1);
      expect(Object.keys(pending[0]).sort()).toEqual(['expectedRevision', 'idempotencyKey', 'workflowId']); expect((postBody as { idempotencyKey: string }).idempotencyKey).toBe(pending[0].idempotencyKey);
      data = { ...workspace, workflows: [{ ...workspace.workflows[0], revision: 9 }], proposals: [] };
      return ok(activated(pending[0].idempotencyKey));
    }
    return ok(data);
  }); vi.stubGlobal('fetch', fetchMock); await render(); await click(button('Apply proposed change'));
  expect(postBody).toEqual({ expectedRevision: 1, idempotencyKey: expect.stringMatching(/^workflow-proposal-activate-/) });
  expect(fetchMock.mock.calls.find(([, init]) => init.method === 'POST')?.[0]).toBe('/api/v1/workflows/purchase_confirmation/proposal-activations');
  expect(fetchMock.mock.calls.some(([, init]) => init.method === 'PUT')).toBe(false); expect(readWorkflowActivations()).toEqual([]);
  expect(container.textContent).toContain('Paused revision 1 → Active revision 2'); expect(container.textContent).toContain('Revision 9'); expect(container.querySelector('.workflow-state')?.textContent).toBe('Paused');
  expect(container.textContent).toContain('Existing queued work can use the current rule after authorization'); expect(container.textContent).not.toContain('only future purchases');
});

it('keeps lost POST recovery visible when current rules remove every proposal', async () => {
  let data = workspace; let key = '';
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    if (init.method === 'POST') { key = JSON.parse(init.body as string).idempotencyKey; data = { ...workspace, workflows: [{ ...workspace.workflows[0], enabled: true, revision: 2 }], proposals: [], proposalActivations: { asOf, matching: [activation], history: [activation] } }; throw new Error('Lost response'); }
    return path.includes('/outcome?') ? ok({ command: activated(key) }) : ok(data);
  })); await render(); await click(button('Apply proposed change'));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.textContent).not.toContain('Enable order confirmation'); expect(recovery()).not.toBeNull(); expect(readWorkflowActivations()).toHaveLength(1);
  await click(button('Check saved result')); expect(recovery()).toBeNull(); expect(readWorkflowActivations()).toEqual([]);
});

it('recovers the exact saved command after remount even when activation history no longer contains it', async () => {
  const bodies: string[] = []; let saved = false;
  const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
    if (init.method === 'POST') { bodies.push(init.body as string); saved = true; throw new Error('Lost'); }
    if (path.includes('/outcome?')) { const query = new URL(path, 'http://localhost').searchParams; expect(query.get('expectedRevision')).toBe('1'); expect(query.get('idempotencyKey')).toBe(JSON.parse(bodies[0]).idempotencyKey); return ok({ command: activated(query.get('idempotencyKey')!) }); }
    return ok(saved ? { ...workspace, proposals: [], proposalActivations: { asOf, matching: [], history: [] } } : workspace);
  }); vi.stubGlobal('fetch', fetchMock); await render(); await click(button('Apply proposed change')); await remount();
  expect(recovery()).not.toBeNull(); expect(fetchMock.mock.calls.filter(([path]) => path.includes('/outcome?'))).toHaveLength(0);
  await click(button('Check saved result')); expect(readWorkflowActivations()).toEqual([]); expect(fetchMock.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
});

it('retries the identical saved key after remount and does not replace it after HTTP denial', async () => {
  const bodies: string[] = []; let attempts = 0;
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => { if (init.method !== 'POST') return ok(workspace); bodies.push(init.body as string); return ++attempts < 3 ? failure('CONFLICT') : ok(activated(JSON.parse(init.body as string).idempotencyKey)); }));
  await render(); await click(button('Apply proposed change')); const original = readWorkflowActivations()[0]; await remount();
  await click(button('Retry activation')); expect(readWorkflowActivations()).toEqual([original]); await click(button('Retry activation'));
  expect(bodies).toEqual([bodies[0], bodies[0], bodies[0]]); expect(readWorkflowActivations()).toEqual([]);
});

it('allows a new explicit intent only after a verified terminal not-applied command', async () => {
  const keys: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => { if (init.method !== 'POST') return ok(workspace); const key = JSON.parse(init.body as string).idempotencyKey; keys.push(key); return ok(keys.length === 1 ? notApplied(key) : activated(key)); }));
  await render(); await click(button('Apply proposed change')); expect(readWorkflowActivations()).toEqual([]); expect(container.textContent).toContain('Activation request for Order confirmation revision 1 was not applied.');
  expect(button('Apply proposed change').disabled).toBe(false); await click(button('Apply proposed change'));
  expect(keys).toHaveLength(2); expect(keys[1]).not.toBe(keys[0]); expect(readWorkflowActivations()).toEqual([]);
});

it.each(['null', 'not_found', 'unauthorized', 'conflict', 'malformed'])('retains unknown requests after %s outcome responses', async result => {
  let key = '';
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    if (init.method === 'POST') { key = JSON.parse(init.body as string).idempotencyKey; throw new Error('Lost'); }
    if (!path.includes('/outcome?')) return ok(workspace);
    return result === 'null' ? ok({ command: null }) : result === 'not_found' ? failure('NOT_FOUND', 404) : result === 'unauthorized' ? failure('UNAUTHORIZED', 403) : result === 'conflict' ? failure('CONFLICT') : ok({ command: { id: 'invalid' } });
  })); await render(); await click(button('Apply proposed change')); await click(button('Check saved result'));
  expect(readWorkflowActivations()[0].idempotencyKey).toBe(key); expect(recovery()?.textContent).toContain('Activation is unconfirmed'); expect(button('Apply proposed change').disabled).toBe(true);
});

it.each([
  (value: WorkflowProposalActivationCommand) => ({ ...value, idempotencyKey: 'another-request-key' }),
  (value: WorkflowProposalActivationCommand) => ({ ...value, workflowId: 'personalized_followup' }),
  (value: WorkflowProposalActivationCommand) => ({ ...value, proposalId: 'purchase_confirmation-enable-r9' }),
  (value: WorkflowProposalActivationCommand) => ({ ...value, status: 'not_applied', reasonCode: 'RULE_CHANGED' }),
  (value: WorkflowProposalActivationCommand) => ({ ...value, reasonCode: 'RULE_CHANGED' }),
  (value: WorkflowProposalActivationCommand) => ({ ...value, actorId: 'operator_demo' }),
  (value: WorkflowProposalActivationCommand) => ({ ...value, activation: { ...activation, after: { enabled: true, revision: 3 } } }),
  (value: WorkflowProposalActivationCommand) => ({ ...value, activation: { ...activation, workflowId: 'personalized_followup', proposalId: 'personalized_followup-enable-r1' } }),
])('rejects uncorrelated command/receipt shapes and retains the saved request', async corrupt => {
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => init.method === 'POST' ? ok(corrupt(activated(JSON.parse(init.body as string).idempotencyKey))) : ok(workspace)));
  await render(); await click(button('Apply proposed change')); expect(readWorkflowActivations()).toHaveLength(1); expect(container.textContent).not.toContain('activation-1'); expect(recovery()?.textContent).toContain('unconfirmed');
});

it('does not clear a pending request from enabled rules or another request’s same-source history', async () => {
  let data = workspace;
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => { if (init.method === 'POST') { data = { ...workspace, workflows: [{ ...workspace.workflows[0], enabled: true, revision: 2 }], proposals: [], proposalActivations: { asOf, matching: [activation], history: [activation] } }; throw new Error('Lost'); } return ok(data); }));
  await render(); await click(button('Apply proposed change')); await remount(); expect(readWorkflowActivations()).toHaveLength(1); expect(recovery()?.textContent).toContain('unconfirmed'); expect(container.textContent).toContain('activation-1');
});

it('blocks new requests at journal capacity without evicting any unresolved intent', async () => {
  const entries = Array.from({ length: 20 }, (_, index) => ({ workflowId: 'purchase_confirmation', expectedRevision: index + 10, idempotencyKey: 'saved-activation-' + index })); window.sessionStorage.setItem(WORKFLOW_ACTIVATION_STORAGE_KEY, JSON.stringify(entries));
  const fetchMock = vi.fn(async () => ok(workspace)); vi.stubGlobal('fetch', fetchMock); await render(); await click(button('Apply proposed change'));
  expect(readWorkflowActivations()).toEqual(entries); expect(container.textContent).toContain('up to 20 unresolved requests'); expect(fetchMock.mock.calls).toHaveLength(1);
});

it('prevents POST when browser persistence fails', async () => {
  const fetchMock = vi.fn(async () => ok(workspace)); vi.stubGlobal('fetch', fetchMock); await render();
  blockStorageWrites(); await click(button('Apply proposed change'));
  expect(fetchMock.mock.calls).toHaveLength(1); expect(container.textContent).toContain('Restore browser session storage');
});

it('retains verified terminal proof when storage cleanup fails and blocks a new intent until cleanup succeeds', async () => {
  let key = '';
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    if (init.method === 'POST') { key = JSON.parse(init.body as string).idempotencyKey; blockStorageWrites(); return ok(notApplied(key)); }
    return path.includes('/outcome?') ? ok({ command: notApplied(key) }) : ok(workspace);
  })); await render(); await click(button('Apply proposed change'));
  expect(readWorkflowActivations()).toHaveLength(1); expect(recovery()?.textContent).toContain('result is confirmed'); expect(button('Retry activation').disabled).toBe(true); expect(button('Apply proposed change').disabled).toBe(true);
  restoreStorage(); await click(button('Check saved result')); expect(readWorkflowActivations()).toEqual([]); expect(button('Apply proposed change').disabled).toBe(false);
});

it('lets exact GET terminal proof win over a late rejection of the initial POST', async () => {
  const post = deferred(); let key = '';
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => { if (init.method === 'POST') { key = JSON.parse(init.body as string).idempotencyKey; return post.promise; } return path.includes('/outcome?') ? ok({ command: activated(key) }) : ok(workspace); }));
  await render(); await click(button('Apply proposed change')); expect(button('Check saved result').disabled).toBe(false); await click(button('Check saved result'));
  await act(async () => post.reject(new Error('Late failure'))); expect(readWorkflowActivations()).toEqual([]); expect(container.textContent).toContain('activation-1'); expect(container.textContent).not.toContain('Late failure'); expect(recovery()).toBeNull();
});

it('keeps pending requests across role changes, allows Operator checks and fences the old Manager completion', async () => {
  const post = deferred(); let key = ''; let proven = false;
  const fetchMock = vi.fn(async (path: string, init: RequestInit) => { if (init.method === 'POST') { key = JSON.parse(init.body as string).idempotencyKey; return post.promise; } if (path.includes('/outcome?')) { proven = true; return ok({ command: activated(key) }); } return ok(proven ? { ...workspace, proposalActivations: { asOf, matching: [activation], history: [activation] } } : workspace); });
  vi.stubGlobal('fetch', fetchMock); await render(); await click(button('Apply proposed change'));
  session.persona = 'operator_demo'; session.workspaceRole = 'operator'; await render(); expect(button('Retry activation')).toBeUndefined(); expect(recovery()).not.toBeNull();
  expect(fetchMock.mock.calls.filter(([path]) => path.includes('/outcome?'))).toHaveLength(0); await click(button('Check saved result'));
  session.persona = 'manager_demo'; session.workspaceRole = 'manager'; await render(); await act(async () => post.reject(new Error('Old Manager failure')));
  expect(container.textContent).toContain('activation-1'); expect(container.textContent).not.toContain('Old Manager failure'); expect(recovery()).toBeNull();
});

it.each([[{ workflowId: 'purchase_confirmation', expectedRevision: 1, idempotencyKey: 'valid-key', extra: true }], [{ workflowId: 'purchase_confirmation', expectedRevision: 0, idempotencyKey: 'valid-key' }], [{ workflowId: 'unknown', expectedRevision: 1, idempotencyKey: 'valid-key' }], [{ workflowId: 'purchase_confirmation', expectedRevision: 2147483647, idempotencyKey: 'valid-key' }]])('blocks new authority with malformed saved requests', async entries => {
  window.sessionStorage.setItem(WORKFLOW_ACTIVATION_STORAGE_KEY, JSON.stringify(entries)); const fetchMock = vi.fn(async () => ok(workspace)); vi.stubGlobal('fetch', fetchMock); await render(); expect(button('Apply proposed change').disabled).toBe(true); await click(button('Apply proposed change')); expect(fetchMock.mock.calls).toHaveLength(1);
});

it('omits attributed Apply on old servers, preserves manual activation, and wraps mobile recovery controls', async () => {
  const fetchMock = vi.fn(async (_path: string, init: RequestInit) => init.method === 'PUT' ? ok({ ...workspace.workflows[0], enabled: true, revision: 2 }) : ok({ ...workspace, proposalActivations: undefined })); vi.stubGlobal('fetch', fetchMock); await render();
  expect(button('Apply proposed change')).toBeUndefined(); await click(button('Activate workflow')); expect(fetchMock.mock.calls.some(([, init]) => init.method === 'POST')).toBe(false); expect(fetchMock.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1);
  const css = readFileSync('src/components/WorkflowProposalReviews.module.css', 'utf8'); expect(css).toContain('overflow-wrap: anywhere'); expect(css).toMatch(/\.actions button\s*\{[^}]*white-space:\s*normal/); expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*flex-direction:\s*column/);
});

it('rejects a maximum-integer proposal revision before persisting an intent or sending POST', async () => {
  const malformed: WorkflowWorkspace = { ...workspace, workflows: [{ ...workspace.workflows[0], revision: 2147483647 }], proposals: [{ ...workspace.proposals[0], expectedRevision: 2147483647, id: 'purchase_confirmation-enable-r2147483647' }] };
  const fetchMock = vi.fn(async () => ok(malformed)); vi.stubGlobal('fetch', fetchMock); await render(); await click(button('Apply proposed change'));
  expect(readWorkflowActivations()).toEqual([]); expect(fetchMock.mock.calls).toHaveLength(1);
});
