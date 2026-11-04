'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDemoSession } from '@/components/DemoSessionProvider';
import type { DisableTeamAccessReceipt, TeamAccessMember, TeamAccessRoster } from '@/contracts/team-access';
import {
  createIdempotencyKey,
  errorMessage,
  getBrowserSessionRevision,
  getTeamAccess,
  isUncertainMutationError,
  isStaffPersona,
  disableTeamAccess,
} from '@/lib/api-client';
import styles from './TeamAccessPanel.module.css';

type Review = { actorId: 'operator_demo'; version: number; idempotencyKey: string };

function memberLabel(member: TeamAccessMember): string {
  return member.actorId === 'operator_demo' ? 'Operator' : 'Manager';
}

function roleLabel(role: TeamAccessMember['role']): string {
  return role === 'operator' ? 'Operator' : 'Manager';
}

function dateLabel(value: string | null): string {
  if (!value) return 'Not recorded';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Unknown time';
}

function sessionScope(authMode: string | undefined, actorId: string, role: string, expiresAt: string | number | undefined): string {
  return [authMode ?? 'unknown', actorId, role, expiresAt ?? '', getBrowserSessionRevision()].join(':');
}

export function TeamAccessPanel() {
  const { authMode, hostedSession, persona, workspaceRole, busy, restoring } = useDemoSession();
  const actorId = hostedSession?.actorId ?? persona ?? '';
  const staff = isStaffPersona(persona);
  const hostedManager = authMode === 'supabase' && Boolean(hostedSession) && staff && actorId === 'manager_demo' && workspaceRole === 'manager';
  const scope = sessionScope(authMode, actorId, workspaceRole, hostedSession?.expiresAt);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [roster, setRoster] = useState<TeamAccessRoster | null>(null);
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const sequence = useRef(0);
  const readController = useRef<AbortController | null>(null);
  const actionController = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    setReview(null);
    setRefreshNonce(value => value + 1);
  }, []);

  useEffect(() => {
    sequence.current++;
    readController.current?.abort();
    actionController.current?.abort();
    readController.current = null;
    actionController.current = null;
    setRoster(null);
    setReview(null);
    setNotice(null);
    setError(null);
    setLoading(false);
    setActing(false);
  }, [scope]);

  useEffect(() => () => {
    sequence.current++;
    readController.current?.abort();
    actionController.current?.abort();
  }, []);

  useEffect(() => {
    if (!hostedManager || busy || restoring) {
      setReview(null);
      setLoading(false);
      return;
    }
    const requestId = ++sequence.current;
    const controller = new AbortController();
    readController.current?.abort();
    readController.current = controller;
    setLoading(true);
    setError(null);
    void getTeamAccess(controller.signal).then(result => {
      if (controller.signal.aborted || requestId !== sequence.current || scopeRef.current !== scope) return;
      setRoster(result.data);
      setReview(null);
    }).catch(reason => {
      if (controller.signal.aborted || requestId !== sequence.current || scopeRef.current !== scope) return;
      setError(errorMessage(reason));
    }).finally(() => {
      if (!controller.signal.aborted && requestId === sequence.current && scopeRef.current === scope) setLoading(false);
    });
    return () => {
      controller.abort();
      if (readController.current === controller) readController.current = null;
    };
  }, [busy, hostedManager, refreshNonce, restoring, scope]);

  const disable = useCallback(async (member: TeamAccessMember) => {
    if (!hostedManager || busy || restoring || member.actorId !== 'operator_demo' || !member.enabled
      || review?.actorId !== member.actorId || review.version !== member.version || acting) return;
    const requestId = ++sequence.current;
    const controller = new AbortController();
    actionController.current?.abort();
    actionController.current = controller;
    const actionScope = scope;
    setActing(true);
    setError(null);
    setNotice(null);
    try {
      const result = await disableTeamAccess({ actorId: member.actorId, expectedVersion: member.version, idempotencyKey: review.idempotencyKey }, controller.signal);
      if (controller.signal.aborted || requestId !== sequence.current || scopeRef.current !== actionScope) return;
      const receipt: DisableTeamAccessReceipt = result.data;
      setReview(null);
      setActing(false);
      setNotice(`Workspace access disabled at ${dateLabel(receipt.disabledAt)}. This takes effect on the next authorization check; existing provider sign-in sessions are retained.`);
      setRefreshNonce(value => value + 1);
    } catch (reason) {
      if (controller.signal.aborted || requestId !== sequence.current || scopeRef.current !== actionScope) return;
      if (!isUncertainMutationError(reason)) setReview(null);
      setError(errorMessage(reason));
    } finally {
      if (actionController.current === controller) actionController.current = null;
      if (!controller.signal.aborted && requestId === sequence.current && scopeRef.current === actionScope) setActing(false);
    }
  }, [acting, busy, hostedManager, restoring, review, scope]);

  if (authMode !== 'supabase') {
    return <section className={styles.panel} aria-labelledby="team-access-title">
      <div className="eyebrow">HOSTED WORKSPACE ONLY</div>
      <h2 id="team-access-title">Team access</h2>
      <p className={styles.notice}>Team access is available after hosted sign-in. Demo personas are not staff accounts.</p>
    </section>;
  }

  if (!hostedManager) {
    return <section className={styles.panel} aria-labelledby="team-access-title">
      <div className="eyebrow">MANAGER ACCESS</div>
      <h2 id="team-access-title">Team access</h2>
      <p className={styles.notice} role="status">Manager access is required to review workspace staff access.</p>
    </section>;
  }

  const stale = Boolean(error && roster);
  const operator = roster?.items.find(item => item.actorId === 'operator_demo');
  const reviewedOperator = Boolean(operator && review?.actorId === operator.actorId && review.version === operator.version);

  return <section className={styles.panel} aria-labelledby="team-access-title">
    <header className={styles.header}>
      <div>
        <div className="eyebrow">HOSTED WORKSPACE</div>
        <h2 id="team-access-title">Team access</h2>
        <p>Review staff access for this workspace. This page does not invite people or change roles.</p>
      </div>
      <button className="button button-secondary" type="button" onClick={refresh} disabled={loading || acting || busy || restoring} aria-label="Refresh team access">
        {loading ? 'Refreshing…' : 'Refresh access'}
      </button>
    </header>
    <p className={styles.boundary}>Disabling workspace access takes effect on the next authorization check. Existing provider sign-in sessions are retained.</p>
    {loading && !roster && <p className={styles.status} role="status">Loading team access…</p>}
    {error && <p className={styles.error} role="alert">{stale ? `${error} Showing the last successful access snapshot.` : error}</p>}
    {notice && <p className={styles.success} role="status">{notice}</p>}
    {roster && <>
      <div className={styles.meta}><span>Scope: single workspace</span><span>Checked {dateLabel(roster.asOf)}</span></div>
      {roster.items.length ? <div className={styles.list} aria-label="Fixed staff access">
        {roster.items.map(member => {
          const operatorMember = member.actorId === 'operator_demo';
          const checked = operatorMember && reviewedOperator;
          return <article className={styles.card} key={member.actorId}>
            <div className={styles.cardHeader}>
              <div><h3>{memberLabel(member)}</h3><p className={styles.actor}>{roleLabel(member.role)} workspace access</p></div>
              <span className={member.enabled ? styles.enabled : styles.disabled}>{member.enabled ? 'Enabled' : 'Disabled'}</span>
            </div>
            <dl className={styles.details}>
              <div><dt>Access version</dt><dd>{member.version}</dd></div>
              <div><dt>Created</dt><dd>{dateLabel(member.createdAt)}</dd></div>
              <div><dt>Disabled</dt><dd>{dateLabel(member.disabledAt)}</dd></div>
            </dl>
            {operatorMember && member.enabled && <div className={styles.action}>
              <label className={styles.review}>
                <input type="checkbox" checked={checked} disabled={acting || busy || restoring} onChange={event => setReview(event.currentTarget.checked ? { actorId: 'operator_demo', version: member.version, idempotencyKey: createIdempotencyKey('team-access') } : null)} />
                <span>I reviewed Operator access version {member.version}.</span>
              </label>
              <button className="button button-secondary" type="button" disabled={!checked || acting || busy || restoring} onClick={() => void disable(member)}>
                {acting ? 'Disabling…' : 'Disable workspace access'}
              </button>
            </div>}
            {!member.enabled && <p className={styles.frozen}>Workspace access is disabled. This page cannot restore it.</p>}
            {!operatorMember && <p className={styles.frozen}>Manager access cannot be changed from this page.</p>}
          </article>;
        })}
      </div> : <p className={styles.empty}>No staff access is currently reported.</p>}
    </>}
  </section>;
}
