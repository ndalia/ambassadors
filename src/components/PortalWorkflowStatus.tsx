'use client';

import { useEffect, useState } from 'react';
import { ApiError, errorMessage } from '../lib/api-client';
import { getPortalWorkflowJobs } from '../lib/client/portal-api';
import { workflowName, workflowStateLabel } from '../lib/client/workflow-jobs';
import type { WorkflowJob } from '../contracts';
import styles from './PortalWorkflowStatus.module.css';

const safeState: Record<WorkflowJob['state'], string> = { queued: 'Queued', running: 'Processing', accepted: 'Accepted by Telegram', skipped: 'No update sent', failed: 'Update not confirmed', needs_attention: 'Update outcome unconfirmed', cancelled: 'Update cancelled' };

export function PortalWorkflowProgress({ jobs, safe = false }: { jobs: WorkflowJob[]; safe?: boolean }) {
  return <><h2>Your order’s next steps</h2><ul className={styles.list}>{jobs.map((job) => <li key={job.id}><div><strong>{workflowName(job.workflowId)}</strong><span>{safe ? safeState[job.state] : workflowStateLabel(job.state)}</span></div>{!safe && job.state === 'running' && <p>Current step: {job.step}</p>}{!safe && job.reason && <p>{job.reason}</p>}</li>)}</ul>{(!safe || jobs.some(job => job.state === 'accepted')) && <p className={styles.note}>Message acceptance confirms that Telegram accepted the message. It does not confirm delivery or reading.</p>}{safe && jobs.some(job => job.state === 'needs_attention') && <p className={styles.note}>We couldn’t confirm whether this update was sent.</p>}</>;
}

export function PortalWorkflowStatus({ customerId, orderId, initialJobs, safe = false }: { customerId: string; orderId: string; initialJobs?: WorkflowJob[]; safe?: boolean }) {
  const [jobs, setJobs] = useState<WorkflowJob[]>(initialJobs ?? []);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let inFlight = false;
    let blocked = false;
    setJobs(initialJobs ?? []); setError(null);
    async function refresh() {
      if (!active || document.hidden || inFlight || blocked) return;
      inFlight = true;
      try {
        const result = await getPortalWorkflowJobs(customerId, orderId);
        if (active) { setJobs(result.jobs); setError(null); }
      } catch (reason) {
        if (active) { setError(errorMessage(reason)); if (reason instanceof ApiError && reason.code === 'UNAUTHORIZED') blocked = true; }
      } finally { inFlight = false; }
    }
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 3000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [customerId, orderId, initialJobs]);
  if (!jobs.length && !error) return null;
  return <section className={styles.panel} aria-label="Order follow-through" aria-live="polite">{jobs.length > 0 && <PortalWorkflowProgress jobs={jobs} safe={safe} />}{error && <p className={styles.error} role="alert">{safe ? 'Order updates could not be refreshed. Try again later.' : 'Progress could not be refreshed: ' + error}</p>}</section>;
}
