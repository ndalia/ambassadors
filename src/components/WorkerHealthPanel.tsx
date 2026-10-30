'use client';

import { useEffect, useState } from 'react';
import type { WorkerDispatchId, WorkerHealth, WorkerQueueId } from '@/contracts';
import { errorMessage } from '@/lib/api-client';
import { getWorkerHealth } from '@/lib/client/worker-health';
import { useDemoSession } from './DemoSessionProvider';
import styles from './WorkerHealthPanel.module.css';

const queueNames: Record<WorkerQueueId, string> = { purchase_workflow: 'Purchase workflows', customer_reply: 'Customer replies', recommendation_refresh: 'Recommendation refreshes', merchant_order: 'Merchant orders', manual_experience: 'Manual experiences' };
const dispatchNames: Record<WorkerDispatchId, string> = { ...queueNames, purchase_transactional: 'Checkout · order updates', purchase_recommendation: 'Checkout · recommendations', merchant_transactional: 'Store · order updates', merchant_recommendation: 'Store · recommendations' };
const statusLabels: Record<WorkerHealth['status'], string> = { disabled: 'Disabled', unknown: 'No heartbeat recorded', reporting: 'Worker reporting', stale: 'Heartbeat overdue' };
function timestamp(value: string | null) { return value ? <time dateTime={value}>{new Date(value).toLocaleString()}</time> : 'Not observed'; }

export function WorkerHealthPanel() {
  const { persona, workspaceRole } = useDemoSession();
  const owner = persona + ':' + workspaceRole;
  const [state, setState] = useState<{ owner: string; snapshot: WorkerHealth | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!persona || (workspaceRole !== 'operator' && workspaceRole !== 'manager')) return;
    let canceled = false;
    let pending = false;
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const snapshot = await getWorkerHealth();
        if (!canceled) setState({ owner, snapshot, error: null });
      } catch (reason) {
        if (!canceled) setState((current) => ({ owner, snapshot: current?.owner === owner ? current.snapshot : null, error: errorMessage(reason) }));
      } finally { pending = false; }
    }
    void refresh();
    const interval = window.setInterval(() => void refresh(), 5000);
    return () => { canceled = true; window.clearInterval(interval); };
  }, [owner, persona, workspaceRole]);
  if (!persona || (workspaceRole !== 'operator' && workspaceRole !== 'manager')) return null;
  const current = state?.owner === owner ? state : null;
  const snapshot = current?.snapshot;
  return <section id="worker-health" className={'panel ' + styles.panel} aria-labelledby="worker-health-title">
    <div className="panel-heading"><div><div className="eyebrow">LOCAL WORKER · READ ONLY</div><h2 id="worker-health-title">Worker health</h2></div><span className="tag">{current?.error ? 'Read unavailable' : snapshot ? statusLabels[snapshot.status] : 'Loading'}</span></div>
    {current?.error && <p className="error-banner" role="alert">Worker health read failed. {snapshot ? 'Showing a historical snapshot; current health is unknown.' : 'Current health is unknown.'} {current.error}</p>}
    {!snapshot && !current?.error && <p role="status">Loading worker health…</p>}
    {snapshot && <>
      <dl className={styles.facts}><div><dt>{current?.error ? 'Last reported status' : 'Process status'}</dt><dd>{snapshot.status}</dd></div><div><dt>Worker configured</dt><dd>{snapshot.enabled ? 'Enabled' : 'Disabled'}</dd></div><div><dt>Active processes</dt><dd>{snapshot.activeProcesses}</dd></div><div><dt>Last heartbeat</dt><dd>{timestamp(snapshot.lastSeenAt)}</dd></div><div><dt>Snapshot as of</dt><dd>{timestamp(snapshot.asOf)}</dd></div></dl>
      <p>Reporting means a process heartbeat was observed within {snapshot.heartbeatTtlSeconds} seconds. It does not establish dispatch progress, delivery, or successful fulfillment.</p>
      <div className={styles.dispatch}><strong>Last dispatch observation</strong>{snapshot.lastDispatch ? <p>{dispatchNames[snapshot.lastDispatch.queue]} · {snapshot.lastDispatch.outcome}{snapshot.lastDispatch.errorCode ? ' · ' + snapshot.lastDispatch.errorCode : ''} · {timestamp(snapshot.lastDispatch.observedAt)}</p> : <p>No dispatch observation recorded.</p>}<small>Processed means work was claimed or handled, not that fulfillment succeeded. This observation covers one dispatch.</small></div>
      <div className={styles.tableScroll} role="region" aria-label="Worker queue facts, scroll horizontally" tabIndex={0}><table><caption>Raw queue facts · expired leases are included in running. Purchase workflows and Merchant orders aggregate their order-update and recommendation dispatches. Needs attention includes released requests whose earlier outcomes remain unresolved.</caption><thead><tr><th scope="col">Queue</th><th scope="col">Enabled</th><th scope="col">Queued</th><th scope="col">Running</th><th scope="col">Expired leases</th><th scope="col">Needs attention</th><th scope="col">Oldest queued</th></tr></thead><tbody>{snapshot.queues.map((queue) => <tr key={queue.id}><th scope="row">{queueNames[queue.id]}</th><td>{queue.enabled ? 'Yes' : 'No'}</td><td>{queue.queued}</td><td>{queue.running}</td><td>{queue.expiredLeases}</td><td>{queue.needsAttention}</td><td>{queue.oldestQueuedAt ? timestamp(queue.oldestQueuedAt) : queue.queued === 0 ? 'No waiting work' : 'Unknown'}</td></tr>)}</tbody></table></div>
    </>}
  </section>;
}
