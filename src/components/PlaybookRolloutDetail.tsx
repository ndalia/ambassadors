'use client';

import Link from 'next/link';
import { ChevronLeft, ChevronRight, Pause, Play, RefreshCw, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlaybookEvaluation, PlaybookRolloutAudit, PlaybookRollbackTarget, PlaybookRollbackTargetsPage, PlaybookRolloutState, PlaybookVersionDetail } from '@/contracts/playbook-rollout';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { createIdempotencyKey, errorMessage, getBrowserSessionRevision, isStaffPersona, notifyWorkflowChanged } from '@/lib/api-client';
import { applyPlaybookRollout, getPlaybookRollbackTargetsPage, getPlaybookVersionPage, PLAYBOOK_ROLLOUT_PAGE_SIZE } from '@/lib/client/playbook-rollout';
import styles from './PlaybookRolloutDetail.module.css';

type RolloutAction = 'activate' | 'pause' | 'rollback';

function dateLabel(value: string | null | undefined): string {
  if (!value) return 'Not reported';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Not reported';
}

function stateLabel(value: PlaybookRolloutState): string {
  return value.replaceAll('_', ' ');
}

function actionLabel(value: RolloutAction): string {
  return value === 'activate' ? 'Activate rollout' : value === 'pause' ? 'Pause rollout' : 'Rollback rollout';
}

function sessionIdentity(authMode: string | undefined, actorId: string, role: string, expiresAt: string | number | undefined, playbookId: string): string {
  return [authMode ?? 'unknown', actorId, role, expiresAt ?? '', playbookId, getBrowserSessionRevision()].join(':');
}

function vectorLabel(vector: PlaybookEvaluation['vectors'][number]): string {
  const labels: Record<string, string> = {
    'northline/SF-STORE/10000/stock=1/consent=true': 'Within $100 limit',
    'amount=10001': 'Over $100 limit',
    'store-stock=0': 'No stock',
    'customer-consent=false': 'Missing consent',
    'store=OTHER-STORE': 'Other store',
    'organization=other-org': 'Other business',
  };
  return labels[vector.name] ?? vector.name.replaceAll(/[_/-]+/g, ' ').trim();
}

function auditState(value: PlaybookRolloutAudit['fromState'] | PlaybookRolloutAudit['toState']): string {
  return value ? stateLabel(value) : 'none';
}

function isTargetListed(targets: PlaybookRollbackTargetsPage | null, id: string | null): boolean {
  return Boolean(id && targets?.targets.items.some(target => target.playbookId === id));
}

export function PlaybookRolloutDetail({ playbookId }: { playbookId: string }) {
  const { authMode, hostedSession, persona, workspaceRole, busy, restoring } = useDemoSession();
  const actorId = hostedSession?.actorId ?? persona ?? '';
  const staff = isStaffPersona(persona) && (workspaceRole === 'operator' || workspaceRole === 'manager');
  const manager = staff && workspaceRole === 'manager';
  const scope = staff ? sessionIdentity(authMode, actorId, workspaceRole, hostedSession?.expiresAt, playbookId) : 'none';
  const scopeRef = useRef(scope); scopeRef.current = scope;
  const [detail, setDetail] = useState<PlaybookVersionDetail | null>(null);
  const [targets, setTargets] = useState<PlaybookRollbackTargetsPage | null>(null);
  const [dataMode, setDataMode] = useState<'seeded' | 'live_demo' | 'unknown'>('unknown');
  const [auditCursor, setAuditCursor] = useState<string | undefined>();
  const [auditPrevious, setAuditPrevious] = useState<(string | undefined)[]>([]);
  const [targetCursor, setTargetCursor] = useState<string | undefined>();
  const [targetPrevious, setTargetPrevious] = useState<(string | undefined)[]>([]);
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null);
  const [reviewKey, setReviewKey] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [targetLoading, setTargetLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [targetError, setTargetError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<RolloutAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ id: string; action: RolloutAction } | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const detailSequence = useRef(0);
  const targetSequence = useRef(0);
  const detailController = useRef<AbortController | null>(null);
  const targetController = useRef<AbortController | null>(null);
  const actionController = useRef<AbortController | null>(null);
  const actionSequence = useRef(0);
  const actionKeys = useRef(new Map<string, string>());
  const selectedTargetRef = useRef<string | null>(null);
  selectedTargetRef.current = selectedTargetId;

  const resetView = useCallback(() => {
    detailSequence.current++;
    targetSequence.current++;
    actionSequence.current++;
    detailController.current?.abort();
    targetController.current?.abort();
    actionController.current?.abort();
    detailController.current = null;
    targetController.current = null;
    actionController.current = null;
    actionKeys.current.clear();
    setDetail(null);
    setTargets(null);
    setDataMode('unknown');
    setAuditCursor(undefined);
    setAuditPrevious([]);
    setTargetCursor(undefined);
    setTargetPrevious([]);
    setSelectedTargetId(null);
    setReviewKey(null);
    setDetailLoading(false);
    setTargetLoading(false);
    setDetailError(null);
    setTargetError(null);
    setActionBusy(null);
    setActionError(null);
    setReceipt(null);
  }, []);

  useEffect(() => { resetView(); }, [playbookId, resetView, scope]);

  useEffect(() => {
    if (!staff || !playbookId || busy || restoring) {
      detailController.current?.abort();
      detailController.current = null;
      setDetailLoading(false);
      return;
    }
    const requestId = ++detailSequence.current;
    const controller = new AbortController();
    detailController.current?.abort();
    detailController.current = controller;
    setDetailLoading(true);
    setDetailError(null);
    void getPlaybookVersionPage(playbookId, { cursor: auditCursor, limit: PLAYBOOK_ROLLOUT_PAGE_SIZE }, controller.signal).then(result => {
      if (controller.signal.aborted || requestId !== detailSequence.current || scopeRef.current !== scope) return;
      setDetail(result.data);
      setDataMode(result.dataMode);
    }).catch(reason => {
      if (!controller.signal.aborted && requestId === detailSequence.current && scopeRef.current === scope) setDetailError(errorMessage(reason));
    }).finally(() => {
      if (detailController.current === controller) detailController.current = null;
      if (!controller.signal.aborted && requestId === detailSequence.current && scopeRef.current === scope) setDetailLoading(false);
    });
    return () => {
      controller.abort();
      if (detailController.current === controller) detailController.current = null;
    };
  }, [auditCursor, busy, playbookId, refreshNonce, restoring, scope, staff]);

  useEffect(() => {
    if (!staff || !playbookId || busy || restoring) {
      targetController.current?.abort();
      targetController.current = null;
      setTargetLoading(false);
      return;
    }
    const requestId = ++targetSequence.current;
    const controller = new AbortController();
    targetController.current?.abort();
    targetController.current = controller;
    setTargetLoading(true);
    setTargetError(null);
    void getPlaybookRollbackTargetsPage(playbookId, { cursor: targetCursor, limit: PLAYBOOK_ROLLOUT_PAGE_SIZE }, controller.signal).then(result => {
      if (controller.signal.aborted || requestId !== targetSequence.current || scopeRef.current !== scope) return;
      setTargets(result.data);
      if (!isTargetListed(result.data, selectedTargetRef.current)) {
        setSelectedTargetId(null);
        setReviewKey(null);
      }
    }).catch(reason => {
      if (!controller.signal.aborted && requestId === targetSequence.current && scopeRef.current === scope) setTargetError(errorMessage(reason));
    }).finally(() => {
      if (targetController.current === controller) targetController.current = null;
      if (!controller.signal.aborted && requestId === targetSequence.current && scopeRef.current === scope) setTargetLoading(false);
    });
    return () => {
      controller.abort();
      if (targetController.current === controller) targetController.current = null;
    };
  }, [busy, playbookId, refreshNonce, restoring, scope, staff, targetCursor]);

  const rollout = detail?.rollout;
  const selectedTarget = useMemo(() => targets?.targets.items.find(target => target.playbookId === selectedTargetId) ?? null, [selectedTargetId, targets]);
  const nextAction: RolloutAction | null = rollout?.state === 'active' ? 'pause' : rollout && (rollout.state === 'staged' || rollout.state === 'paused') ? 'activate' : null;
  const rollbackAllowed = Boolean((rollout?.state === 'active' || rollout?.state === 'paused') && selectedTarget && selectedTarget.revision < detail!.revision && detail?.evaluation?.status === 'passed');
  const activeAction: RolloutAction | null = (rollout?.state === 'active' || rollout?.state === 'paused') && selectedTarget ? 'rollback' : nextAction;
  const actionTarget = activeAction === 'rollback' ? selectedTarget : null;
  const reviewToken = detail && rollout && activeAction ? [detail.revision, detail.policyDigest, rollout.version, activeAction,
    actionTarget?.playbookId ?? '', actionTarget?.revision ?? '', actionTarget?.rolloutVersion ?? '', actionTarget?.policyDigest ?? ''].join(':') : null;
  const reviewed = Boolean(reviewToken && reviewKey === reviewToken);
  const activationBlockedByOther = activeAction === 'activate' && detail?.activeVersion !== null && detail?.activeVersion?.playbookId !== playbookId;
  const actionAllowed = manager && dataMode === 'live_demo' && Boolean(rollout) && (activeAction === 'rollback' ? rollbackAllowed : Boolean(activeAction) && !activationBlockedByOther) && reviewed && !actionBusy;

  function setTarget(id: string) {
    if (!targets?.targets.items.some(target => target.playbookId === id)) return;
    setSelectedTargetId(id);
    setReviewKey(null);
    setActionError(null);
  }

  function nextAudit() {
    if (!detail?.audit.nextCursor || detailLoading) return;
    setAuditPrevious(current => [...current, auditCursor]);
    setAuditCursor(detail.audit.nextCursor);
    setReviewKey(null);
  }

  function previousAudit() {
    if (!auditPrevious.length || detailLoading) return;
    setAuditCursor(auditPrevious.at(-1));
    setAuditPrevious(current => current.slice(0, -1));
    setReviewKey(null);
  }

  function nextTargetPage() {
    if (!targets?.targets.nextCursor || targetLoading) return;
    setTargetPrevious(current => [...current, targetCursor]);
    setTargetCursor(targets.targets.nextCursor);
    setSelectedTargetId(null);
    setReviewKey(null);
  }

  function previousTargetPage() {
    if (!targetPrevious.length || targetLoading) return;
    setTargetCursor(targetPrevious.at(-1));
    setTargetPrevious(current => current.slice(0, -1));
    setSelectedTargetId(null);
    setReviewKey(null);
  }

  async function runAction(action: RolloutAction) {
    if (!manager || dataMode !== 'live_demo' || !detail || !rollout || !reviewToken || reviewKey !== reviewToken || actionBusy) return;
    if (action === 'rollback' && (!actionTarget || !rollbackAllowed)) return;
    if (action !== 'rollback' && action !== nextAction) return;
    const requestId = ++actionSequence.current;
    const controller = new AbortController();
    actionController.current?.abort();
    actionController.current = controller;
    setActionBusy(action);
    setActionError(null);
    const keyScope = [action, detail.revision, rollout.version, detail.policyDigest, actionTarget?.playbookId ?? '',
      actionTarget?.revision ?? '', actionTarget?.rolloutVersion ?? '', actionTarget?.policyDigest ?? '', actorId].join(':');
    let idempotencyKey = actionKeys.current.get(keyScope);
    if (!idempotencyKey) {
      idempotencyKey = createIdempotencyKey('playbook-rollout-' + action);
      actionKeys.current.set(keyScope, idempotencyKey);
    }
    const input = {
      action,
      expectedActorId: actorId,
      expectedVersion: rollout.version,
      policyDigest: detail.policyDigest,
      ...(action === 'rollback' ? { targetPlaybookId: actionTarget!.playbookId } : {}),
      idempotencyKey,
    } as const;
    try {
      const result = await applyPlaybookRollout(playbookId, input, controller.signal);
      if (controller.signal.aborted || requestId !== actionSequence.current || scopeRef.current !== scope) return;
      setReceipt({ id: result.data.id, action });
      setReviewKey(null);
      notifyWorkflowChanged();
      setRefreshNonce(value => value + 1);
    } catch (reason) {
      if (!controller.signal.aborted && requestId === actionSequence.current && scopeRef.current === scope) setActionError(errorMessage(reason));
    } finally {
      if (actionController.current === controller) actionController.current = null;
      if (!controller.signal.aborted && requestId === actionSequence.current && scopeRef.current === scope) setActionBusy(null);
    }
  }

  if (restoring || !persona) return <main className={styles.page}><p className={styles.status} role="status">Restoring the staff session…</p></main>;
  if (!staff) return <main className={styles.page}><div className="error-banner" role="alert">A staff session is required to inspect playbook rollout detail.</div></main>;

  return <main className={styles.page}>
    <header className={styles.header}><div><div className="eyebrow">LEARNING · PLAYBOOK ROLLOUT</div><h1>Playbook rollout detail</h1><p>Source-backed approval, evaluation, and rollout history for one reusable rule. Activation is a separate Manager action.</p></div><div className={styles.headerActions}><Link className="button button-secondary" href="/intelligence">Back to intelligence</Link><button className="button button-secondary" type="button" disabled={detailLoading || targetLoading || Boolean(actionBusy)} onClick={() => { setAuditCursor(undefined); setAuditPrevious([]); setTargetCursor(undefined); setTargetPrevious([]); setSelectedTargetId(null); setReviewKey(null); setReceipt(null); setRefreshNonce(value => value + 1); }}><RefreshCw size={13} />Refresh detail</button></div></header>
    {detailError && <div className="error-banner" role="alert">{detailError}</div>}
    {targetError && <div className="error-banner" role="alert">{targetError}</div>}
    {actionError && <div className="error-banner" role="alert">{actionError}</div>}
    {!detail && !detailError && <p className={styles.status} role="status">{detailLoading || busy ? 'Loading playbook rollout detail…' : 'No playbook rollout snapshot is available.'}</p>}
    {detail && <>
      <section className={styles.hero} aria-labelledby="playbook-title"><div><div className="eyebrow">PLAYBOOK APPROVAL</div><h2 id="playbook-title">{detail.playbook.code.replaceAll('_', ' ')}</h2><p>{detail.playbook.description}</p><p>Source case {detail.playbook.sourceCaseId ? <a className={styles.sourceLink} href={'/operator?caseId=' + encodeURIComponent(detail.playbook.sourceCaseId)}>{detail.playbook.sourceCaseId}</a> : 'Not recorded'}</p></div><div className={styles.badges}><span className={styles.badge}>{detail.playbook.status}</span><span>Revision {detail.revision}</span><span>As of {dateLabel(detail.asOf)}</span></div></section>
      <div className={styles.grid}>
        <section className={styles.panel} aria-labelledby="revision-title"><div className="eyebrow">PERSISTED REVISION</div><h2 id="revision-title">Rule and rollout identity</h2><dl className={styles.details}><div><dt>Playbook revision</dt><dd>{detail.revision}</dd></div><div><dt>Policy digest</dt><dd><code>{detail.policyDigest}</code></dd></div><div><dt>Approval status</dt><dd>{detail.playbook.status}</dd></div><div><dt>Evaluation</dt><dd>{detail.evaluation ? <code>{detail.evaluation.id}</code> : 'Not reported'}</dd></div><div><dt>Current rollout</dt><dd>{rollout ? <><span className={`${styles.state} ${styles[rollout.state] ?? ''}`}>{stateLabel(rollout.state)}</span> · version {rollout.version}</> : 'No rollout recorded'}</dd></div><div><dt>Updated</dt><dd>{rollout ? dateLabel(rollout.updatedAt) + ' · ' + rollout.updatedBy : 'Not reported'}</dd></div></dl><p className={styles.muted}>Approval records the reviewed rule. Activation is controlled separately by the rollout state above.</p></section>
        <section className={styles.panel} aria-labelledby="active-title"><div className="eyebrow">CURRENT ACTIVE VERSION</div><h2 id="active-title">What can run now</h2>{detail.activeVersion ? <dl className={styles.details}><div><dt>Active playbook revision</dt><dd>{detail.activeVersion.revision}</dd></div><div><dt>Active rollout</dt><dd><code>{detail.activeVersion.rolloutId}</code></dd></div>{detail.activeVersion.playbookId !== playbookId && <div><dt>Active playbook</dt><dd><Link className={styles.sourceLink} href={'/workflows/playbooks/' + encodeURIComponent(detail.activeVersion.playbookId)}>Inspect active revision</Link></dd></div>}</dl> : <p className={styles.empty}>No active playbook version is recorded.</p>}<p className={styles.notice}>Staged, paused, and rolled-back revisions are not active. This view does not infer a fallback version.</p></section>
      </div>
      <section className={styles.panel} aria-labelledby="evaluation-title"><div className="eyebrow">POLICY EVALUATION</div><h2 id="evaluation-title">Six-vector transfer check</h2>{!detail.evaluation ? <p className={styles.empty}>No persisted evaluation was returned for this revision.</p> : <div className={styles.evaluationSummary}><div className={styles.evaluationBox}><strong>{detail.evaluation.status === 'passed' ? 'Evaluation passed' : 'Evaluation failed'}</strong><span>Vector set <code>{detail.evaluation.vectorSet}</code></span><span>Evaluated by <code>{detail.evaluation.evaluatedBy}</code></span><span>Created {dateLabel(detail.evaluation.createdAt)}</span></div><ul className={styles.vectorList}>{detail.evaluation.vectors.map(vector => <li key={vector.name}><strong>{vectorLabel(vector)}</strong><span>Expected {vector.expectedAllowed ? 'allowed' : 'blocked'} · actual {vector.actualAllowed ? 'allowed' : 'blocked'}</span><span className={vector.passed ? styles.vectorPass : styles.vectorFail}>{vector.passed ? 'Passed' : 'Failed'}</span></li>)}</ul></div>}</section>
      <section className={styles.panel} aria-labelledby="audit-title"><div className={styles.sectionHeader}><div><div className="eyebrow">ROLLOUT AUDIT</div><h2 id="audit-title">Recorded state transitions</h2><p className={styles.muted}>Showing {detail.audit.items.length} of {detail.audit.total} transitions.</p></div></div>{!detail.audit.items.length ? <p className={styles.empty}>No rollout transitions have been recorded.</p> : <div className={styles.tableWrap}><table className={styles.table}><caption className="sr-only">Playbook rollout audit history</caption><thead><tr><th>Action</th><th>Actor</th><th>Rollout version</th><th>State transition</th><th>Target</th><th>Recorded</th></tr></thead><tbody>{detail.audit.items.map(item => <tr key={item.id}><td><strong>{item.action}</strong></td><td><code>{item.actorId}</code></td><td>{item.rolloutVersion}</td><td>{auditState(item.fromState)} → {auditState(item.toState)}</td><td className={styles.auditTarget}>{item.targetPlaybookId ? <code>{item.targetPlaybookId}</code> : '—'}</td><td>{dateLabel(item.createdAt)}</td></tr>)}</tbody></table></div>}<div className={styles.pagination} aria-label="Rollout audit pages"><button className="button button-secondary" type="button" disabled={!auditPrevious.length || detailLoading} onClick={previousAudit}><ChevronLeft size={14} />Previous</button><span>{detail.audit.total} total</span><button className="button button-secondary" type="button" disabled={!detail.audit.nextCursor || detailLoading} onClick={nextAudit}>Next<ChevronRight size={14} /></button></div></section>
      <section className={styles.panel} aria-labelledby="rollback-title"><div className={styles.sectionHeader}><div><div className="eyebrow">SERVER-LISTED ROLLBACK TARGETS</div><h2 id="rollback-title">Choose a previous active revision</h2><p className={styles.muted}>Only targets returned by the server are selectable. A target must be older than this revision and previously active.</p></div></div>{targetError ? <p className={styles.empty}>Rollback targets are unavailable until the server returns a verified page.</p> : targets && !targets.targets.items.length ? <p className={styles.empty}>No eligible previous active revisions were returned.</p> : targets && <div className={styles.targets}>{targets.targets.items.map((target: PlaybookRollbackTarget) => <label className={styles.target} key={target.playbookId}><input type="radio" name={'rollback-target-' + playbookId} value={target.playbookId} checked={selectedTargetId === target.playbookId} onChange={() => setTarget(target.playbookId)} disabled={Boolean(actionBusy)} /><span><strong>Revision {target.revision} · rollout version {target.rolloutVersion}</strong><small>Playbook <code>{target.playbookId}</code></small><small>Policy digest <code>{target.policyDigest}</code></small></span></label>)}</div>} {targets && <div className={styles.pagination} aria-label="Rollback target pages"><button className="button button-secondary" type="button" disabled={!targetPrevious.length || targetLoading} onClick={previousTargetPage}><ChevronLeft size={14} />Previous</button><span>{targets.targets.total} total</span><button className="button button-secondary" type="button" disabled={!targets.targets.nextCursor || targetLoading} onClick={nextTargetPage}>Next<ChevronRight size={14} /></button></div>}</section>
        <section className={styles.panel} aria-labelledby="action-title"><div className="eyebrow">MANAGER CONTROL</div><h2 id="action-title">Explicit rollout action</h2>{!manager ? <p className={styles.notice}>Operator access is read-only. A Manager must review the exact revision, digest, and server-listed target before changing rollout state.</p> : dataMode !== 'live_demo' ? <p className={styles.notice}>This snapshot is {dataMode === 'seeded' ? 'seeded illustrative' : 'not reporting a live'} data. Rollout mutations are unavailable.</p> : !rollout ? <p className={styles.notice}>No rollout is available for an action.</p> : <div className={styles.controls}><h3>{activeAction ? actionLabel(activeAction) : 'No action available'}</h3>{(rollout.state === 'active' || rollout.state === 'paused') && !selectedTarget && <p className={styles.muted}>Select a server-listed previous active revision if a rollback is required.</p>}{rollout.state === 'staged' && selectedTarget && <p className={styles.muted}>Rollback is available after this revision has been activated or paused; the selected target remains read-only for now.</p>}{activeAction === 'rollback' && selectedTarget && !rollbackAllowed && <p className={styles.error}>The selected target is not eligible for this revision, the current rollout must be active or paused, or its policy evaluation has not passed.</p>}{activeAction === 'activate' && detail.evaluation?.status !== 'passed' && <p className={styles.error}>Activation stays disabled until this revision has a passed server evaluation.</p>}{activationBlockedByOther && <p className={styles.error}>Activation is unavailable while another revision is active. Pause or explicitly roll back that version first.</p>}{activeAction && (activeAction !== 'rollback' || Boolean(selectedTarget)) && <><label className={styles.review}><input type="checkbox" checked={reviewed} disabled={Boolean(actionBusy) || activationBlockedByOther || (activeAction === 'rollback' && !rollbackAllowed) || (activeAction !== 'rollback' && detail.evaluation?.status !== 'passed')} onChange={event => setReviewKey(event.target.checked ? reviewToken : null)} /><span>I reviewed revision {detail.revision}, policy digest <code>{detail.policyDigest}</code>{actionTarget ? <>; target digest <code>{actionTarget.policyDigest}</code></> : null}, and the {activeAction === 'rollback' ? 'selected older active target and its consequences' : activeAction === 'activate' ? 'activation consequences' : 'pause consequences'}. The server will re-check this exact digest and rollout version.</span></label><div className={styles.actions}><button className="button button-primary" type="button" disabled={!actionAllowed} onClick={() => void runAction(activeAction)}>{actionBusy === activeAction ? actionLabel(activeAction) + '…' : activeAction === 'activate' ? <><Play size={13} />Activate rollout</> : activeAction === 'pause' ? <><Pause size={13} />Pause rollout</> : <><RotateCcw size={13} />Rollback rollout</>}</button></div></>}</div>}{receipt && <div className={styles.receipt} role="status"><strong>{receipt.action} receipt recorded.</strong><span>Receipt <code>{receipt.id}</code></span><small>{detailError || targetError ? 'Refresh detail to inspect the saved rollout state.' : 'The current state above is loaded from the saved rollout record.'}</small></div>}</section>
      <footer className={styles.footer}><Link href="/approvals">Manager approvals</Link>{detail.playbook.sourceCaseId && <Link href={'/operator?caseId=' + encodeURIComponent(detail.playbook.sourceCaseId)}>Source case</Link>}<span>Read-only evidence is bounded to this playbook.</span></footer>
    </>}
  </main>;
}
