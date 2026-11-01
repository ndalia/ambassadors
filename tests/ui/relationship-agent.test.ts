// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RelationshipAgentPanel } from '../../src/components/RelationshipAgentPanel';
import type { RelationshipCareProposal, RelationshipObjective, RelationshipObjectiveMutation, RelationshipObjectiveReceipt, RelationshipObjectiveWorkspace, RelationshipPlanner } from '../../src/contracts';

vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
const stamp = '2026-11-01T18:00:00Z';
const objective = (customerId = 'maya'): RelationshipObjective => ({ id: 'objective-' + customerId, customerId, kind: 'relationship_care', state: 'waiting', version: 1, reason: 'Waiting for new purchase or service evidence.', lastBrainFingerprint: 'brain-1', createdAt: stamp, deadlineAt: '2026-12-01T18:00:00Z', lastEvaluatedAt: stamp, nextWakeAt: '2026-11-01T18:15:00Z', evaluations: 1, maxEvaluations: 2880, cadenceSeconds: 900, modelCalls: 0, externalActions: 0 });
const proposal = (): RelationshipCareProposal => ({ id: 'proposal-1', objectiveId: 'objective-maya', customerId: 'maya', kind: 'fulfillment_review', state: 'pending', title: 'Review reserve fulfillment', rationale: 'The consented order needs fulfillment review.', source: { kind: 'fulfillment_case', id: 'case-1', revision: 'pending-v1' }, evidence: { brainFingerprint: 'brain-1', purchaseIds: ['order-1'], issueIds: ['case-1'], procedureIds: ['procedure-1'] }, createdAt: stamp, decidedAt: null, decidedBy: null });
function workspace(customerId = 'maya'): RelationshipObjectiveWorkspace {
  return { customerId, objective: null, runtime: { enabled: false, lastWorkerCheckAt: null }, proposal: null, history: [], historyLimit: 20, brain: { asOf: stamp, fingerprint: 'brain-1', customer: { profile: { id: customerId, name: customerId === 'maya' ? 'Maya Chen' : 'Jordan Lee', segment: 'loyal', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 8000, consented: true }, profileRevision: 2, brainRevision: 3, messagePreference: 'proactive', source: 'customer_confirmation', updatedAt: stamp }, purchases: [{ id: 'order-1', productId: 'cream', productName: 'Cloud Cream', totalCents: 3200, purchasedAt: stamp, source: 'ambassadors_checkout' }], issues: [{ id: 'case-1', kind: 'fulfillment_case', purchaseId: 'order-1', productId: 'cream', state: 'pending', revision: 'pending-v1', createdAt: stamp }], business: { procedures: [{ id: 'procedure-1', code: 'TRANSFER_FROM_STORE_UNDER_LIMIT', revision: 1, approvedBy: 'manager_demo', maxOrderValueCents: 10000, requiresCustomerConsent: true }], workflows: [{ id: 'personalized_followup', revision: 2, enabled: true }] }, limits: { purchases: 20, issues: 20, procedures: 20, truncated: false } } };
}
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
const fail = (code: string, message: string) => new Response(JSON.stringify({ ok: false, error: { code, message } }), { status: 409 });
let root: Root, host: HTMLDivElement;
let current: RelationshipObjectiveWorkspace;
let fetchMock: ReturnType<typeof vi.fn>;
let actor: 'operator_demo' | 'manager_demo';
let customerId: string;
let postMode: 'normal' | 'lose' | 'deny' | 'wrong_actor';
let readHandler: (() => Promise<Response>) | null;
let receiptOverride: Partial<RelationshipObjectiveReceipt> | null;
const ledger = new Map<string, RelationshipObjectiveReceipt>();
function button(label: string) { const result = Array.from(host.querySelectorAll('button')).find(node => node.textContent?.trim() === label); if (!result) throw new Error('Missing ' + label + '\n' + host.textContent); return result; }
async function click(label: string) { await act(async () => button(label).click()); }
async function render(strict = false) { await act(async () => root.render(strict ? createElement(StrictMode, null, createElement(RelationshipAgentPanel, { customerId, actorId: actor })) : createElement(RelationshipAgentPanel, { customerId, actorId: actor }))); }
function writes() { return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); localStorage.clear(); ledger.clear();
  actor = 'operator_demo'; customerId = 'maya'; current = workspace(); postMode = 'normal'; readHandler = null; receiptOverride = null;
  fetchMock = vi.fn(async (path: string, init: RequestInit) => {
    if (init.method === 'GET') return readHandler ? readHandler() : ok(current);
    const body = JSON.parse(init.body as string);
    if (postMode === 'deny') return fail('CONFLICT', 'Current evidence changed.');
    const action = path.endsWith('/start') ? 'start' : path.endsWith('/check') ? 'check' : path.endsWith('/planner') ? 'planner_mode' : path.endsWith('/decision') ? body.decision : body.action;
    let receipt = ledger.get(body.idempotencyKey);
    if (!receipt) {
      if (action === 'start') current.objective = objective(customerId);
      else if (current.objective) {
        current.objective.version++;
        if (action === 'planner_mode') current.planner!.mode = body.mode;
        if (action === 'pause') { current.objective.state = 'paused'; current.objective.nextWakeAt = null; }
        if (action === 'resume') current.objective.state = 'waiting';
        if (action === 'stop') { current.objective.state = 'stopped'; current.objective.nextWakeAt = null; }
        if ((action === 'reviewed' || action === 'dismissed') && current.proposal) { current.history.push({ ...current.proposal, state: action, decidedAt: stamp, decidedBy: body.expectedActorId }); current.proposal = null; current.objective.state = 'waiting'; }
      }
      receipt = { id: 'receipt-' + ledger.size, idempotencyKey: body.idempotencyKey, action, actorId: body.expectedActorId, customerId: current.customerId, objectiveId: current.objective!.id, version: current.objective!.version, createdAt: stamp, ...(action === 'planner_mode' ? { mode: body.mode } : {}) }; ledger.set(body.idempotencyKey, receipt);
    }
    if (postMode === 'lose') { postMode = 'normal'; throw new TypeError('Response lost after commit'); }
    return ok({ receipt: { ...receipt, ...(postMode === 'wrong_actor' ? { actorId: 'manager_demo' } : {}), ...receiptOverride }, workspace: current });
  }); vi.stubGlobal('fetch', fetchMock); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('reads without starting an objective and requires an explicit bounded start', async () => {
  await render(); expect(host.textContent).toContain('No relationship objective has been started.'); expect(host.textContent).toContain('Automatic checks are disabled'); expect(writes()).toHaveLength(0);
  await click('Start watching'); const body = JSON.parse(writes()[0][1].body as string);
  expect(body).toEqual({ expectedActorId: 'operator_demo', idempotencyKey: expect.any(String) }); expect(host.textContent).toContain('Waiting for new purchase or service evidence.'); expect(host.textContent).toContain('2,880'); expect(ledger.size).toBe(1);
});
it('shows canonical context, source times, waiting reason and read/propose limits without claiming a running worker', async () => {
  current.objective = objective(); current.runtime = { enabled: true, lastWorkerCheckAt: null };
  await render(); expect(host.textContent).toContain('no worker check has been recorded'); expect(host.textContent).toContain('Waiting for new purchase or service evidence.');
  expect(host.textContent).toContain('Cloud Cream'); expect(host.textContent).toContain('order-1'); expect(host.textContent).toContain('pending-v1'); expect(host.textContent).toContain('Profile 2'); expect(host.textContent).toContain('Read and propose only.'); expect(host.textContent).toContain('0 model calls'); expect(host.textContent).toContain('0 external actions'); expect(writes()).toHaveLength(0);
});
it('recovers the exact uncertain command after remount even when a fresh workspace already shows its desired state', async () => {
  postMode = 'lose'; await render(); await click('Start watching'); const first = writes()[0]; const saved = localStorage.getItem('ambassadors.relationship-objective.v1.operator_demo.maya');
  expect(button('Check now').disabled).toBe(true); expect(saved).not.toBeNull(); current.objective!.version = 4;
  await act(async () => root.unmount()); root = createRoot(host); await render(); expect(button('Check now').disabled).toBe(true);
  await click('Recover saved request'); expect(writes()[1]).toEqual(first); expect(ledger.size).toBe(1); expect(localStorage.getItem('ambassadors.relationship-objective.v1.operator_demo.maya')).toBeNull(); expect(button('Check now').disabled).toBe(false);
});
it('retains an uncertain command after a failed recovery rather than replacing or clearing its key', async () => {
  postMode = 'lose'; await render(); await click('Start watching'); const saved = localStorage.getItem('ambassadors.relationship-objective.v1.operator_demo.maya');
  postMode = 'deny'; await click('Recover saved request'); expect(localStorage.getItem('ambassadors.relationship-objective.v1.operator_demo.maya')).toBe(saved); expect(button('Check now').disabled).toBe(true);
  postMode = 'normal'; await click('Recover saved request'); expect(ledger.size).toBe(1); expect(button('Check now').disabled).toBe(false);
});
it('fails closed before submission when the pending command cannot be saved', async () => {
  await render(); const storage = window.localStorage;
  Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: storage.getItem.bind(storage), setItem() { throw new Error('Storage is full'); } } });
  try { await click('Start watching'); expect(writes()).toHaveLength(0); expect(host.textContent).toContain('Storage is full'); }
  finally { Object.defineProperty(window, 'localStorage', { configurable: true, value: storage }); }
});
it('preserves valid source-bound reviewability across an unrelated brain/profile update', async () => {
  current.objective = { ...objective(), state: 'review_required' }; current.proposal = proposal(); current.brain.fingerprint = 'brain-2'; current.brain.customer.profileRevision = 3;
  await render(); expect(button('Mark reviewed').disabled).toBe(false); expect(host.textContent).toContain('does not send a message');
  await click('Mark reviewed'); const [path, init] = writes()[0]; expect(path).toBe('/api/v1/customers/maya/relationship-objective/proposals/proposal-1/decision');
  expect(JSON.parse(init.body as string)).toMatchObject({ decision: 'reviewed', objectiveId: 'objective-maya', expectedVersion: 1, expectedActorId: 'operator_demo' }); expect(current.history[0].state).toBe('reviewed'); expect(writes()).toHaveLength(1); expect(fetchMock.mock.calls.some(([url]) => /telegram|orders|recovery-offers/.test(url))).toBe(false);
});
it('offers no review action for stale proposals filtered out by the server', async () => {
  current.objective = objective(); current.history = [{ ...proposal(), state: 'superseded' }]; current.proposal = null;
  await render(); expect(host.textContent).toContain('superseded'); expect(Array.from(host.querySelectorAll('button')).some(node => node.textContent === 'Mark reviewed')).toBe(false); expect(writes()).toHaveLength(0);
});
it('uses exact versions for pause/resume/stop and never renews an ended objective automatically', async () => {
  current.objective = objective(); await render(); await click('Pause watching'); expect(host.textContent).toContain('None scheduled'); expect(button('Check now').disabled).toBe(true);
  await click('Resume watching'); await click('Stop watching'); expect(button('Start watching').disabled).toBe(false);
  expect(writes().map(([, init]) => JSON.parse(init.body as string)).map(body => [body.action, body.expectedVersion])).toEqual([['pause', 1], ['resume', 2], ['stop', 3]]); expect(ledger.size).toBe(3);
});
it('rejects foreign workspace and actor-mismatched receipt responses without trusting their state', async () => {
  readHandler = async () => ok(workspace('jordan')); await render(); expect(host.textContent).toContain('does not match this customer'); expect(host.querySelector('button.button-primary')).toBeNull();
  readHandler = null; await click('Refresh agent'); postMode = 'wrong_actor'; await click('Start watching'); expect(host.textContent).toContain('receipt does not match this request'); expect(localStorage.getItem('ambassadors.relationship-objective.v1.operator_demo.maya')).not.toBeNull(); expect(button('Check now').disabled).toBe(true);
});
it('discards late old-customer reads under StrictMode and leaves polling read-only', async () => {
  vi.useFakeTimers(); let finish!: (response: Response) => void; readHandler = () => new Promise(resolve => { finish = resolve; });
  await render(true); current = workspace('jordan'); current.brain.purchases[0].productName = 'CURRENT JORDAN'; customerId = 'jordan'; actor = 'manager_demo'; readHandler = null; await render(true);
  const old = workspace('maya'); old.brain.purchases[0].productName = 'OLD MAYA ONLY';
  await act(async () => finish(ok(old))); expect(host.textContent).not.toContain('OLD MAYA ONLY'); expect(host.textContent).toContain('CURRENT JORDAN');
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(writes()).toHaveLength(0); expect(host.textContent).toContain('No relationship objective has been started.');
});
it('adopts an uncertain command from another tab instead of replacing it with a new intent', async () => {
  await render(); const command = { action: 'start', expectedActorId: 'operator_demo', idempotencyKey: 'original-other-tab-key' };
  localStorage.setItem('ambassadors.relationship-objective.v1.operator_demo.maya', JSON.stringify(command)); await click('Start watching');
  expect(writes()).toHaveLength(0); expect(host.textContent).toContain('saved request needs recovery'); await click('Recover saved request'); expect(JSON.parse(writes()[0][1].body as string).idempotencyKey).toBe('original-other-tab-key');
});

it.each([
  { idempotencyKey: 'different-intent-key' }, { id: '' }, { objectiveId: '' }, { version: 0 }, { createdAt: 'not-a-date' },
])('retains recovery when a receipt cannot prove the exact intent: %j', async override => {
  await render(); receiptOverride = override; await click('Start watching');
  expect(host.textContent).toContain('receipt does not match this request'); expect(host.querySelector('p[role="status"]')?.textContent ?? '').not.toContain('Recorded:');
  expect(localStorage.getItem('ambassadors.relationship-objective.v1.operator_demo.maya')).not.toBeNull(); expect(button('Check now').disabled).toBe(true);
});

it('keeps uncertain actor-scoped recovery until the original workspace role is restored', async () => {
  postMode = 'lose'; await render(); await click('Start watching'); const original = JSON.parse(writes()[0][1].body as string);
  actor = 'manager_demo'; await render(); expect(Array.from(host.querySelectorAll('button')).some(node => node.textContent === 'Recover saved request')).toBe(false);
  expect(localStorage.getItem('ambassadors.relationship-objective.v1.operator_demo.maya')).not.toBeNull();
  actor = 'operator_demo'; await render(); await click('Recover saved request'); expect(JSON.parse(writes()[1][1].body as string)).toEqual(original); expect(ledger.size).toBe(1);
});

it('explains changed context without implying paused or ended objectives will check automatically', async () => {
  current.objective = { ...objective(), state: 'review_required' }; current.brain.fingerprint = 'brain-new'; current.proposal = null;
  await render(); expect(host.textContent).toContain('Customer or business context changed since the last decision. Check now to evaluate it.');
  expect(Array.from(host.querySelectorAll('button')).some(node => node.textContent === 'Mark reviewed')).toBe(false);
  current.objective.state = 'paused'; await click('Refresh agent'); expect(host.textContent).toContain('Resume watching to evaluate it.'); expect(button('Check now').disabled).toBe(true);
  current.objective.state = 'stopped'; await click('Refresh agent'); expect(host.textContent).toContain('This objective has ended; no further checks are scheduled.');
  current.objective.lastBrainFingerprint = current.brain.fingerprint; await click('Refresh agent'); expect(host.textContent).not.toContain('context changed since the last decision');
});

function planner(): RelationshipPlanner {
  return { mode: 'model_assisted', enabled: true, status: 'ready', reason: 'A saved model choice passed policy checks.', policyVersion: 'care-planner-v1', latestAttempt: { id: 'attempt-1', objectiveId: 'objective-maya', customerId: 'maya', status: 'applied', createdAt: stamp, updatedAt: stamp, errorCode: null, inputTokensCounted: 1200, providerResponseId: 'private-response', model: 'pinned-model', inputTokensKnown: 1200, outputTokensKnown: 100 }, latestPlan: { id: 'plan-1', attemptId: 'attempt-1', objectiveId: 'objective-maya', customerId: 'maya', revision: 2, supersedesId: 'plan-0', brainFingerprint: 'brain-1', summary: 'Review the existing reserve fulfillment issue.', decision: { capability: 'propose_care', kind: 'fulfillment_review', source: { kind: 'fulfillment_case', id: 'case-1', revision: 'pending-v1' } }, evidence: [{ ref: 'issue-ref-1', kind: 'fulfillment_case', sourceId: 'case-1', revision: 'pending-v1', observedAt: stamp }], steps: [{ label: 'Ask staff to review reserve fulfillment', status: 'proposed' }, { label: 'Wait for the canonical case outcome', status: 'waiting' }], policy: { status: 'allowed', reason: 'Existing issue is still pending.' }, applicability: 'current', proposalId: 'proposal-1', createdAt: stamp, nextWakeAt: stamp }, budget: { maxTurns: 4, turnsUsed: 1, countRequestsUsed: 1, generationRequestsUsed: 1, maxInputTokensPerTurn: 6000, maxOutputTokensPerTurn: 600, maxTokens: 26400, inputTokensKnown: 1200, outputTokensKnown: 100, tokensReserved: 6600, maxEstimatedCostMicros: 30000, estimatedCostKnownMicros: 1350, estimatedCostReservedMicros: 7200, rateCardVersion: 'gpt-5.4-mini-standard-2026-11-01' } };
}
it('shows a saved model selection separately from policy, bounded budget and source evidence', async () => {
  current.objective = { ...objective(), state: 'review_required', modelCalls: 1 }; current.planner = planner(); current.proposal = proposal();
  await render(); expect(host.textContent).toContain('Suggested by model'); expect(host.textContent).toContain('Policy check · Allowed for staff review'); expect(host.textContent).toContain('Ask staff to review reserve fulfillment · proposed'); expect(host.textContent).toContain('case-1'); expect(host.textContent).toContain('pending-v1'); expect(host.textContent).toContain('18,500 / 26,400'); expect(host.textContent).toContain('1,300 · 6,600'); expect(host.textContent).toContain('$0.0014 · $0.0072 / $0.03 ceiling'); expect(host.textContent).not.toContain('private-response'); expect(button('Mark reviewed').disabled).toBe(false); expect(writes()).toHaveLength(0);
});
it('makes planner mode a manager-only exact scoped mutation without requesting generation', async () => {
  current.objective = objective(); current.planner = { ...planner(), mode: 'deterministic', latestPlan: null, latestAttempt: null };
  await render(); expect(host.textContent).toContain('Next steps are selected by care rules.'); expect(host.textContent).not.toContain('Enable model planning');
  actor = 'manager_demo'; await render(); await click('Enable model planning');
  expect(writes()).toHaveLength(1); expect(writes()[0][0]).toBe('/api/v1/customers/maya/relationship-objective/planner'); expect(JSON.parse(writes()[0][1].body as string)).toEqual({ objectiveId: 'objective-maya', expectedVersion: 1, mode: 'model_assisted', expectedActorId: 'manager_demo', idempotencyKey: expect.any(String) }); expect(localStorage.getItem('ambassadors.relationship-objective.v1.manager_demo.maya')).toBeNull(); expect(current.planner.budget.turnsUsed).toBe(1); expect(button('Use care rules').disabled).toBe(false);
});
it('retains and replays an uncertain planner-mode command only with a matching receipt mode', async () => {
  actor = 'manager_demo'; current.objective = objective(); current.planner = { ...planner(), mode: 'deterministic' }; receiptOverride = { mode: 'deterministic' };
  await render(); await click('Enable model planning'); const first = writes()[0]; expect(host.textContent).toContain('receipt does not match this request');
  const saved = localStorage.getItem('ambassadors.relationship-objective.v1.manager_demo.maya'); expect(saved).toContain('"action":"planner_mode"'); expect(saved).toContain('"mode":"model_assisted"');
  await act(async () => root.unmount()); root = createRoot(host); await render(); receiptOverride = null; await click('Recover saved request'); expect(writes()[1]).toEqual(first); expect(ledger.size).toBe(1); expect(localStorage.getItem('ambassadors.relationship-objective.v1.manager_demo.maya')).toBeNull();
});
it('keeps an unknown model result read-only while a manager can turn model mode off', async () => {
  current.objective = { ...objective(), state: 'review_required' }; current.proposal = proposal(); current.planner = { ...planner(), status: 'unknown', reason: 'The provider outcome is not confirmed.' }; current.planner.latestAttempt!.status = 'unknown';
  await render(); expect(host.textContent).toContain('Planning result not confirmed.'); expect(host.textContent).toContain('PREVIOUS CONFIRMED PLAN'); expect(button('Check now').disabled).toBe(true); expect(button('Mark reviewed').disabled).toBe(true); expect(host.textContent).not.toContain('Recover planning result'); await click('Refresh agent'); expect(writes()).toHaveLength(0);
  actor = 'manager_demo'; await render(); await click('Use care rules'); expect(writes()).toHaveLength(1); expect(JSON.parse(writes()[0][1].body as string)).toMatchObject({ mode: 'deterministic', expectedActorId: 'manager_demo', expectedVersion: 1 });
});
it('keeps a current care proposal reviewable when historical plan context becomes stale', async () => {
  current.objective = { ...objective(), state: 'review_required' }; current.proposal = proposal(); current.planner = planner(); current.planner.latestPlan!.applicability = 'stale';
  await render(); expect(button('Mark reviewed').disabled).toBe(false); expect(host.textContent).toContain('context is no longer current'); expect(host.textContent).toContain('· proposed'); expect(host.textContent).toContain('· waiting'); expect(host.textContent).not.toContain('· completed');
});
it('rejects foreign plan scope and never offers enabling when server capabilities are disabled', async () => {
  current.objective = objective(); current.planner = planner(); current.planner.latestPlan!.customerId = 'jordan';
  await render(); expect(host.textContent).toContain('does not match this customer');
  current.planner.latestPlan = null; current.planner.latestAttempt = null; current.planner.mode = 'deterministic'; current.planner.enabled = false; actor = 'manager_demo'; await render(); expect(button('Enable model planning').disabled).toBe(true); expect(writes()).toHaveLength(0);
});

it('keeps care-rule checks available after mode-off despite a historical unknown model attempt', async () => {
  current.objective = { ...objective(), modelCalls: 1 }; current.planner = { ...planner(), mode: 'deterministic', status: 'unknown', latestPlan: null }; current.planner.latestAttempt!.status = 'unknown';
  await render(); expect(button('Check now').disabled).toBe(false); expect(host.textContent).toContain('Care rules are active; no model retry will be requested.');
  await click('Check now'); expect(writes()).toHaveLength(1); expect(writes()[0][0]).toBe('/api/v1/customers/maya/relationship-objective/check'); expect(current.objective.modelCalls).toBe(1); expect(current.planner.budget.generationRequestsUsed).toBe(1); expect(current.planner.latestAttempt!.id).toBe('attempt-1');
});

it('attributes deterministic fallback separately from an invalid model attempt', async () => {
  current.objective = { ...objective(), state: 'review_required' }; current.proposal = proposal(); current.planner = { ...planner(), status: 'failed', reason: 'The model choice was invalid. Care rules selected the next step.', latestPlan: null }; current.planner.latestAttempt!.status = 'invalid'; current.planner.latestAttempt!.errorCode = 'INVALID_DECISION';
  await render(); const suggestion = host.querySelector('[aria-label="Care suggestion"]')!; expect(suggestion.textContent).toContain('Selected by care rules'); expect(suggestion.textContent).not.toContain('Model-selected'); expect(host.textContent).toContain('The model choice was invalid.'); expect(host.textContent).toContain('INVALID_DECISION'); expect(button('Mark reviewed').disabled).toBe(false);
  current.planner = planner(); await click('Refresh agent'); expect(suggestion.isConnected).toBe(true); expect(host.querySelector('[aria-label="Care suggestion"]')!.textContent).toContain('Model-selected care suggestion');
});

it('distinguishes the two fall-back hours in the browser time zone', async () => {
  const previousZone = process.env.TZ; process.env.TZ = 'America/Los_Angeles';
  try {
    current.objective = { ...objective(), lastEvaluatedAt: '2026-11-01T08:59:00Z', nextWakeAt: '2026-11-01T09:14:00Z' };
    await render();
    const facts = Array.from(host.querySelectorAll('dl > div'));
    const last = facts.find(node => node.querySelector('dt')?.textContent === 'Last decision')?.querySelector('dd')?.textContent;
    const next = facts.find(node => node.querySelector('dt')?.textContent === 'Next check')?.querySelector('dd')?.textContent;
    expect(last).toMatch(/1:59:00.*(?:PDT|GMT-7)/); expect(next).toMatch(/1:14:00.*(?:PST|GMT-8)/);
  } finally { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone; }
});

function retrieval(title: string): import('../../src/contracts').RelationshipRetrieval {
  return { asOf: stamp, policyVersion: 'care-retrieval-v1', fingerprint: 'retrieval-' + title, customerId: 'maya', queryTerms: ['fulfillment', 'travel'], items: [{ ref: 'note_1', kind: 'knowledge_note', scope: { kind: 'business' }, source: { kind: 'knowledge_revision', id: 'rev-1', revision: '1', recordedAt: stamp }, title, text: 'Staff-authored guidance is context only.', excerpt: true, trust: 'manager_reviewed_context', authority: 'context_only', note: { noteId: 'note-1', revisionId: 'rev-1', revision: 1, expiresAt: '2026-12-01T18:00:00Z', author: { kind: 'operator_authored', actorId: 'operator_demo', recordedAt: stamp }, review: { decision: 'approve', actorId: 'manager_demo', decidedAt: stamp, notes: 'Source evidence reviewed.' }, sources: [{ kind: 'product', id: 'cream', revision: 'product-digest', label: 'Published Cloud Cream facts', scope: { kind: 'business' }, recordedAt: stamp, trust: 'canonical_record' }] } }], limits: { maxItems: 7, maxProjectedBytes: 4096, selectedItems: 1, projectedBytes: 300, capped: false } };
}
it('separates current retrieval preview from the exact historical context supplied to a plan', async () => {
  current.objective = objective(); current.planner = planner(); current.brain.retrieval = retrieval('CURRENT GUIDANCE REVISION'); current.planner.latestPlan!.retrieval = retrieval('HISTORICAL GUIDANCE REVISION');
  await render(); const live = host.querySelector('[aria-label="Current retrieval preview"]')!; const saved = host.querySelector('[aria-label="Saved plan retrieval"]')!;
  expect(live.textContent).toContain('CURRENT GUIDANCE REVISION'); expect(live.textContent).not.toContain('HISTORICAL GUIDANCE REVISION'); expect(saved.textContent).toContain('HISTORICAL GUIDANCE REVISION'); expect(saved.textContent).toContain('Inclusion does not establish that the model relied on each item'); expect(live.textContent).toContain('does not run the model'); expect(saved.textContent).toContain('product-digest'); expect(saved.textContent).toContain('Reviewed staff context'); expect(writes()).toHaveLength(0);
});
it('rejects current or historical retrieval for another customer before displaying it', async () => {
  current.brain.retrieval = { ...retrieval('FOREIGN CUSTOMER NOTE'), customerId: 'jordan' }; await render(); expect(host.textContent).toContain('does not match this customer'); expect(host.textContent).not.toContain('FOREIGN CUSTOMER NOTE'); expect(writes()).toHaveLength(0);
});
