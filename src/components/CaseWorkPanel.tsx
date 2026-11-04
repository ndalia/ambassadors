'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CaseWorkMutation, CaseWorkSeverity, CaseWorkWorkspace } from '@/contracts/case-work';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { ApiError, errorMessage } from '@/lib/api-client';
import { caseWorkKey, claimCaseWork, getCaseWork, handoffCaseWork, noteCaseWork, triageCaseWork } from '@/lib/client/case-work';
import styles from './CaseWorkPanel.module.css';

const severityOptions: CaseWorkSeverity[] = ['low', 'normal', 'high', 'urgent'];

function dateInputValue(value: string | null): string {
  return value ? value.slice(0, 10) : '';
}

function dueAtValue(value: string): string | null {
  return value ? new Date(value + 'T23:59:00.000Z').toISOString() : null;
}

export function CaseWorkPanel({ caseId, caseState }: { caseId: string; caseState?: CaseWorkWorkspace['state'] }) {
  const { persona } = useDemoSession();
  const [workspace, setWorkspace] = useState<CaseWorkWorkspace | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [severity, setSeverity] = useState<CaseWorkSeverity>('normal');
  const [dueAt, setDueAt] = useState('');
  const sequence = useRef(0);
  const active = useRef(false);
  const currentCase = useRef(caseId);
  const currentActor = useRef(persona);
  const inFlightCursor = useRef<string | null | undefined>(undefined);

  const refresh = useCallback(async (cursor?: string) => {
    if (cursor && inFlightCursor.current === cursor) return;
    if (cursor) inFlightCursor.current = cursor;
    const request = sequence.current;
    try {
      const next = await getCaseWork(caseId, { limit: 20, ...(cursor ? { cursor } : {}) });
      if (!active.current || request !== sequence.current || currentCase.current !== caseId || currentActor.current !== persona) return;
      setWorkspace(previous => cursor && previous
        ? { ...next, audit: [...previous.audit, ...next.audit.filter(item => !previous.audit.some(existing => existing.id === item.id))], nextCursor: next.nextCursor }
        : next);
      setSeverity(next.severity);
      setDueAt(dateInputValue(next.dueAt));
      setError(null);
    } catch (reason) {
      if (active.current && request === sequence.current && currentCase.current === caseId && currentActor.current === persona) setError(errorMessage(reason));
    } finally {
      if (cursor && inFlightCursor.current === cursor) inFlightCursor.current = undefined;
      if (active.current && request === sequence.current && currentCase.current === caseId && currentActor.current === persona) setLoading(false);
    }
  }, [caseId, persona]);

  useEffect(() => {
    active.current = true;
    currentCase.current = caseId;
    currentActor.current = persona;
    sequence.current += 1;
    inFlightCursor.current = undefined;
    setWorkspace(null);
    setLoading(true);
    setBusy(false);
    setError(null);
    setNote('');
    setSeverity('normal');
    setDueAt('');
    void refresh();
    return () => {
      active.current = false;
      sequence.current += 1;
      inFlightCursor.current = undefined;
    };
  }, [caseId, persona, refresh]);

  const apply = useCallback(async (operation: () => Promise<CaseWorkMutation>) => {
    if (!workspace || !persona || busy || caseState === 'resolved' || workspace.state === 'resolved') return;
    const request = sequence.current;
    setBusy(true);
    setError(null);
    try {
      const result = await operation();
      if (!active.current || request !== sequence.current || currentCase.current !== caseId || currentActor.current !== persona) return;
      setWorkspace(result.workspace);
      setSeverity(result.workspace.severity);
      setDueAt(dateInputValue(result.workspace.dueAt));
      setNote('');
    } catch (reason) {
      if (!active.current || request !== sequence.current || currentCase.current !== caseId || currentActor.current !== persona) return;
      setError(reason instanceof ApiError && reason.code === 'CONFLICT'
        ? 'This case changed while you were working. Refresh before trying again.'
        : errorMessage(reason));
    } finally {
      if (active.current && request === sequence.current && currentCase.current === caseId && currentActor.current === persona) setBusy(false);
    }
  }, [busy, caseId, caseState, persona, workspace]);

  if (loading && !workspace) return <section className={styles.panel} aria-label="Case work" aria-busy="true"><p className={styles.muted}>Loading case ownership…</p></section>;
  if (!workspace) return <section className={styles.panel} aria-label="Case work"><p className={styles.error} role="alert">{error ?? 'Case ownership is unavailable.'}</p><button className={styles.button} type="button" onClick={() => { setLoading(true); sequence.current += 1; void refresh(); }}>Retry</button></section>;

  const assigned = workspace.assignee?.actorId ?? 'Unassigned';
  const canSubmitNote = note.trim().length > 0 && note.trim().length <= 2000;
  const resolved = caseState === 'resolved' || workspace.state === 'resolved';
  const sameInstant = (left: string | null, right: string | null) => left === right || left !== null && right !== null && Date.parse(left) === Date.parse(right);

  return (
    <section className={styles.panel} aria-label="Case work" aria-busy={busy}>
      <div className={styles.head}>
        <div><h3>Case work</h3><p className={styles.meta}>Revision {workspace.revision} · internal staff workspace</p></div>
        <button className={styles.button} type="button" disabled={busy} onClick={() => { setLoading(true); sequence.current += 1; void refresh(); }}>Refresh</button>
      </div>
      <div className={styles.grid}>
        <label>Owner
          <span className={styles.meta}>{assigned}</span>
        </label>
        <label>Severity
          <select value={severity} disabled={busy || resolved} onChange={event => setSeverity(event.target.value as CaseWorkSeverity)}>
            {severityOptions.map(option => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
        <label>Due date (UTC)
          <input type="date" value={dueAt} disabled={busy || resolved} onChange={event => setDueAt(event.target.value)} />
        </label>
      </div>
      <div className={styles.actions}>
        <button className={`${styles.button} ${styles.primary}`} type="button" disabled={busy || resolved || !persona} onClick={() => void apply(() => claimCaseWork(caseId, { expectedActorId: persona!, expectedVersion: workspace.revision, idempotencyKey: caseWorkKey('claim') }))}>Claim case</button>
        <div className={styles.handoff}>
          <select aria-label="Handoff target" value={workspace.assignee?.actorId ?? ''} disabled={busy || resolved || !persona} onChange={event => void apply(() => handoffCaseWork(caseId, { targetActorId: event.target.value || null, expectedActorId: persona!, expectedVersion: workspace.revision, idempotencyKey: caseWorkKey('handoff') }))}>
            <option value="" disabled={persona !== 'manager_demo'}>Unassign (manager only)</option>
            {workspace.staff.map(staff => <option key={staff.actorId} value={staff.actorId}>{staff.actorId} · {staff.role}</option>)}
          </select>
        </div>
        <button className={styles.button} type="button" disabled={busy || resolved || !persona || severity === workspace.severity && sameInstant(dueAtValue(dueAt), workspace.dueAt)} onClick={() => void apply(() => triageCaseWork(caseId, { severity, dueAt: dueAtValue(dueAt), expectedActorId: persona!, expectedVersion: workspace.revision, idempotencyKey: caseWorkKey('triage') }))}>Save triage</button>
      </div>
      <div className={styles.note}>
        <label>Internal note
          <textarea value={note} maxLength={2000} disabled={busy || resolved} placeholder="Record operational context for staff only." onChange={event => setNote(event.target.value)} />
        </label>
        <div className={styles.actions}><span className={styles.meta}>{note.length}/2000</span><button className={styles.button} type="button" disabled={busy || resolved || !persona || !canSubmitNote} onClick={() => void apply(() => noteCaseWork(caseId, { note: note.trim(), expectedActorId: persona!, expectedVersion: workspace.revision, idempotencyKey: caseWorkKey('note') }))}>Add note</button></div>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.audit}>
        <div className={styles.auditHead}><h4>Audit trail</h4><span className={styles.meta}>{workspace.auditCount} total</span></div>
        {workspace.audit.length === 0 ? <p className={styles.empty}>No case-work actions recorded yet.</p> : <ol className={styles.auditList}>{workspace.audit.map(item => <li className={styles.auditItem} key={item.id}><strong>{item.action} · {item.actorId}</strong><span className={styles.meta}>{new Date(item.createdAt).toLocaleString()} · revision {item.revision}</span>{item.targetActorId && <p>Target: {item.targetActorId}</p>}{item.note && <p>{item.note}</p>}</li>)}</ol>}
        {workspace.nextCursor && <button className={styles.button} type="button" disabled={busy || loading} onClick={() => { setLoading(true); void refresh(workspace.nextCursor!); }}>Load older actions</button>}
      </div>
    </section>
  );
}
