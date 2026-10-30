'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, RotateCcw, X } from 'lucide-react';
import { useDemoSession } from './DemoSessionProvider';
import { cancelWorkflowJob, createIdempotencyKey, errorMessage, getWorkflowJob, getWorkflowJobs, retryWorkflowJob } from '../lib/api-client';
import { workflowName, workflowStateLabel } from '../lib/client/workflow-jobs';
import type { WorkflowJob, WorkflowJobDetail } from '../contracts';
import styles from './WorkflowRunInspector.module.css';

type Action = 'retry' | 'cancel';
export function WorkflowRunDetails({ detail, customerName, isManager, busy, onAction }: { detail: WorkflowJobDetail; customerName: string; isManager: boolean; busy: boolean; onAction: (action: Action) => void }) {
  const { job } = detail;
  const events = detail.events.slice().sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp) || left.id.localeCompare(right.id));
  return <div className={styles.detail}>
    <div className={styles.detailState}><span className={`${styles.state} ${styles[job.state] ?? ''}`}>{workflowStateLabel(job.state)}</span><span>Step: {job.step} · attempt {job.attempt}</span></div>
    <dl className={styles.metadata}><div><dt>Customer</dt><dd>{customerName}</dd></div><div><dt>Source order</dt><dd><code>{job.orderId}</code></dd></div><div><dt>Purchase receipt</dt><dd><code>{job.sourceReceiptId}</code></dd></div><div><dt>Source run</dt><dd><code>{job.sourceRunId}</code></dd></div>{job.sourceCaseId && <div><dt>Source case</dt><dd><code>{job.sourceCaseId}</code></dd></div>}{job.sourceReportVersion !== undefined && <div><dt>Source report version</dt><dd>{job.sourceReportVersion}</dd></div>}{job.sourceOfferId && <div><dt>Source offer</dt><dd><code>{job.sourceOfferId}</code></dd></div>}{job.sourceOfferVersion !== undefined && <div><dt>Offer version</dt><dd>{job.sourceOfferVersion}</dd></div>}<div><dt>Rule revision</dt><dd>{job.ruleRevision}</dd></div><div><dt>Run version</dt><dd>{job.version}</dd></div>{job.taskId && <div><dt>Agent task</dt><dd><code>{job.taskId}</code></dd></div>}{job.deliveryReceiptId && <div><dt>Message receipt</dt><dd><code>{job.deliveryReceiptId}</code></dd></div>}<div><dt>Created</dt><dd>{new Date(job.createdAt).toLocaleString()}</dd></div><div><dt>Updated</dt><dd>{new Date(job.updatedAt).toLocaleString()}</dd></div></dl>
    {(job.reason || job.reasonCode) && <div className={styles.reason}>{job.reasonCode && <code>{job.reasonCode}</code>}{job.reason}</div>}
    <h3 className={styles.eventsTitle}>Run history</h3>{events.length ? <ol className={styles.timeline}>{events.map((event) => <li key={event.id}><strong>{event.type.replaceAll('_', ' ')} · {event.step}</strong><p>{event.summary}</p><time dateTime={event.timestamp}>{new Date(event.timestamp).toLocaleString()}</time></li>)}</ol> : <p className="muted-small">No events have been recorded for this run.</p>}
    {isManager && (job.canRetry || job.canCancel) && <div className={styles.actions}>{job.canRetry && <button className="button button-primary" type="button" disabled={busy} onClick={() => onAction('retry')}><RotateCcw size={13} />{busy ? 'Applying…' : 'Retry workflow'}</button>}{job.canCancel && <button className="button button-secondary" type="button" disabled={busy} onClick={() => onAction('cancel')}>Cancel pending work</button>}</div>}
    {(job.canRetry || job.canCancel) && <p className={styles.actionNote}>{isManager ? 'These actions affect this workflow run. The source purchase remains recorded.' : 'A manager can apply the available recovery actions.'}</p>}
  </div>;
}

export function WorkflowRunInspector() {
  const { persona, workspaceRole, customers } = useDemoSession();
  const [jobs, setJobs] = useState<WorkflowJob[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkflowJobDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const activeSelection = useRef(selectedId);
  activeSelection.current = selectedId;
  const keys = useRef(new Map<string, string>());
  const customerName = (id: string) => customers.find((customer) => customer.id === id)?.name ?? id;

  const refresh = useCallback(async () => {
    if (!persona || document.hidden || inFlight.current) return;
    inFlight.current = true;
    const version = ++generation.current;
    const results = await Promise.allSettled([getWorkflowJobs(), selectedId ? getWorkflowJob(selectedId) : Promise.resolve(null)]);
    inFlight.current = false;
    if (version !== generation.current) return;
    const [list, selected] = results;
    if (list.status === 'fulfilled') { setJobs(list.value.data.jobs); setLoaded(true); setError(null); }
    else setError(errorMessage(list.reason));
    if (selectedId && selected.status === 'fulfilled' && selected.value) { setDetail(selected.value.data); setDetailError(null); }
    else if (selectedId && selected.status === 'rejected') setDetailError(errorMessage(selected.reason));
  }, [persona, selectedId]);

  useEffect(() => {
    generation.current++;
    if (actionBusy) return;
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 3000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { generation.current++; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [refresh, actionBusy]);
  useEffect(() => { if (selectedId && dialog.current && !dialog.current.open) dialog.current.showModal(); }, [selectedId]);

  async function act(action: Action) {
    if (!detail || actionBusy || workspaceRole !== 'manager' || !(action === 'retry' ? detail.job.canRetry : detail.job.canCancel)) return;
    const job = detail.job;
    const scope = job.id + '-v' + job.version + '-' + action;
    let idempotencyKey = keys.current.get(scope);
    if (!idempotencyKey) { idempotencyKey = createIdempotencyKey('workflow-' + action); keys.current.set(scope, idempotencyKey); }
    generation.current++; setActionBusy(true); setDetailError(null);
    try {
      const result = await (action === 'retry' ? retryWorkflowJob : cancelWorkflowJob)(job.id, { expectedVersion: job.version, idempotencyKey });
      if (activeSelection.current === job.id) setDetail(result.data);
      setJobs((current) => current.map((item) => item.id === job.id ? result.data.job : item));
    } catch (reason) { if (activeSelection.current === job.id) setDetailError(errorMessage(reason)); }
    finally { setActionBusy(false); }
  }

  return <section className={styles.inspector} id="workflow-runs" aria-label="Workflow runs">
    <div className={styles.header}><div><div className="eyebrow">EXECUTION HISTORY</div><h2>Recent workflow runs</h2></div><button className="button button-secondary" type="button" disabled={actionBusy} onClick={() => void refresh()}><RefreshCw size={13} />Refresh runs</button></div>
    {error && <div className={`error-banner ${styles.error}`} role="alert">{error}</div>}
    {!loaded && !error ? <p className={styles.empty} role="status">Loading workflow runs…</p> : jobs.length ? <div className={styles.scroll}><table className={styles.table}><thead><tr><th>Workflow</th><th>Customer / order</th><th>Status</th><th>Current step</th><th>Updated</th><th><span className="sr-only">Details</span></th></tr></thead><tbody>{jobs.map((job) => <tr key={job.id}><td>{workflowName(job.workflowId)}</td><td>{customerName(job.customerId)}<small><code>{job.orderId}</code></small></td><td><span className={`${styles.state} ${styles[job.state] ?? ''}`}>{workflowStateLabel(job.state)}</span></td><td>{job.step}</td><td>{new Date(job.updatedAt).toLocaleString()}</td><td><button className="button button-tertiary" type="button" onClick={() => { setDetail(null); setDetailError(null); setSelectedId(job.id); }} aria-label={'Inspect ' + workflowName(job.workflowId) + ' for ' + customerName(job.customerId)}>Inspect</button></td></tr>)}</tbody></table></div> : loaded && <p className={styles.empty}>No workflow runs are recorded yet. Completed purchases and new shipment-delay reports create their workflow decisions here.</p>}
    {selectedId && <dialog ref={dialog} className={styles.drawer} aria-labelledby="workflow-run-title" onClose={() => { setSelectedId(null); setDetail(null); setDetailError(null); }}><header className={styles.drawerHeader}><div><div className="eyebrow">WORKFLOW RUN</div><h2 id="workflow-run-title">{detail ? workflowName(detail.job.workflowId) : 'Loading run'}</h2></div><button className={styles.close} type="button" aria-label="Close workflow run" onClick={() => { setSelectedId(null); setDetail(null); }}><X size={18} /></button></header>{detailError && <div className={`error-banner ${styles.error}`} role="alert">{detailError}</div>}{detail ? <WorkflowRunDetails detail={detail} customerName={customerName(detail.job.customerId)} isManager={workspaceRole === 'manager'} busy={actionBusy} onAction={(action) => void act(action)} /> : !detailError && <p className={styles.empty} role="status">Loading run history…</p>}</dialog>}
  </section>;
}
