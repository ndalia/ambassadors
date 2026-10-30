'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { WorkflowId, WorkflowProposal, WorkflowProposalDecision, WorkflowWorkspace } from '@/contracts';
import { errorMessage, keepWorkflowProposalPaused } from '@/lib/api-client';
import { isWorkflowProposalDecision, workflowProposalDecisionKey } from '@/lib/client/workflow-proposal-decisions';
import styles from './WorkflowProposalReviews.module.css';

function matchesProposal(decision: WorkflowProposalDecision, proposal: WorkflowProposal) {
  return decision.proposalId === proposal.id && decision.workflowId === proposal.workflowId && decision.expectedRevision === proposal.expectedRevision;
}
const workflowNames: Record<WorkflowId, string> = { purchase_confirmation: 'Order confirmation', personalized_followup: 'Personalized follow-up' };

export function WorkflowProposalReviews({ workspace, canApply, saving, onApply, onRefresh }: {
  workspace: WorkflowWorkspace;
  canApply: boolean;
  saving: WorkflowId | null;
  onApply: (id: WorkflowId, revision: number, enabled: boolean) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [confirmed, setConfirmed] = useState<WorkflowProposalDecision[]>([]);
  const [attempts, setAttempts] = useState<Record<string, { busy: boolean; error: string | null }>>({});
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
  const proposals = workspace.proposals.filter(proposal => !receipts.some(receipt => matchesProposal(receipt, proposal)));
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

  return <section className={'workflow-proposals ' + styles.panel}>
    <div className="section-heading"><div><div className="eyebrow">ORGANIZATION · MANAGER REVIEW</div><h2>Proposed improvements</h2></div>{!canApply && <span className="muted-small">Manager review required to apply or keep paused</span>}</div>
    <p className={styles.scope}>These suggestions cover the organization, independent of the selected customer. Evidence compares historical purchases in the last 24 hours with customers whose current preferences permit this workflow. These are separate cohorts, not a send-ready audience or measured workflow performance; contact readiness and delivery are not established.</p>
    {workspace.proposalDecisions && <p className={styles.scope}>Keep paused records a review and hides the suggestion for that exact revision. It changes no workflow or job and sends no messages. You can still explicitly activate the workflow in its rule above. Retrying uses the same revision key.</p>}
    {!workspace.proposalDecisions && <p className={styles.scope}>Saved proposal reviews are unavailable from this server.</p>}
    {proposals.length ? <div className="workflow-proposal-grid">{proposals.map(proposal => {
      const attempt = attempts[proposal.id];
      return <article key={proposal.id}><h3>{proposal.title}</h3><p>{proposal.rationale}</p><div className="workflow-evidence">{proposal.evidence.map(evidence => <div key={evidence.label}><strong>{evidence.count}</strong><span>{evidence.label}</span></div>)}</div>
        {canApply && <div className={styles.actions}><button className="button button-primary" type="button" disabled={Boolean(saving) || attempt?.busy} onClick={() => void onApply(proposal.workflowId, proposal.expectedRevision, proposal.enabled)}>{saving === proposal.workflowId ? 'Applying…' : 'Apply proposed change'}<ArrowRight size={14} /></button>
          {workspace.proposalDecisions && <button className="button button-secondary" type="button" disabled={Boolean(saving) || attempt?.busy} onClick={() => void keepPaused(proposal)}>{attempt?.busy ? 'Recording review…' : attempt?.error ? `Retry keep paused for revision ${proposal.expectedRevision}` : `Keep paused for revision ${proposal.expectedRevision}`}</button>}
        </div>}
        {attempt?.error && <p className="error-banner" role="alert">Review is unconfirmed. {attempt.error} Retry this exact revision with the same key, or refresh saved reviews to check the canonical receipt.</p>}
      </article>;
    })}</div> : <p className="workflow-empty">No changes are proposed from the current activity.</p>}
    {workspace.proposalDecisions && <div className={styles.history}><div className={styles.historyHeading}><h3>Saved review receipts</h3><button className="button button-secondary" type="button" onClick={() => void onRefresh()}>Refresh saved reviews</button></div>
      <p>Up to 20 immutable decisions. Each receipt describes the reviewed revision and its saved evidence, not the current workflow rule.</p>
      {history.length ? <ol className={styles.receipts}>{history.map(receipt => <li key={receipt.id}><strong>{workflowNames[receipt.workflowId]} · kept paused for revision {receipt.expectedRevision}</strong><dl>
        <div><dt>Scope</dt><dd>Organization · Manager</dd></div><div><dt>Saved</dt><dd><time dateTime={receipt.createdAt}>{new Date(receipt.createdAt).toLocaleString()}</time></dd></div><div><dt>Evidence as of</dt><dd><time dateTime={receipt.evidence.asOf}>{new Date(receipt.evidence.asOf).toLocaleString()}</time></dd></div><div><dt>Historical purchases · 24 hours</dt><dd>{receipt.evidence.completedPurchases}</dd></div><div><dt>Current preferences at review · permitting customers</dt><dd>{receipt.evidence.permittingCustomers}</dd></div><div><dt>Receipt</dt><dd>{receipt.id}</dd></div>
      </dl></li>)}</ol> : <p>No saved review decisions.</p>}
    </div>}
  </section>;
}
