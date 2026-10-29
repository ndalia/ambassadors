'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Bell, MessageCircle, Pause, Play } from 'lucide-react';
import { PageTitle } from '@/components/PageTitle';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { createIdempotencyKey, errorMessage, getWorkflowWorkspace, updateWorkflowDefinition } from '@/lib/api-client';
import type { WorkflowId, WorkflowWorkspace } from '@/contracts';

export default function WorkflowsPage() {
  const { persona, workspaceRole } = useDemoSession();
  const [workspace, setWorkspace] = useState<WorkflowWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<WorkflowId | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());
  const canApply = workspaceRole === 'manager';
  const refresh = useCallback(async () => {
    if (!persona) return;
    try { setWorkspace((await getWorkflowWorkspace()).data); setError(null); }
    catch (reason) { setError(errorMessage(reason)); }
  }, [persona]);
  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => { if (!document.hidden && !saving) void refresh(); }, 5000);
    return () => window.clearInterval(interval);
  }, [refresh, saving]);

  async function apply(id: WorkflowId, expectedRevision: number, enabled: boolean) {
    if (!canApply || saving) return;
    const scope = id + '-v' + expectedRevision + '-' + enabled;
    let idempotencyKey = keys.current.get(scope);
    if (!idempotencyKey) { idempotencyKey = createIdempotencyKey('workflow'); keys.current.set(scope, idempotencyKey); }
    setSaving(id); setError(null); setNotice(null);
    try {
      const result = await updateWorkflowDefinition(id, { expectedRevision, enabled, idempotencyKey });
      setWorkspace((current) => current ? { ...current, workflows: current.workflows.map((workflow) => workflow.id === id ? result.data : workflow) } : current);
      setNotice(result.data.name + (result.data.enabled ? ' is active.' : ' is paused.'));
      await refresh();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setSaving(null); }
  }

  return <>
    <PageTitle eyebrow="WORKFLOWS" title="Define what happens next." description="Improve customer follow-through from real activity. Review each trigger, contact policy, and proposed change before applying it." />
    {error && <div className="error-banner" role="alert">{error}</div>}{notice && <div className="workflow-notice" role="status">{notice}</div>}
    {!workspace ? <p className="loading-state" role="status">Loading workflow rules and activity…</p> : <>
      <div className="workflow-workspace"><section className="workflow-definitions" aria-label="Workflow definitions">{workspace.workflows.map((workflow) => <article className="workflow-definition" key={workflow.id}><div className="workflow-definition-heading"><div className="workflow-action-icon">{workflow.id === 'purchase_confirmation' ? <Bell size={21} /> : <MessageCircle size={21} />}</div><div><h2>{workflow.name}</h2><p>{workflow.description}</p></div><span className={'workflow-state ' + (workflow.enabled ? 'active' : 'paused')}>{workflow.enabled ? 'Active' : 'Paused'}</span></div>
        <div className="workflow-rule"><div><span>WHEN</span><strong>A purchase completes</strong></div><ArrowRight size={17} /><div><span>THEN</span><strong>{workflow.id === 'purchase_confirmation' ? 'Send an order confirmation' : 'Prepare a personalized follow-up'}</strong></div></div>
        <div className="workflow-policy"><strong>Contact policy</strong><p>{workflow.contactPolicy === 'proactive_only' ? 'Only customers who opted into recommendations and updates.' : 'Customers who allow order updates or recommendations. Customers who choose no messages are excluded.'}</p></div>
        <div className="workflow-definition-footer"><span>Revision {workflow.revision} · updated {new Date(workflow.updatedAt).toLocaleDateString()}</span>{canApply ? <button className="button button-secondary" type="button" disabled={Boolean(saving)} onClick={() => void apply(workflow.id, workflow.revision, !workflow.enabled)}>{workflow.enabled ? <Pause size={13} /> : <Play size={13} />}{saving === workflow.id ? 'Applying…' : workflow.enabled ? 'Pause workflow' : 'Activate workflow'}</button> : <span>Manager role applies changes</span>}</div>
      </article>)}</section>
        <aside className="workflow-activity"><div className="eyebrow">LAST {workspace.signals.periodHours} HOURS</div><h2>Recorded activity</h2><dl><div><dt>Completed purchases</dt><dd>{workspace.signals.completedPurchases}</dd></div><div><dt>Confirmations accepted</dt><dd>{workspace.signals.confirmationsAccepted}</dd></div><div><dt>Follow-ups accepted</dt><dd>{workspace.signals.followupsAccepted}</dd></div><div><dt>Failed messages</dt><dd>{workspace.signals.failedDeliveries}</dd></div></dl><div className="workflow-contact-counts"><strong>Customer preferences</strong><div><span>Recommendations and updates</span><b>{workspace.signals.proactiveCustomers}</b></div><div><span>Order updates only</span><b>{workspace.signals.transactionalCustomers}</b></div><div><span>No messages</span><b>{workspace.signals.optedOutCustomers}</b></div></div><p>Message acceptance is recorded from the provider. It does not confirm delivery or reading.</p></aside>
      </div>
      <section className="workflow-proposals"><div className="section-heading"><div><div className="eyebrow">EVIDENCE-BASED CHANGES</div><h2>Proposed improvements</h2></div>{!canApply && <span className="muted-small">Manager review required to apply</span>}</div>{workspace.proposals.length ? <div className="workflow-proposal-grid">{workspace.proposals.map((proposal) => <article key={proposal.id}><h3>{proposal.title}</h3><p>{proposal.rationale}</p><div className="workflow-evidence">{proposal.evidence.map((evidence) => <div key={evidence.label}><strong>{evidence.count}</strong><span>{evidence.label}</span></div>)}</div>{canApply && <button className="button button-primary" type="button" disabled={Boolean(saving)} onClick={() => void apply(proposal.workflowId, proposal.expectedRevision, proposal.enabled)}>{saving === proposal.workflowId ? 'Applying…' : 'Apply proposed change'}<ArrowRight size={14} /></button>}</article>)}</div> : <p className="workflow-empty">No changes are proposed from the current activity.</p>}</section>
    </>}
  </>;
}
