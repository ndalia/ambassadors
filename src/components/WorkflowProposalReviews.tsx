'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { WorkflowId, WorkflowProposal, WorkflowProposalDecision, WorkflowProposalActivation, WorkflowProposalActivationCommand, WorkflowWorkspace } from '@/contracts';
import { activateWorkflowProposal, getWorkflowProposalActivationOutcome, errorMessage, keepWorkflowProposalPaused } from '@/lib/api-client';
import { isWorkflowProposalDecision, workflowProposalDecisionKey } from '@/lib/client/workflow-proposal-decisions';
import { beginWorkflowActivation, finishWorkflowActivation, readWorkflowActivations, type PendingWorkflowActivation } from '@/lib/client/workflow-proposal-activation-journal';
import { isWorkflowProposalActivation, isWorkflowProposalActivationCommand } from '@/lib/client/workflow-proposal-activations';
import styles from './WorkflowProposalReviews.module.css';

function matchesProposal(decision: WorkflowProposalDecision, proposal: WorkflowProposal) {
  return decision.proposalId === proposal.id && decision.workflowId === proposal.workflowId && decision.expectedRevision === proposal.expectedRevision;
}
const workflowNames: Record<WorkflowId, string> = { purchase_confirmation: 'Order confirmation', personalized_followup: 'Personalized follow-up' };

export function WorkflowProposalReviews({ workspace, canApply, saving, onRefresh }: {
  workspace: WorkflowWorkspace;
  canApply: boolean;
  saving: WorkflowId | null;
  onRefresh: () => Promise<void>;
}) {
  const [confirmed, setConfirmed] = useState<WorkflowProposalDecision[]>([]);
  const [attempts, setAttempts] = useState<Record<string, { busy: boolean; error: string | null }>>({});
  const [pending, setPending] = useState<PendingWorkflowActivation[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [activationAttempts, setActivationAttempts] = useState<Record<string, { posting?: boolean; checking?: boolean; error?: string | null }>>({});
  const [commands, setCommands] = useState<WorkflowProposalActivationCommand[]>([]);
  const [activationReceipts, setActivationReceipts] = useState<WorkflowProposalActivation[]>([]);
  const verifiedCommands = useRef(new Map<string, WorkflowProposalActivationCommand>());
  const activationInFlight = useRef(new Set<string>());
  const mounted = useRef(true);
  const inFlight = useRef(new Set<string>());
  const canonical = [...(workspace.proposalDecisions?.matching ?? []), ...(workspace.proposalDecisions?.history ?? [])].filter(isWorkflowProposalDecision);
  const receipts = Array.from(new Map([...confirmed, ...canonical].map(receipt => [receipt.id, receipt])).values());
  const receiptsRef = useRef(receipts);
  receiptsRef.current = receipts;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const saved = [...(workspace.proposalDecisions?.matching ?? []), ...(workspace.proposalDecisions?.history ?? [])].filter(isWorkflowProposalDecision);
    if (!saved.length) return;
    setConfirmed(current => {
      const additions = saved.filter(receipt => !current.some(item => item.id === receipt.id));
      return additions.length ? [...current, ...additions] : current;
    });
  }, [workspace.proposalDecisions]);
  useEffect(() => {
    try { setPending(readWorkflowActivations()); setStorageReady(true); setStorageError(null); }
    catch (reason) { setStorageError(errorMessage(reason)); setStorageReady(false); }
  }, []);
  useEffect(() => {
    const saved = [...(workspace.proposalActivations?.matching ?? []), ...(workspace.proposalActivations?.history ?? [])].filter(isWorkflowProposalActivation);
    setActivationReceipts(current => {
      const additions = saved.filter(receipt => !current.some(item => item.id === receipt.id));
      return additions.length ? [...current, ...additions] : current;
    });
  }, [workspace.proposalActivations]);
  const activations = Array.from(new Map([...activationReceipts, ...(workspace.proposalActivations?.matching ?? []), ...(workspace.proposalActivations?.history ?? [])].filter(isWorkflowProposalActivation).map(receipt => [receipt.id, receipt])).values());
  const proposals = workspace.proposals.filter(proposal => !receipts.some(receipt => matchesProposal(receipt, proposal)) && !activations.some(receipt => receipt.proposalId === proposal.id && receipt.workflowId === proposal.workflowId && receipt.expectedRevision === proposal.expectedRevision));
  const activationHistory = [...activations].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 20);
  const history = [...receipts].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 20);

  async function keepPaused(proposal: WorkflowProposal) {
    if (!canApply || !workspace.proposalDecisions || inFlight.current.has(proposal.id)) return;
    inFlight.current.add(proposal.id);
    setAttempts(current => ({ ...current, [proposal.id]: { busy: true, error: null } }));
    try {
      const result = await keepWorkflowProposalPaused(proposal.workflowId, { expectedRevision: proposal.expectedRevision, idempotencyKey: workflowProposalDecisionKey(proposal.workflowId, proposal.expectedRevision) });
      if (!isWorkflowProposalDecision(result.data) || !matchesProposal(result.data, proposal)) throw new Error('The returned decision receipt could not be verified.');
      if (!mounted.current) return;
      setConfirmed(current => current.some(item => item.id === result.data.id) ? current : [...current, result.data]);
      await onRefresh();
    } catch (reason) {
      if (mounted.current && !receiptsRef.current.some(receipt => matchesProposal(receipt, proposal))) {
        setAttempts(current => ({ ...current, [proposal.id]: { busy: false, error: errorMessage(reason) } }));
      }
    } finally {
      inFlight.current.delete(proposal.id);
      if (mounted.current) setAttempts(current => current[proposal.id]?.error ? current : { ...current, [proposal.id]: { busy: false, error: null } });
    }
  }

  async function recoverActivation(entry: PendingWorkflowActivation, action: 'post' | 'get') {
    if (action === 'post' && (!canApply || !workspace.proposalActivations || verifiedCommands.current.has(entry.idempotencyKey))) return;
    const request = entry.idempotencyKey + ':' + action;
    if (activationInFlight.current.has(request)) return;
    activationInFlight.current.add(request);
    const busy = action === 'post' ? 'posting' : 'checking';
    setActivationAttempts(current => ({ ...current, [entry.idempotencyKey]: { ...current[entry.idempotencyKey], [busy]: true, error: null } }));
    try {
      let command: unknown;
      if (action === 'post') {
        const saved = readWorkflowActivations().find(item => item.workflowId === entry.workflowId && item.expectedRevision === entry.expectedRevision && item.idempotencyKey === entry.idempotencyKey);
        if (!saved) throw new Error('The saved activation request is unavailable. Reload saved requests before trying again.');
        command = (await activateWorkflowProposal(entry.workflowId, { expectedRevision: entry.expectedRevision, idempotencyKey: entry.idempotencyKey })).data;
      } else {
        command = (await getWorkflowProposalActivationOutcome(entry.workflowId, { expectedRevision: entry.expectedRevision, idempotencyKey: entry.idempotencyKey })).data.command;
      }
      if (!isWorkflowProposalActivationCommand(command, entry)) throw new Error('No verified result is available for this activation request.');
      if (!mounted.current) return;
      const verified = verifiedCommands.current.get(entry.idempotencyKey) ?? command;
      verifiedCommands.current.set(entry.idempotencyKey, verified);
      setCommands(current => current.some(item => item.idempotencyKey === verified.idempotencyKey) ? current : [...current, verified]);
      if (verified.status === 'activated') setActivationReceipts(current => current.some(item => item.id === verified.activation.id) ? current : [...current, verified.activation]);
      try {
        finishWorkflowActivation(entry);
        setPending(readWorkflowActivations()); setStorageReady(true); setStorageError(null);
      } catch (reason) { setStorageReady(false); setStorageError(errorMessage(reason)); }
      await onRefresh();
    } catch (reason) {
      if (mounted.current && !verifiedCommands.current.has(entry.idempotencyKey)) setActivationAttempts(current => ({ ...current, [entry.idempotencyKey]: { ...current[entry.idempotencyKey], error: errorMessage(reason) } }));
    } finally {
      activationInFlight.current.delete(request);
      if (mounted.current) setActivationAttempts(current => ({ ...current, [entry.idempotencyKey]: { ...current[entry.idempotencyKey], [busy]: false } }));
    }
  }

  function startActivation(proposal: WorkflowProposal) {
    if (!canApply || !workspace.proposalActivations || !storageReady) return;
    try {
      const entry = beginWorkflowActivation(proposal.workflowId, proposal.expectedRevision);
      setPending(readWorkflowActivations()); setStorageError(null);
      void recoverActivation(entry, 'post');
    } catch (reason) { setStorageError(errorMessage(reason)); }
  }

  return <section className={'workflow-proposals ' + styles.panel}>
    <div className="section-heading"><div><div className="eyebrow">ORGANIZATION · MANAGER REVIEW</div><h2>Proposed improvements</h2></div>{!canApply && <span className="muted-small">Manager review required to apply or keep paused</span>}</div>
    <p className={styles.scope}>These suggestions apply across the organization, regardless of the selected customer. Evidence counts recent purchases and, separately, current consent and messaging preferences. These counts do not measure delivery or conversion.</p>
    {workspace.proposalDecisions && <p className={styles.scope}>Keep paused hides this suggestion for this revision. Your workflow and queued jobs stay as they are. You can still activate the workflow above.</p>}
    {!workspace.proposalDecisions && <p className={styles.scope}>Saved proposal reviews are unavailable from this server.</p>}
    {workspace.proposalActivations ? <p className={styles.scope}>Apply proposed change enables this organization-wide rule. Existing queued work can use the current rule after authorization. This action itself queues no work and sends no messages.</p> : <p className={styles.scope}>Applying suggestions is unavailable from this server. You can still activate a workflow in its rule above.</p>}
    {storageError && <p className="error-banner" role="alert">{storageError}</p>}
    {pending.length > 0 && <div className={styles.recovery} aria-label="Saved activation requests"><h3>Saved activation requests</h3><p>An activation may have been saved. Check its result before starting another activation for the same revision.</p><ul>{pending.map(entry => {
      const attempt = activationAttempts[entry.idempotencyKey];
      const verified = verifiedCommands.current.get(entry.idempotencyKey);
      return <li key={entry.idempotencyKey}><strong>{workflowNames[entry.workflowId]} · revision {entry.expectedRevision}</strong>
        <p role="status">{verified ? 'The result is confirmed. Browser recovery still needs to finish.' : 'Activation is unconfirmed.'}</p>
        {attempt?.error && <p className="error-banner" role="alert">{attempt.error}</p>}
        <div className={styles.actions}><button className="button button-secondary" type="button" disabled={attempt?.checking} onClick={() => void recoverActivation(entry, 'get')}>{attempt?.checking ? 'Checking…' : 'Check saved result'}</button>
          {canApply && <button className="button button-secondary" type="button" disabled={attempt?.posting || Boolean(verified) || !workspace.proposalActivations} onClick={() => void recoverActivation(entry, 'post')}>{attempt?.posting ? 'Applying…' : 'Retry activation'}</button>}</div>
      </li>;
    })}</ul></div>}
    {commands.filter(command => command.status === 'not_applied').slice(-20).map(command => <p role="status" key={command.id}>Activation request for {workflowNames[command.workflowId]} revision {command.expectedRevision} was not applied. {command.reasonCode === 'RULE_CHANGED' ? 'The workflow rule changed.' : command.reasonCode === 'KEPT_PAUSED' ? 'This suggestion was kept paused.' : 'Current evidence does not support activation.'} Review the workflow rules above before starting another activation.</p>)}
    {proposals.length ? <div className="workflow-proposal-grid">{proposals.map(proposal => {
      const attempt = attempts[proposal.id];
      return <article key={proposal.id}><h3>{proposal.title}</h3><p>{proposal.rationale}</p><div className="workflow-evidence">{proposal.evidence.map(evidence => <div key={evidence.label}><strong>{evidence.count}</strong><span>{evidence.label}</span></div>)}</div>
        {canApply && <div className={styles.actions}>{workspace.proposalActivations && <button className="button button-primary" type="button" disabled={Boolean(saving) || attempt?.busy || !storageReady || pending.some(entry => entry.workflowId === proposal.workflowId && entry.expectedRevision === proposal.expectedRevision)} onClick={() => startActivation(proposal)}>Apply proposed change<ArrowRight size={14} /></button>}
          {workspace.proposalDecisions && <button className="button button-secondary" type="button" disabled={Boolean(saving) || attempt?.busy} onClick={() => void keepPaused(proposal)}>{attempt?.busy ? 'Recording review…' : attempt?.error ? `Retry keep paused for revision ${proposal.expectedRevision}` : `Keep paused for revision ${proposal.expectedRevision}`}</button>}
        </div>}
        {attempt?.error && <p className="error-banner" role="alert">Review is unconfirmed. {attempt.error} Try again or refresh saved reviews to recover the saved result.</p>}
      </article>;
    })}</div> : <p className="workflow-empty">No changes are proposed from the current activity.</p>}
    {workspace.proposalDecisions && <div className={styles.history}><div className={styles.historyHeading}><h3>Saved review receipts</h3><button className="button button-secondary" type="button" onClick={() => void onRefresh()}>Refresh saved reviews</button></div>
      <p>Latest 20 saved review receipts. Evidence reflects the time of each review. Current settings are shown in the workflow rules above.</p>
      {history.length ? <ol className={styles.receipts}>{history.map(receipt => <li key={receipt.id}><strong>{workflowNames[receipt.workflowId]} · kept paused for revision {receipt.expectedRevision}</strong><dl>
        <div><dt>Scope</dt><dd>Organization · Manager</dd></div><div><dt>Saved</dt><dd><time dateTime={receipt.createdAt}>{new Date(receipt.createdAt).toLocaleString()}</time></dd></div><div><dt>Evidence as of</dt><dd><time dateTime={receipt.evidence.asOf}>{new Date(receipt.evidence.asOf).toLocaleString()}</time></dd></div><div><dt>Historical purchases · 24 hours</dt><dd>{receipt.evidence.completedPurchases}</dd></div><div><dt>Current preferences at review · permitting customers</dt><dd>{receipt.evidence.permittingCustomers}</dd></div><div><dt>Receipt</dt><dd>{receipt.id}</dd></div>
      </dl></li>)}</ol> : <p>No saved review decisions.</p>}
    </div>}
    {workspace.proposalActivations && <div className={styles.history}><h3>Saved activation receipts</h3><p>Latest 20 saved activations. Evidence reflects the time of activation. Current settings are shown in the workflow rules above.</p>
      {activationHistory.length ? <ol className={styles.receipts}>{activationHistory.map(receipt => <li key={receipt.id}><strong>{workflowNames[receipt.workflowId]} · activated</strong><dl>
        <div><dt>Rule change</dt><dd>Paused revision {receipt.before.revision} → Active revision {receipt.after.revision}</dd></div><div><dt>Scope</dt><dd>Organization · Manager</dd></div><div><dt>Saved</dt><dd><time dateTime={receipt.createdAt}>{new Date(receipt.createdAt).toLocaleString()}</time></dd></div><div><dt>Evidence as of</dt><dd><time dateTime={receipt.evidence.asOf}>{new Date(receipt.evidence.asOf).toLocaleString()}</time></dd></div><div><dt>Historical purchases · 24 hours</dt><dd>{receipt.evidence.completedPurchases}</dd></div><div><dt>Current preferences at activation · permitting customers</dt><dd>{receipt.evidence.permittingCustomers}</dd></div><div><dt>Receipt</dt><dd>{receipt.id}</dd></div>
      </dl></li>)}</ol> : <p>No saved activations.</p>}
    </div>}
  </section>;
}
