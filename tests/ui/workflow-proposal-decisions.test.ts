// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WorkflowsPage from '../../src/app/(workspace)/workflows/page';
import type { WorkflowProposalDecision, WorkflowWorkspace } from '../../src/contracts';

const session = vi.hoisted(() => ({ persona: 'manager_demo' as string | null, workspaceRole: 'manager', selectedCustomerId: 'maya', customers: [{ id: 'maya', name: 'Maya' }, { id: 'jordan', name: 'Jordan' }] }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/components/RecoveryCasePanel', () => ({ RecoveryCasePanel: () => null }));
vi.mock('../../src/components/AutomationInvestigations', () => ({ AutomationInvestigations: () => null }));
vi.mock('../../src/components/WorkflowRunInspector', () => ({ WorkflowRunInspector: () => null }));
vi.mock('../../src/components/CustomerExperienceControl', () => ({ CustomerExperienceControl: () => null }));
vi.mock('../../src/components/WorkerHealthPanel', () => ({ WorkerHealthPanel: () => null }));

const asOf = '2026-10-29T20:00:00Z';
const receipt: WorkflowProposalDecision = { id: 'decision-1', proposalId: 'purchase_confirmation-enable-r1', workflowId: 'purchase_confirmation', expectedRevision: 1, decision: 'kept_paused', actorId: 'manager_demo', scope: 'organization', createdAt: '2026-10-29T20:01:00Z', evidence: { asOf, periodHours: 24, completedPurchases: 6, permittingCustomers: 3 } };
const workspace: WorkflowWorkspace = {
  workflows: [{ id: 'purchase_confirmation', name: 'Order confirmation', description: 'Confirmation rule.', trigger: 'purchase_completed', enabled: false, revision: 1, contactPolicy: 'transactional_or_proactive', updatedAt: asOf }, { id: 'personalized_followup', name: 'Personalized follow-up', description: 'Follow-up rule.', trigger: 'purchase_completed', enabled: false, revision: 2, contactPolicy: 'proactive_only', updatedAt: asOf }],
  signals: { periodHours: 24, completedPurchases: 6, proactiveCustomers: 2, transactionalCustomers: 1, optedOutCustomers: 1, confirmationsAccepted: 0, followupsAccepted: 0, failedDeliveries: 0 },
  proposals: [{ id: 'purchase_confirmation-enable-r1', workflowId: 'purchase_confirmation', expectedRevision: 1, title: 'Enable order confirmation', rationale: 'Review confirmation.', enabled: true, evidence: [{ label: 'Historical completed purchases', count: 6 }] }, { id: 'personalized_followup-enable-r2', workflowId: 'personalized_followup', expectedRevision: 2, title: 'Enable personalized follow-up', rationale: 'Review follow-up.', enabled: true, evidence: [{ label: 'Current permitting customers', count: 2 }] }],
  proposalDecisions: { asOf, matching: [], history: [] },
};
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });
const deferred = () => { let resolve!: (response: Response) => void; let reject!: (error: Error) => void; const promise = new Promise<Response>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
let root: Root; let container: HTMLDivElement;
const render = () => act(async () => root.render(createElement(WorkflowsPage)));
const button = (label: string) => Array.from(container.querySelectorAll('button')).find(node => node.textContent === label)!;
const click = (node: HTMLButtonElement) => act(async () => node.click());
const proposals = () => container.querySelector('.workflow-proposals')!;
const keepButtons = () => Array.from(proposals().querySelectorAll('button')).filter(node => /^(Keep paused|Retry keep paused)/.test(node.textContent ?? ''));
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  session.persona = 'manager_demo'; session.workspaceRole = 'manager'; session.selectedCustomerId = 'maya';
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('records only a revision review with the stable key, preserves activation and scopes evidence to the organization', async () => {
  const fetchMock = vi.fn(async (_path: string, init: RequestInit) => init.method === 'POST' ? ok(receipt) : ok(workspace)); vi.stubGlobal('fetch', fetchMock); await render();
  expect(proposals().textContent).toContain('regardless of the selected customer'); expect(proposals().textContent).toContain('separately, current consent and messaging preferences'); expect(proposals().textContent).toContain('do not measure delivery or conversion');
  await click(button('Keep paused for revision 1'));
  const posts = fetchMock.mock.calls.filter(([, init]) => init.method === 'POST');
  expect(posts).toHaveLength(1); expect(posts[0][0]).toBe('/api/v1/workflows/purchase_confirmation/proposal-decisions');
  expect(JSON.parse(posts[0][1].body as string)).toEqual({ expectedRevision: 1, idempotencyKey: 'workflow-keep-paused-purchase_confirmation-r1' });
  expect(proposals().textContent).not.toContain('Enable order confirmation'); expect(proposals().textContent).toContain('Enable personalized follow-up');
  expect(proposals().textContent).toContain('kept paused for revision 1'); expect(proposals().textContent).toContain('decision-1');
  expect(container.querySelectorAll('.workflow-definition .workflow-state.paused')).toHaveLength(2); expect(button('Activate workflow')).toBeDefined();
  expect(fetchMock.mock.calls.some(([, init]) => init.method === 'PUT')).toBe(false);
  session.selectedCustomerId = 'jordan'; await render();
  expect(proposals().textContent).toContain('decision-1'); expect(proposals().textContent).not.toContain('Enable order confirmation');
});

it('keeps a lost response unconfirmed and retries exactly the same request after remount', async () => {
  const bodies: unknown[] = []; let attempts = 0;
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => {
    if (init.method !== 'POST') return ok(workspace);
    bodies.push(JSON.parse(init.body as string)); if (++attempts === 1) throw new Error('Lost response'); return ok(receipt);
  })); await render(); await click(button('Keep paused for revision 1'));
  expect(proposals().textContent).toContain('Review is unconfirmed'); expect(button('Retry keep paused for revision 1')).toBeDefined();
  await act(async () => root.unmount()); root = createRoot(container); await render();
  expect(proposals().textContent).not.toContain('decision-1'); await click(button('Keep paused for revision 1'));
  expect(bodies).toEqual([{ expectedRevision: 1, idempotencyKey: 'workflow-keep-paused-purchase_confirmation-r1' }, { expectedRevision: 1, idempotencyKey: 'workflow-keep-paused-purchase_confirmation-r1' }]);
  expect(proposals().textContent).toContain('decision-1');
});

it('recovers a lost response from canonical history on remount without another mutation', async () => {
  let saved = false; const fetchMock = vi.fn(async (_path: string, init: RequestInit) => {
    if (init.method === 'POST') { saved = true; throw new Error('Lost response'); }
    return ok(saved ? { ...workspace, proposalDecisions: { asOf, matching: [receipt], history: [receipt] } } : workspace);
  }); vi.stubGlobal('fetch', fetchMock); await render(); await click(button('Keep paused for revision 1'));
  await act(async () => root.unmount()); root = createRoot(container); await render();
  expect(proposals().textContent).toContain('decision-1'); expect(proposals().textContent).not.toContain('Review is unconfirmed'); expect(proposals().textContent).not.toContain('Enable order confirmation');
  expect(fetchMock.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
});

it('ignores an old workspace read after a confirmed decision and retains the receipt across later stale projections', async () => {
  const oldRead = deferred(); let gets = 0; const fetchMock = vi.fn(async (_path: string, init: RequestInit) => {
    if (init.method === 'POST') return ok(receipt);
    return ++gets === 2 ? oldRead.promise : ok(workspace);
  }); vi.stubGlobal('fetch', fetchMock); await render(); await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  await click(button('Keep paused for revision 1')); await act(async () => oldRead.resolve(ok({ ...workspace, workflows: [] })));
  expect(container.querySelectorAll('.workflow-definition')).toHaveLength(2); expect(proposals().textContent).not.toContain('Enable order confirmation'); expect(proposals().textContent).toContain('decision-1');
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(proposals().textContent).not.toContain('Enable order confirmation');
});

it('lets canonical readback win over a late rejection of the original decision request', async () => {
  const pendingPost = deferred(); let saved = false;
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => {
    if (init.method === 'POST') { saved = true; return pendingPost.promise; }
    return ok(saved ? { ...workspace, proposalDecisions: { asOf, matching: [receipt], history: [receipt] } } : workspace);
  })); await render(); await click(button('Keep paused for revision 1'));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(proposals().textContent).toContain('decision-1');
  await act(async () => pendingPost.reject(new Error('Late connection failure')));
  expect(proposals().textContent).toContain('decision-1'); expect(proposals().textContent).not.toContain('Review is unconfirmed'); expect(proposals().textContent).not.toContain('Enable order confirmation');
});

it('fences role changes and late failures while recovering the saved receipt for read-only Operators', async () => {
  const pendingPost = deferred(); let saved = false;
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => {
    if (init.method === 'POST') { saved = true; return pendingPost.promise; }
    return ok(saved ? { ...workspace, proposalDecisions: { asOf, matching: [receipt], history: [receipt] } } : workspace);
  })); await render(); await click(button('Keep paused for revision 1'));
  session.persona = 'operator_demo'; session.workspaceRole = 'operator'; await render();
  expect(proposals().textContent).toContain('decision-1'); expect(keepButtons()).toHaveLength(0); expect(button('Apply proposed change')).toBeUndefined();
  await act(async () => pendingPost.reject(new Error('Old manager failure')));
  expect(proposals().textContent).toContain('decision-1'); expect(proposals().textContent).not.toContain('Review is unconfirmed');
  session.persona = 'manager_demo'; session.workspaceRole = 'manager'; await render(); expect(proposals().textContent).toContain('decision-1');
});

it('keeps decisions independent between workflows and offers a later revision without rewriting historical evidence', async () => {
  let data = workspace; let posted = false;
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => { if (init.method === 'POST') { posted = true; return ok(receipt); } return ok(data); })); await render(); await click(button('Keep paused for revision 1'));
  expect(posted).toBe(true); expect(keepButtons().map(node => node.textContent)).toEqual(['Keep paused for revision 2']);
  data = { ...workspace, workflows: workspace.workflows.map(rule => rule.id === 'purchase_confirmation' ? { ...rule, revision: 3, enabled: true } : rule), proposals: [{ ...workspace.proposals[0], id: 'purchase_confirmation-enable-r3', expectedRevision: 3 }, workspace.proposals[1]], proposalDecisions: { asOf, matching: [], history: [receipt] } };
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(button('Keep paused for revision 3')).toBeDefined(); expect(proposals().textContent).toContain('kept paused for revision 1'); expect(proposals().textContent).toContain('Current settings are shown in the workflow rules above');
  const times = Array.from(proposals().querySelectorAll('time')).map(node => node.dateTime); expect(times).toContain(receipt.createdAt); expect(times).toContain(receipt.evidence.asOf);
  expect(proposals().textContent).toContain('Historical purchases · 24 hours6'); expect(proposals().textContent).toContain('Current preferences at review · permitting customers3');
});

it.each([
  { ...receipt, proposalId: 'personalized_followup-enable-r1' }, { ...receipt, workflowId: 'personalized_followup' }, { ...receipt, expectedRevision: 4, proposalId: 'purchase_confirmation-enable-r4' },
  { ...receipt, actorId: 'operator_demo' }, { ...receipt, scope: 'customer' }, { ...receipt, decision: 'enabled' }, { ...receipt, evidence: { ...receipt.evidence, periodHours: 48 } },
])('rejects mismatched or invalid decision receipts before confirming', async wrongReceipt => {
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => init.method === 'POST' ? ok(wrongReceipt) : ok(workspace))); await render(); await click(button('Keep paused for revision 1'));
  expect(proposals().textContent).toContain('Review is unconfirmed'); expect(proposals().textContent).toContain('Enable order confirmation'); expect(proposals().textContent).not.toContain('decision-1');
});

it('preserves manual activation with older servers while omitting unsupported proposal actions', async () => {
  const old = { ...workspace, proposalDecisions: undefined }; const fetchMock = vi.fn(async (_path: string, init: RequestInit) => init.method === 'PUT' ? ok({ ...workspace.workflows[0], enabled: true, revision: 2 }) : ok(old)); vi.stubGlobal('fetch', fetchMock); await render();
  expect(keepButtons()).toHaveLength(0); expect(proposals().textContent).toContain('Saved proposal reviews are unavailable');
  expect(button('Apply proposed change')).toBeUndefined(); await click(button('Activate workflow')); expect(fetchMock.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1); expect(fetchMock.mock.calls.some(([, init]) => init.method === 'POST')).toBe(false);
});

it('ignores older persona reads and uses wrapping controls and receipt identities on mobile', async () => {
  const oldRead = deferred(); let gets = 0; vi.stubGlobal('fetch', vi.fn(async () => ++gets === 1 ? oldRead.promise : ok({ ...workspace, proposalDecisions: { asOf, matching: [receipt], history: [receipt] } })));
  await render(); session.persona = 'operator_demo'; session.workspaceRole = 'operator'; await render();
  await act(async () => oldRead.resolve(ok(workspace))); expect(proposals().textContent).toContain('decision-1'); expect(keepButtons()).toHaveLength(0);
  const css = readFileSync('src/components/WorkflowProposalReviews.module.css', 'utf8');
  expect(css).toContain('overflow-wrap: anywhere'); expect(css).toMatch(/\.actions button\s*\{[^}]*white-space:\s*normal/); expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*\.actions\s*\{[^}]*flex-direction:\s*column/);
});

it('keeps two workflow reviews independent and uses a new revision key only for a later revision', async () => {
  const confirmation = deferred(); const followup = deferred(); const requests: Array<{ path: string; body: unknown }> = [];
  let data = workspace;
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    if (init.method !== 'POST') return ok(data);
    requests.push({ path, body: JSON.parse(init.body as string) });
    return path.includes('personalized_followup') ? followup.promise : requests.length === 1 ? confirmation.promise : ok({ ...receipt, id: 'decision-later', proposalId: 'purchase_confirmation-enable-r3', expectedRevision: 3 });
  })); await render(); await click(button('Keep paused for revision 1')); await click(button('Keep paused for revision 2'));
  await act(async () => followup.resolve(ok({ ...receipt, id: 'decision-followup', proposalId: 'personalized_followup-enable-r2', workflowId: 'personalized_followup', expectedRevision: 2 })));
  expect(proposals().textContent).toContain('decision-followup'); expect(proposals().textContent).toContain('Enable order confirmation');
  await act(async () => confirmation.resolve(ok(receipt))); expect(proposals().textContent).toContain('decision-1');
  data = { ...workspace, proposals: [{ ...workspace.proposals[0], id: 'purchase_confirmation-enable-r3', expectedRevision: 3 }], workflows: workspace.workflows.map(rule => rule.id === 'purchase_confirmation' ? { ...rule, revision: 3 } : rule) };
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); await click(button('Keep paused for revision 3'));
  expect(requests.map(item => item.body)).toEqual([
    { expectedRevision: 1, idempotencyKey: 'workflow-keep-paused-purchase_confirmation-r1' },
    { expectedRevision: 2, idempotencyKey: 'workflow-keep-paused-personalized_followup-r2' },
    { expectedRevision: 3, idempotencyKey: 'workflow-keep-paused-purchase_confirmation-r3' },
  ]);
  expect(proposals().textContent).toContain('decision-later'); expect(proposals().textContent).toContain('decision-1');
});

it('does not paint a late old-role POST receipt until the new role receives canonical readback', async () => {
  const pendingPost = deferred(); let data = workspace;
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => init.method === 'POST' ? pendingPost.promise : ok(data)));
  await render(); await click(button('Keep paused for revision 1'));
  session.persona = 'operator_demo'; session.workspaceRole = 'operator'; await render();
  await act(async () => pendingPost.resolve(ok(receipt))); expect(proposals().textContent).not.toContain('decision-1'); expect(proposals().textContent).toContain('Enable order confirmation');
  data = { ...workspace, proposalDecisions: { asOf, matching: [receipt], history: [receipt] } };
  await click(button('Refresh saved reviews')); expect(proposals().textContent).toContain('decision-1'); expect(keepButtons()).toHaveLength(0);
});

it('resets Apply busy and notices across role generations and ignores the old rejection', async () => {
  const oldApply = deferred(); let puts = 0;
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => init.method === 'PUT' && ++puts === 1 ? oldApply.promise : ok(workspace)));
  await render(); await click(button('Activate workflow')); expect(button('Applying…')?.disabled).toBe(true);
  session.persona = 'operator_demo'; session.workspaceRole = 'operator'; await render();
  session.persona = 'manager_demo'; session.workspaceRole = 'manager'; await render();
  expect(button('Activate workflow').disabled).toBe(false); expect(button('Keep paused for revision 1').disabled).toBe(false);
  await act(async () => oldApply.reject(new Error('Old Apply failure')));
  expect(container.textContent).not.toContain('Old Apply failure'); expect(button('Activate workflow').disabled).toBe(false);
});
