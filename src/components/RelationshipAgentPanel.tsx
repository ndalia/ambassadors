'use client';

import Link from 'next/link';
import { RelationshipExecutionPanel } from './RelationshipExecutionPanel';
import { RelationshipRetrievalView } from './RelationshipRetrievalView';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RelationshipObjectiveCommand, RelationshipObjectiveReceipt, RelationshipObjectiveWorkspace, RelationshipPlannerMode, RecoveryDraftGrant } from '@/contracts';
import { ApiError, createIdempotencyKey, errorMessage, getRelationshipObjective, isUncertainMutationError, submitRelationshipObjective } from '@/lib/api-client';
import styles from './RelationshipAgentPanel.module.css';

type Actor = 'operator_demo' | 'manager_demo';
type Command = RelationshipObjectiveCommand;
const states = { waiting: 'Waiting', review_required: 'Review needed', paused: 'Paused', stopped: 'Stopped', expired: 'Horizon ended', budget_exhausted: 'Check budget used', consent_withdrawn: 'Customer permission withdrawn' };
const date = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(undefined, { timeZoneName: 'short' }) : 'Not recorded';
const storageKey = (actor: Actor, customerId: string) => 'ambassadors.relationship-objective.v1.' + actor + '.' + customerId;
function readCommand(key: string, actor: Actor): Command | null {
  const raw = window.localStorage.getItem(key);
  if (raw === null) return null;
  let command: Command;
  try { command = JSON.parse(raw) as Command; }
  catch { throw new Error('The saved relationship request is unreadable. Restore the original browser storage before continuing.'); }
  const basic = command && command.expectedActorId === actor && typeof command.idempotencyKey === 'string' && command.idempotencyKey.length >= 8 && command.idempotencyKey.length <= 160;
  const fields = command?.action === 'start' ? ['action', 'expectedActorId', 'idempotencyKey']
    : command?.action === 'authorize_execution' ? ['action', 'expectedPreviewRevision', 'objectiveId', 'expectedVersion', 'expectedActorId', 'idempotencyKey']
    : command?.action === 'revoke_execution' ? ['action', 'grantId', 'expectedGrantVersion', 'objectiveId', 'expectedVersion', 'expectedActorId', 'idempotencyKey']
    : command?.action === 'planner_mode' ? ['action', 'mode', 'objectiveId', 'expectedVersion', 'expectedActorId', 'idempotencyKey']
    : command?.action === 'reviewed' || command?.action === 'dismissed' ? ['action', 'objectiveId', 'proposalId', 'expectedVersion', 'expectedActorId', 'idempotencyKey']
      : ['action', 'objectiveId', 'expectedVersion', 'expectedActorId', 'idempotencyKey'];
  if (!basic || !['start', 'check', 'pause', 'resume', 'stop', 'reviewed', 'dismissed', 'planner_mode', 'authorize_execution', 'revoke_execution'].includes(command.action)
    || Object.keys(command).length !== fields.length || Object.keys(command).some(field => !fields.includes(field))
    || (command.action === 'authorize_execution' || command.action === 'revoke_execution') && command.expectedActorId !== 'manager_demo'
    || command.action === 'authorize_execution' && (typeof command.expectedPreviewRevision !== 'string' || !command.expectedPreviewRevision.trim())
    || command.action === 'revoke_execution' && (typeof command.grantId !== 'string' || !command.grantId.trim() || !Number.isSafeInteger(command.expectedGrantVersion) || command.expectedGrantVersion < 1)
    || command.action === 'planner_mode' && !['deterministic', 'model_assisted'].includes(command.mode)
    || command.action !== 'start' && (typeof command.objectiveId !== 'string' || !command.objectiveId || !Number.isInteger(command.expectedVersion) || command.expectedVersion < 1)
    || (command.action === 'reviewed' || command.action === 'dismissed') && (typeof command.proposalId !== 'string' || !command.proposalId)) throw new Error('The saved relationship request is unreadable. Restore the original browser storage before continuing.');
  return command;
}

export function RelationshipAgentPanel({ customerId, actorId, disabled = false, hosted = false }: { customerId: string; actorId: Actor; disabled?: boolean; hosted?: boolean }) {
  return <RelationshipAgentSession key={actorId + ':' + customerId} customerId={customerId} actorId={actorId} disabled={disabled} hosted={hosted} />;
}

function RelationshipAgentSession({ customerId, actorId, disabled, hosted }: { customerId: string; actorId: Actor; disabled: boolean; hosted: boolean }) {
  const [workspace, setWorkspace] = useState<RelationshipObjectiveWorkspace | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recoveringRequest, setRecoveringRequest] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [pending, setPending] = useState<Command | null>(null);
  const [receipt, setReceipt] = useState<RelationshipObjectiveReceipt | null>(null);
  const alive = useRef(false);
  const submitting = useRef(false);
  const read = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const confirmedKey = useRef<string | null>(null);
  const key = storageKey(actorId, customerId);
  const refresh = useCallback(async (explicit = false) => {
    if (!alive.current || submitting.current || document.hidden || read.current && !explicit) return;
    read.current?.abort(); const controller = new AbortController(); read.current = controller;
    const request = ++sequence.current; setLoading(true);
    try {
      const response = await getRelationshipObjective(customerId, controller.signal);
      if (alive.current && request === sequence.current && !controller.signal.aborted) { setWorkspace(response.data); setError(null); }
    } catch (reason) { if (alive.current && request === sequence.current && !controller.signal.aborted) setError(errorMessage(reason)); }
    finally { if (read.current === controller) read.current = null; if (alive.current && request === sequence.current) setLoading(false); }
  }, [customerId]);
  useEffect(() => {
    alive.current = true;
    const restore = () => { try { setPending(readCommand(key, actorId)); setStorageError(null); } catch (reason) { setStorageError(errorMessage(reason)); } };
    restore(); void refresh();
    const visible = () => { if (!document.hidden) { restore(); void refresh(true); } };
    const stored = (event: StorageEvent) => { if (event.key === key || event.key === null) restore(); };
    const timer = window.setInterval(() => { void refresh(); }, 5000);
    document.addEventListener('visibilitychange', visible); window.addEventListener('storage', stored);
    return () => { alive.current = false; sequence.current++; read.current?.abort(); read.current = null; window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); window.removeEventListener('storage', stored); };
  }, [actorId, key, refresh]);

  async function submit(command: Command, recovering: boolean) {
    if (disabled || submitting.current) return;
    try {
      const saved = readCommand(key, actorId);
      if (!recovering && saved) { setPending(saved); setWriteError('A saved request needs recovery before another action.'); return; }
      if (recovering && (!saved || JSON.stringify(saved) !== JSON.stringify(command))) throw new Error('The original saved request is unavailable. Restore browser storage before recovering it.');
      if (!recovering) window.localStorage.setItem(key, JSON.stringify(command));
      setPending(command); setStorageError(null);
    } catch (reason) { setStorageError(errorMessage(reason)); return; }
    submitting.current = true; read.current?.abort(); read.current = null; sequence.current++; setBusy(true); setRecoveringRequest(recovering); setLoading(false); setWriteError(null);
    try {
      const response = await submitRelationshipObjective(customerId, command);
      confirmedKey.current = command.idempotencyKey;
      if (alive.current) { setReceipt(response.data.receipt); setWorkspace(response.data.workspace); setError(null); }
      const saved = readCommand(key, actorId);
      if (saved && JSON.stringify(saved) === JSON.stringify(command)) window.localStorage.removeItem(key);
      if (alive.current) setPending(readCommand(key, actorId));
    } catch (reason) {
      if (!alive.current) return;
      const actorChanged = reason instanceof ApiError && reason.code === 'UNAUTHORIZED';
      if (!recovering && !actorChanged && !isUncertainMutationError(reason)) {
        try { if (JSON.stringify(readCommand(key, actorId)) === JSON.stringify(command)) window.localStorage.removeItem(key); setPending(readCommand(key, actorId)); }
        catch (storageFailure) { setStorageError(errorMessage(storageFailure)); }
      }
      setWriteError(errorMessage(reason));
    } finally { submitting.current = false; if (alive.current) { setBusy(false); void refresh(true); } }
  }
  function revokeExecution(grant: RecoveryDraftGrant) {
    const objective = workspace?.objective;
    const current = [workspace?.execution?.latest, ...(workspace?.execution?.history ?? [])].find(item => item?.grant.id === grant.id)?.grant;
    if (!objective || actorId !== 'manager_demo' || error || pending || storageError || busy || loading || disabled || !current?.canRevoke || current.version !== grant.version || current.objectiveId !== objective.id) return;
    void submit({ action: 'revoke_execution', expectedActorId: actorId, idempotencyKey: createIdempotencyKey('relationship-revoke'), objectiveId: objective.id, expectedVersion: objective.version, grantId: current.id, expectedGrantVersion: current.version }, false);
  }
  function act(action: Exclude<Command['action'], 'revoke_execution'>, mode?: RelationshipPlannerMode) {
    if (!workspace || error || pending || storageError || busy || disabled) return;
    const base = { expectedActorId: actorId, idempotencyKey: createIdempotencyKey('relationship-' + action) };
    const objective = workspace.objective;
    if (action === 'start') { void submit({ ...base, action }, false); return; }
    if (!objective) return;
    const scope = { ...base, objectiveId: objective.id, expectedVersion: objective.version };
    if (action === 'authorize_execution') {
      if (actorId === 'manager_demo' && workspace.execution?.preview) void submit({ ...scope, expectedActorId: actorId, action, expectedPreviewRevision: workspace.execution.preview.revision }, false);
    } else if (action === 'planner_mode') {
      if (mode && actorId === 'manager_demo') void submit({ ...scope, action, mode }, false);
    } else if (action === 'reviewed' || action === 'dismissed') {
      if (workspace.proposal) void submit({ ...scope, action, proposalId: workspace.proposal.id }, false);
    } else void submit({ ...scope, action }, false);
  }
  const objective = workspace?.objective;
  const terminal = objective && ['stopped', 'expired', 'budget_exhausted', 'consent_withdrawn'].includes(objective.state);
  const controlsBlocked = disabled || busy || loading || Boolean(error || pending || storageError);
  const proposal = workspace?.proposal;
  const planner = workspace?.planner;
  const plan = planner?.latestPlan;
  const unconfirmedAttempt = planner && ['reserved', 'counting', 'generating', 'unknown'].includes(planner.status);
  const planningUnconfirmed = planner?.mode === 'model_assisted' && unconfirmedAttempt;
  const reviewable = !planningUnconfirmed && objective?.state === 'review_required' && proposal?.state === 'pending' && proposal.objectiveId === objective.id && proposal.customerId === customerId;
  const brain = workspace?.brain;

  return <section className={styles.panel} aria-label="Relationship agent">
    <header className={styles.heading}><div><h2>Relationship agent</h2><p>Observe purchases and service issues over time, with care suggestions for staff review.</p></div><button type="button" className="button button-secondary" disabled={busy || disabled} onClick={() => void refresh(true)}>{loading ? 'Checking status…' : 'Refresh agent'}</button></header>
    {error && <p className="error-text" role="alert">{error}{workspace ? ' Showing the last verified snapshot; actions need a fresh read.' : ' Agent status is unavailable.'}</p>}
    {writeError && <p className="error-text" role="alert">{writeError}</p>}{storageError && <p className="error-text" role="alert">{storageError}</p>}
    {pending && (busy && !recoveringRequest ? <div className={styles.recovery} role="status"><strong>{pending.action === 'authorize_execution' ? 'Saving draft authorization…' : pending.action === 'revoke_execution' ? 'Saving cancellation…' : 'Saving your request…'}</strong><p>Waiting for the recorded result.</p></div> : <div className={styles.recovery} role="status"><strong>{confirmedKey.current === pending.idempotencyKey ? 'Result confirmed; browser recovery remains.' : 'A saved request needs recovery.'}</strong><p>Recover the original {pending.action === 'authorize_execution' ? 'authorization' : pending.action === 'revoke_execution' ? 'cancellation' : pending.action} request before starting another action.</p><button type="button" className="button button-secondary" disabled={busy || disabled || Boolean(storageError)} onClick={() => void submit(pending, true)}>{busy ? 'Recovering request…' : pending.action === 'authorize_execution' ? 'Recover saved authorization' : pending.action === 'revoke_execution' ? 'Recover saved cancellation' : 'Recover saved request'}</button></div>)}
    {receipt && <p className={styles.receipt} role="status">{receipt.action === 'authorize_execution' ? 'Draft authorization saved.' : receipt.action === 'revoke_execution' ? 'Unused authorization cancelled.' : 'Recorded: ' + receipt.action} · {date(receipt.createdAt)}<small>Receipt {receipt.id}</small></p>}
    {!workspace && !error && <p className="muted-small" role="status">Loading relationship status…</p>}
    {workspace && <>
      {!objective ? <p>No relationship objective has been started.</p> : <><div className={styles.status}><strong>{states[objective.state]}</strong><span>{objective.reason}</span></div><dl className={styles.facts}><div><dt>Last decision</dt><dd>{date(objective.lastEvaluatedAt)}</dd></div><div><dt>Next check</dt><dd>{objective.nextWakeAt ? date(objective.nextWakeAt) : 'None scheduled'}</dd></div><div><dt>Horizon ends</dt><dd>{date(objective.deadlineAt)}</dd></div><div><dt>Checks used</dt><dd>{objective.evaluations} / {objective.maxEvaluations.toLocaleString()}</dd></div></dl></>}
      {objective && brain && objective.lastBrainFingerprint !== brain.fingerprint && <p className="muted-small">Customer or business context changed since the last decision. {terminal ? 'This objective has ended; no further checks are scheduled.' : objective.state === 'paused' ? 'Resume watching to evaluate it.' : planningUnconfirmed ? 'Refresh status to check the saved planning attempt.' : 'Check now to evaluate it.'}</p>}
      <p className={styles.runtime}>{!workspace.runtime.enabled ? planningUnconfirmed ? 'Automatic checks are disabled.' : 'Automatic checks are disabled. Use Check now for an explicit evaluation.' : workspace.runtime.lastWorkerCheckAt ? 'Automatic checks enabled. Last worker check: ' + date(workspace.runtime.lastWorkerCheckAt) : 'Automatic checks enabled; no worker check has been recorded.'}</p>
      {brain?.limits.truncated && <p className="error-text">The source record limit was exceeded. New care suggestions are blocked while this context is incomplete.</p>}
      <div className={styles.actions}>{!objective || terminal ? <button type="button" className="button button-primary" disabled={controlsBlocked || !brain?.customer.profile.consented} onClick={() => act('start')}>Start watching</button> : <><button type="button" className="button button-primary" disabled={controlsBlocked || objective.state === 'paused' || Boolean(planningUnconfirmed)} onClick={() => act('check')}>Check now</button>{objective.state === 'paused' ? <button type="button" className="button button-secondary" disabled={controlsBlocked} onClick={() => act('resume')}>Resume watching</button> : <button type="button" className="button button-secondary" disabled={controlsBlocked} onClick={() => act('pause')}>Pause watching</button>}<button type="button" className="button button-secondary" disabled={controlsBlocked} onClick={() => act('stop')}>Stop watching</button></>}</div>
      {(!objective || terminal) && <p className="muted-small">A new objective lasts 30 days, checks every 15 minutes when automatic checks are enabled, and allows up to 2,880 evaluations.</p>}
      {planner && <div className={styles.plan} aria-label="Current plan">
        <div className={styles.heading}><h3>Current plan</h3><span className="muted-small">{planner.mode === 'model_assisted' ? 'Model assisted' : 'Care rules'}</span></div>
        <p className={styles.note}>{planner.reason}</p>
        {planningUnconfirmed && <p role="status">{planner.status === 'unknown' ? 'Planning result not confirmed.' : 'Planning is in progress.'} Refresh status to check this saved attempt. No new model request is available here.</p>}
        {planner.mode === 'deterministic' && unconfirmedAttempt && <p role="status">The previous planning result is not confirmed. Care rules are active; no model retry will be requested.</p>}
        {plan ? <><p className="eyebrow">{planningUnconfirmed || planner.mode === 'deterministic' ? 'PREVIOUS CONFIRMED PLAN' : 'SAVED MODEL SELECTION'} · REVISION {plan.revision}</p><p>{plan.summary}</p>{plan.steps[0] && <p><strong>Next step</strong> · {plan.steps[0].label} · {plan.steps[0].status}</p>}<p className={styles.note}>Suggested by model · saved {date(plan.createdAt)}</p><p><strong>Policy check · {plan.policy.status === 'allowed' ? 'Allowed for staff review' : plan.policy.status === 'waiting' ? 'Waiting' : 'Blocked'}</strong> · {plan.policy.reason}</p>{plan.applicability === 'stale' && <p className="error-text">This plan’s context is no longer current. The saved care suggestion has its own source and permission checks.</p>}<details><summary>Plan steps and evidence</summary><ol>{plan.steps.map((step, index) => <li key={index}>{step.label} · {step.status}</li>)}</ol><p>Next check: {plan.nextWakeAt ? date(plan.nextWakeAt) : 'None scheduled'}</p><ul>{plan.evidence.map(item => <li key={item.ref}>{item.kind} · {item.sourceId}<small>Revision {item.revision} · observed {date(item.observedAt)}</small></li>)}</ul><p className="muted-small">Plan {plan.id}{plan.supersedesId && ' · supersedes ' + plan.supersedesId}</p></details></> : <p>{planner.mode === 'deterministic' ? 'Next steps are selected by care rules.' : 'No confirmed model plan yet.'}</p>}
        {plan?.retrieval && <RelationshipRetrievalView retrieval={plan.retrieval} saved />}
        <dl className={styles.facts}><div><dt>Model turns remaining</dt><dd>{Math.max(0, planner.budget.maxTurns - planner.budget.turnsUsed)} / {planner.budget.maxTurns}</dd></div><div><dt>Tokens available</dt><dd>{Math.max(0, planner.budget.maxTokens - planner.budget.inputTokensKnown - planner.budget.outputTokensKnown - planner.budget.tokensReserved).toLocaleString()} / {planner.budget.maxTokens.toLocaleString()}</dd></div><div><dt>Known token use · reserved</dt><dd>{(planner.budget.inputTokensKnown + planner.budget.outputTokensKnown).toLocaleString()} · {planner.budget.tokensReserved.toLocaleString()}</dd></div><div><dt>Estimated cost · reserved</dt><dd>${(planner.budget.estimatedCostKnownMicros / 1_000_000).toFixed(4)} · ${(planner.budget.estimatedCostReservedMicros / 1_000_000).toFixed(4)} / ${(planner.budget.maxEstimatedCostMicros / 1_000_000).toFixed(2)} ceiling</dd></div></dl>
        <details><summary>Planning limits and attempt details</summary><p>Read and propose only. Up to {planner.budget.maxTurns} turns, {planner.budget.maxInputTokensPerTurn.toLocaleString()} input and {planner.budget.maxOutputTokensPerTurn} output tokens per turn. Cost is an estimate, not a bill.</p><p>Count requests {planner.budget.countRequestsUsed} · generation requests {planner.budget.generationRequestsUsed} · rate card {planner.budget.rateCardVersion}</p>{planner.latestAttempt && <p>Attempt {planner.latestAttempt.id} · {planner.latestAttempt.status}<br />Updated {date(planner.latestAttempt.updatedAt)}{planner.latestAttempt.errorCode && ' · ' + planner.latestAttempt.errorCode}</p>}</details>
        {actorId === 'manager_demo' && objective && !terminal && <div className={styles.actions}>{planner.mode === 'model_assisted' ? <button type="button" className="button button-secondary" disabled={controlsBlocked} onClick={() => act('planner_mode', 'deterministic')}>Use care rules</button> : <button type="button" className="button button-secondary" disabled={controlsBlocked || !planner.enabled || objective.state === 'paused' || Boolean(planningUnconfirmed)} onClick={() => act('planner_mode', 'model_assisted')}>Enable model planning</button>}<span className="muted-small">Changing mode preserves consumed and reserved budget. It does not call the model.</span></div>}
      </div>}
      {proposal && <div className={styles.proposal} aria-label="Care suggestion"><div className="eyebrow">CARE SUGGESTION · {proposal.state}</div><h3>{proposal.title}</h3>{planner && <p className={styles.note}>{plan?.proposalId === proposal.id ? 'Model-selected care suggestion' : 'Selected by care rules'}</p>}<p>{proposal.rationale}</p><p className={styles.note}>Review records your decision only. It does not send a message, approve a discount, or change an order.</p>{proposal.state === 'pending' && !reviewable && <p className="muted-small">Current evidence or objective state does not allow review. Check the agent’s latest status.</p>}<div className={styles.actions}><button type="button" className="button button-secondary" disabled={controlsBlocked || !reviewable} onClick={() => act('reviewed')}>Mark reviewed</button><button type="button" className="button button-secondary" disabled={controlsBlocked || !reviewable} onClick={() => act('dismissed')}>Dismiss suggestion</button>{proposal.kind === 'fulfillment_review' && <Link className="inline-link" href={'/operator?caseId=' + encodeURIComponent(proposal.source.id)}>Open fulfillment case →</Link>}{proposal.kind === 'delivery_recovery_review' && <Link className="inline-link" href="/workflows#shipment-recovery-cases">Open recovery workspace →</Link>}</div><details><summary>Suggestion evidence</summary><p>Source {proposal.source.kind} · {proposal.source.id} · revision {proposal.source.revision}</p><p>Purchases: {proposal.evidence.purchaseIds.join(', ') || 'None'}<br />Issues: {proposal.evidence.issueIds.join(', ') || 'None'}<br />Approved procedures: {proposal.evidence.procedureIds.join(', ') || 'None'}</p></details></div>}
      {workspace.execution && (proposal?.kind === 'delivery_recovery_review' && proposal.state === 'pending' || workspace.execution.latest || workspace.execution.history.length > 0) && <RelationshipExecutionPanel execution={workspace.execution} objective={objective ?? null} proposal={proposal ?? null} actorId={actorId} allowStorefrontLink={!hosted} disabled={controlsBlocked} onAuthorize={() => act('authorize_execution')} onRevoke={revokeExecution} />}
      {brain && <details className={styles.brain}><summary>Customer and business context</summary><p className="muted-small">Canonical snapshot {date(brain.asOf)}. Customer-private memory grants are separate from this staff view.</p><dl className={styles.facts}><div><dt>Routine / preferences</dt><dd>{(brain.customer.profile.beauty?.routineInterests ?? brain.customer.profile.preferredStyles).join(', ') || 'None'}</dd></div><div><dt>Product preferences</dt><dd>{(brain.customer.profile.beauty?.productPreferences ?? brain.customer.profile.preferredColors).join(', ') || 'None'}</dd></div><div><dt>Contact preference</dt><dd>{brain.customer.messagePreference}</dd></div><div><dt>Customer permission</dt><dd>{brain.customer.profile.consented ? 'Active' : 'Withdrawn'}</dd></div><div><dt>Profile updated</dt><dd>{date(brain.customer.updatedAt)} · {brain.customer.source}</dd></div><div><dt>Source revisions</dt><dd>Profile {brain.customer.profileRevision}{brain.customer.brainRevision !== null && <> · customer agent {brain.customer.brainRevision}</>}</dd></div></dl><h3>Purchases</h3>{brain.purchases.length ? <ul>{brain.purchases.map(purchase => <li key={purchase.id}><strong>{purchase.productName}</strong> · {date(purchase.purchasedAt)} · {purchase.source}<small>Order {purchase.id}</small></li>)}</ul> : <p>No purchases in the current evidence window.</p>}<h3>Service issues</h3>{brain.issues.length ? <ul>{brain.issues.map(issue => <li key={issue.id}>{issue.kind} · {issue.state} · {date(issue.createdAt)}<small>{issue.id} · revision {issue.revision}</small></li>)}</ul> : <p>No service issues in the current evidence window.</p>}<h3>Approved business procedures</h3>{brain.business.procedures.length ? <ul>{brain.business.procedures.map(procedure => <li key={procedure.id}>{procedure.code} · revision {procedure.revision}<small>Maximum ${(procedure.maxOrderValueCents / 100).toFixed(2)} · customer consent {procedure.requiresCustomerConsent ? 'required' : 'not required by this procedure'} · approved by {procedure.approvedBy}</small></li>)}</ul> : <p>No approved procedures in this evidence window.</p>}<h3>Workflow policy</h3><ul>{brain.business.workflows.map(workflow => <li key={workflow.id}>{workflow.id} · {workflow.enabled ? 'Enabled' : 'Paused'} · revision {workflow.revision}</li>)}</ul><p className="muted-small">{workspace.execution && (workspace.execution.enabled || workspace.execution.latest) ? 'The agent can prepare one internal recovery draft only under a saved Manager authorization. Offer approval and customer purchase consent stay separate.' : 'Read and propose only.'} {planner ? 'This agent has made ' + (objective?.modelCalls ?? 0) + ' generation requests' : 'This observer makes ' + (objective?.modelCalls ?? 0) + ' model calls'} and performs {objective?.externalActions ?? 0} external actions. Each source list is bounded at 20 records; decisions use the saved evidence fingerprint.</p></details>}
      {brain?.retrieval && <RelationshipRetrievalView retrieval={brain.retrieval} />}
      {workspace.history.length > 0 && <details className={styles.history}><summary>Care suggestion history · latest {workspace.history.length}</summary><ul>{workspace.history.map(item => <li key={item.id}><strong>{item.title}</strong> · {item.state}<small>Created {date(item.createdAt)}{item.decidedAt && ' · decision ' + date(item.decidedAt)}</small></li>)}</ul></details>}
    </>}
  </section>;
}
