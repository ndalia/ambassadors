'use client';

import { useEffect, useRef, useState } from 'react';
import type { KnowledgeDetailWorkspace, KnowledgeListWorkspace, KnowledgeRevision, KnowledgeScope, KnowledgeSource, KnowledgeSourceCatalog, ProposeKnowledgeInput } from '@/contracts';
import { ApiError, createIdempotencyKey, errorMessage, getKnowledge, getKnowledgeDetail, getKnowledgeSources, isUncertainMutationError, knowledgeScopeMatches, submitKnowledge, type KnowledgeCommand } from '@/lib/api-client';
import styles from './ReviewedKnowledge.module.css';

type Actor = 'operator_demo' | 'manager_demo';
const date = (value: string) => new Date(value).toLocaleString(undefined, { timeZoneName: 'short' });
const scopeLabel = (scope: KnowledgeScope) => scope.kind === 'business' ? 'Business guidance' : 'Customer staff note';
const sourceKey = (source: Pick<KnowledgeSource, 'kind' | 'id'>) => source.kind + ':' + source.id;
const eligibility = (revision: KnowledgeRevision) => revision.eligibility.eligible ? 'Eligible as context' : (revision.eligibility.reason ?? revision.state).replaceAll('_', ' ').toLowerCase();
const journalKey = (actor: Actor, scope: KnowledgeScope) => 'ambassadors.knowledge.v1.' + actor + '.' + (scope.kind === 'business' ? 'business' : 'customer.' + scope.customerId);
function readSaved(key: string, actor: Actor, scope: KnowledgeScope): KnowledgeCommand | null {
  const raw = localStorage.getItem(key); if (raw === null) return null;
  let command: KnowledgeCommand;
  try { command = JSON.parse(raw); } catch { throw new Error('The saved knowledge request is unreadable. Restore the original browser storage before continuing.'); }
  const input = command?.input;
  const commandScope = command?.action === 'propose' ? command.input.scope : command?.scope;
  const names = command?.action === 'propose' ? ['action', 'input'] : command?.action === 'review' ? ['action', 'input', 'noteId', 'revisionId', 'scope'] : ['action', 'input', 'noteId', 'scope'];
  const fields = ['expectedActorId', 'idempotencyKey', ...(command?.action === 'propose' ? ['title', 'body', 'tags', 'expiresAt', 'scope', 'sourceRefs'] : command?.action === 'correct' ? ['title', 'body', 'tags', 'expiresAt', 'expectedHeadVersion', 'baseRevisionId', 'sourceRefs'] : command?.action === 'review' ? ['expectedHeadVersion', 'decision', 'notes'] : ['expectedHeadVersion', 'currentReviewedRevisionId', 'reason'])];
  if (!command || !['propose', 'correct', 'review', 'retract'].includes(command.action) || !input || input.expectedActorId !== actor || typeof input.idempotencyKey !== 'string' || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 160
    || !knowledgeScopeMatches(commandScope, scope) || Object.keys(command).length !== names.length || Object.keys(command).some(name => !names.includes(name)) || Object.keys(input).length !== fields.length || Object.keys(input).some(name => !fields.includes(name))
    || command.action !== 'propose' && (!command.noteId || !Number.isSafeInteger(command.input.expectedHeadVersion) || command.input.expectedHeadVersion < 1)
    || command.action === 'review' && (!command.revisionId || !['approve', 'reject'].includes(command.input.decision))
    || command.action === 'retract' && !command.input.currentReviewedRevisionId
    || command.action === 'correct' && !command.input.baseRevisionId) throw new Error('The saved knowledge request does not match this actor and scope. Restore the original browser storage before continuing.');
  return command;
}

export function ReviewedKnowledge({ actorId, customerId, customerName, disabled = false }: { actorId: Actor; customerId: string; customerName: string; disabled?: boolean }) {
  const [kind, setKind] = useState<'business' | 'customer'>('business');
  const scope: KnowledgeScope = kind === 'business' ? { kind } : { kind, customerId };
  return <section className={styles.section} aria-label="Reviewed knowledge"><header className={styles.heading}><div><h2>Reviewed knowledge</h2><p>Staff-authored context, with source evidence and separate manager review.</p></div><div className="segmented" role="group" aria-label="Knowledge scope"><button type="button" aria-pressed={kind === 'business'} onClick={() => setKind('business')}>Business guidance</button><button type="button" aria-pressed={kind === 'customer'} onClick={() => setKind('customer')}>Customer staff notes</button></div></header><KnowledgeSession key={actorId + ':' + kind + ':' + customerId} actorId={actorId} scope={scope} customerName={customerName} disabled={disabled} /></section>;
}
function KnowledgeSession({ actorId, scope, customerName, disabled }: { actorId: Actor; scope: KnowledgeScope; customerName: string; disabled: boolean }) {
  const [filter, setFilter] = useState<'all' | 'needs_review' | 'active'>('needs_review');
  const [cursor, setCursor] = useState<string | undefined>();
  const [list, setList] = useState<KnowledgeListWorkspace | null>(null);
  const [detail, setDetail] = useState<KnowledgeDetailWorkspace | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ base: KnowledgeDetailWorkspace | null } | null>(null);
  const [pending, setPending] = useState<KnowledgeCommand | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const alive = useRef(false); const submitting = useRef(false); const read = useRef<AbortController | null>(null); const detailRead = useRef<AbortController | null>(null);
  const key = journalKey(actorId, scope);
  useEffect(() => {
    alive.current = true;
    const restore = () => { try { setPending(readSaved(key, actorId, scope)); setStorageError(null); } catch (reason) { setStorageError(errorMessage(reason)); } };
    restore(); const stored = (event: StorageEvent) => { if (event.key === key || event.key === null) restore(); };
    window.addEventListener('storage', stored);
    return () => { alive.current = false; read.current?.abort(); detailRead.current?.abort(); window.removeEventListener('storage', stored); };
  }, [key, actorId]);
  useEffect(() => {
    const controller = new AbortController(); read.current?.abort(); read.current = controller; setLoading(true); setList(null); setError(null);
    void getKnowledge(scope, filter, cursor, controller.signal).then(result => { if (!controller.signal.aborted) setList(result.data); }).catch(reason => { if (!controller.signal.aborted) setError('The knowledge list could not be refreshed. ' + errorMessage(reason)); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [key, filter, cursor, refresh]);
  useEffect(() => { setDetail(null); if (selected) void loadDetail(selected); return () => detailRead.current?.abort(); }, [selected]);
  async function loadDetail(id: string, before?: number) {
    if (submitting.current) return;
    setDetailError(null); detailRead.current?.abort(); const controller = new AbortController(); detailRead.current = controller; setDetailLoading(true);
    try { const response = await getKnowledgeDetail(id, scope, before, controller.signal); if (!controller.signal.aborted && alive.current) setDetail(previous => before && previous?.head.id === id ? { ...response.data, history: Array.from(new Map([...previous.history, ...response.data.history].map(item => [item.id, item])).values()) } : response.data); }
    catch (reason) { if (!controller.signal.aborted && alive.current) setDetailError(errorMessage(reason)); }
    finally { if (!controller.signal.aborted && alive.current) setDetailLoading(false); }
  }
  async function submit(command: KnowledgeCommand, recovering = false) {
    if (submitting.current || disabled) return;
    try {
      const saved = readSaved(key, actorId, scope);
      if (!recovering && saved) { setPending(saved); setError('A saved knowledge request needs recovery before another action.'); return; }
      if (recovering && JSON.stringify(saved) !== JSON.stringify(command)) throw new Error('The original knowledge request is unavailable. Restore browser storage before recovery.');
      if (!recovering) localStorage.setItem(key, JSON.stringify(command)); setPending(command); setStorageError(null);
    } catch (reason) { setStorageError(errorMessage(reason)); return; }
    submitting.current = true; setBusy(true); setError(null); read.current?.abort(); detailRead.current?.abort();
    try {
      const response = await submitKnowledge(command);
      const saved = readSaved(key, actorId, scope); if (JSON.stringify(saved) === JSON.stringify(command)) localStorage.removeItem(key);
      if (alive.current) { setPending(readSaved(key, actorId, scope)); setSelected(response.data.workspace.head.id); setDetail(response.data.workspace); setDetailError(null); setEditor(null); setReceipt(response.data.receipt.id); setRefresh(value => value + 1); }
    } catch (reason) {
      if (!alive.current) return;
      if (!recovering && !(reason instanceof ApiError && reason.code === 'UNAUTHORIZED') && !isUncertainMutationError(reason)) {
        try { if (JSON.stringify(readSaved(key, actorId, scope)) === JSON.stringify(command)) localStorage.removeItem(key); setPending(readSaved(key, actorId, scope)); } catch (failure) { setStorageError(errorMessage(failure)); }
      }
      setError(errorMessage(reason));
    } finally { submitting.current = false; if (alive.current) { setBusy(false); setLoading(false); setDetailLoading(false); } }
  }
  const blocked = disabled || busy || Boolean(pending || storageError);
  const identity = () => ({ expectedActorId: actorId, idempotencyKey: createIdempotencyKey('knowledge') });
  return <>
    <p className={styles.note}>{scope.kind === 'business' ? 'Organization-wide business guidance.' : 'Staff notes for ' + customerName + ' only.'} These notes are context, not customer-confirmed facts or executable policy.</p>
    <div className={styles.toolbar}><div className="segmented" role="group" aria-label="Knowledge status">{(['needs_review', 'active', 'all'] as const).map(value => <button type="button" key={value} aria-pressed={filter === value} disabled={busy} onClick={() => { setFilter(value); setCursor(undefined); setSelected(null); setEditor(null); }}>{value === 'needs_review' ? 'Needs review' : value === 'active' ? 'Active context' : 'All statuses / history'}</button>)}</div><button type="button" className="button button-secondary" disabled={busy || disabled} onClick={() => { setRefresh(value => value + 1); if (selected) void loadDetail(selected); }}>Refresh knowledge</button>{actorId === 'operator_demo' && <button type="button" className="button button-primary" disabled={blocked} onClick={() => setEditor({ base: null })}>Propose note</button>}</div>
    {error && <p className="error-text" role="alert">{error}</p>}{storageError && <p className="error-text" role="alert">{storageError}</p>}
    {pending && <div className={styles.recovery} role="status"><strong>A saved knowledge request needs recovery.</strong><p>Recover the original {pending.action} request before making another change.</p><button type="button" className="button button-secondary" disabled={busy || disabled || Boolean(storageError)} onClick={() => void submit(pending, true)}>Recover saved knowledge request</button></div>}
    {receipt && <p className={styles.note} role="status">Saved knowledge receipt {receipt}</p>}
    {editor && <KnowledgeEditor key={editor.base?.head.id ?? 'new'} actorId={actorId} scope={scope} base={editor.base} disabled={blocked} onCancel={() => setEditor(null)} onSave={command => void submit(command)} />}
    <div className={styles.layout}><div>{loading && <p role="status">Loading knowledge…</p>}{list && <><p className={styles.note}>Snapshot {date(list.asOf)} · {list.counts.heads} {list.counts.heads === 1 ? 'note' : 'notes'} in this view · {list.counts.needsReview} need review · {list.counts.active} active. Showing {list.heads.length} on this page.</p><ul className={styles.list}>{list.heads.map(head => <li key={head.id}><button type="button" aria-label={'Open note ' + head.latestRevision.title} disabled={busy || disabled} aria-pressed={selected === head.id} onClick={() => { setSelected(head.id); setEditor(null); }}><strong>{head.latestRevision.title}</strong><span>{head.pendingRevision ? 'Pending revision ' + head.pendingRevision.revision : head.latestRevision.state}{head.currentReviewedRevision && ' · reviewed revision ' + head.currentReviewedRevision.revision}</span><small>Updated {date(head.updatedAt)}</small></button></li>)}</ul>{!list.heads.length && <p>No notes match this scope and status.</p>}<div className={styles.actions}>{cursor && <button type="button" className="button button-secondary" onClick={() => setCursor(undefined)}>First page</button>}{list.hasMore && list.nextCursor && <button type="button" className="button button-secondary" disabled={loading} onClick={() => { setCursor(list.nextCursor!); setSelected(null); }}>Next notes</button>}</div></>}</div><div>{detailLoading && <p role="status">Refreshing selected note…</p>}{detailError && <p className="error-text" role="alert">{detailError} {detail ? 'Showing the last verified note snapshot; actions need a fresh read.' : 'Note detail is unavailable.'}</p>}{detail && <KnowledgeDetail key={detail.head.id + ':' + detail.head.version} detail={detail} canPropose={actorId === 'operator_demo'} canReview={actorId === 'manager_demo'} disabled={blocked || detailLoading || Boolean(detailError)} onCorrect={() => setEditor({ base: detail })} onEarlier={() => void loadDetail(detail.head.id, detail.nextBeforeRevision!)} onReview={(decision, notes) => detail.pendingRevision && void submit({ action: 'review', noteId: detail.head.id, revisionId: detail.pendingRevision.id, scope, input: { ...identity(), expectedHeadVersion: detail.head.version, decision, notes } })} onRetract={reason => detail.currentReviewedRevision && void submit({ action: 'retract', noteId: detail.head.id, scope, input: { ...identity(), expectedHeadVersion: detail.head.version, currentReviewedRevisionId: detail.currentReviewedRevision.id, reason } })} />}</div></div>
  </>;
}

function KnowledgeEditor({ actorId, scope, base, disabled, onCancel, onSave }: { actorId: Actor; scope: KnowledgeScope; base: KnowledgeDetailWorkspace | null; disabled: boolean; onCancel: () => void; onSave: (command: KnowledgeCommand) => void }) {
  const original = base ? [base.pendingRevision, base.currentReviewedRevision, ...base.history].find(item => item?.id === base.head.latestRevision.id) ?? base.currentReviewedRevision : null;
  const [title, setTitle] = useState(original?.title ?? ''); const [body, setBody] = useState(original?.body ?? ''); const [tags, setTags] = useState(original?.tags.join(', ') ?? '');
  const [expires, setExpires] = useState(() => { const value = new Date(Date.now() + 30 * 86400000); value.setMinutes(value.getMinutes() - value.getTimezoneOffset()); return value.toISOString().slice(0, 16); });
  const [catalog, setCatalog] = useState<KnowledgeSourceCatalog | null>(null); const [sources, setSources] = useState<KnowledgeSource[]>([]); const [chosen, setChosen] = useState<string[]>([]); const [error, setError] = useState<string | null>(null); const [loading, setLoading] = useState(false);
  const read = useRef<AbortController | null>(null);
  async function load(cursor?: string) {
    read.current?.abort(); const controller = new AbortController(); read.current = controller; setLoading(true);
    try { const result = await getKnowledgeSources(scope, cursor, controller.signal); if (!controller.signal.aborted) { setCatalog(result.data); setSources(previous => cursor ? Array.from(new Map([...previous, ...result.data.sources].map(source => [sourceKey(source), source])).values()) : result.data.sources); setError(null); } }
    catch (reason) { if (!controller.signal.aborted) setError(errorMessage(reason)); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }
  useEffect(() => { void load(); return () => read.current?.abort(); }, []);
  const selected = sources.filter(source => chosen.includes(sourceKey(source)));
  const tagList = tags.split(',').map(value => value.trim()).filter(Boolean);
  const expiry = Date.parse(expires);
  const ready = tagList.length <= 6 && tagList.every(tag => tag.length <= 40) && expiry > Date.now() && expiry <= Date.now() + 90 * 86400000 && !disabled && !loading && !error && title.trim().length > 0 && body.trim().length >= 10 && selected.length >= 1 && selected.length <= 5 && Number.isFinite(Date.parse(expires));
  return <form className={styles.editor} aria-label="Knowledge proposal" onSubmit={event => {
    event.preventDefault(); if (!ready) return;
    const content = { expectedActorId: actorId, idempotencyKey: createIdempotencyKey('knowledge'), title: title.trim(), body: body.trim(), tags: tagList, expiresAt: new Date(expires).toISOString(), sourceRefs: selected.map(source => ({ kind: source.kind, id: source.id, expectedRevision: source.revision })) };
    if (base) onSave({ action: 'correct', noteId: base.head.id, scope, input: { ...content, expectedHeadVersion: base.head.version, baseRevisionId: base.head.latestRevision.id } });
    else onSave({ action: 'propose', input: { ...content, scope } as ProposeKnowledgeInput });
  }}><h3>{base ? 'Propose correction' : 'Propose note'} · {scopeLabel(scope)}</h3>{base && <p className={styles.note}>Correcting latest revision {base.head.latestRevision.revision}; text starts from revision {original?.revision ?? 'not available'}. The current reviewed revision stays until a correction is approved.</p>}<label>Title<input value={title} maxLength={120} required disabled={disabled} onChange={event => setTitle(event.target.value)} /></label><label>Staff-authored context<textarea value={body} minLength={10} maxLength={1200} required disabled={disabled} onChange={event => setBody(event.target.value)} /></label><div className={styles.fields}><label>Tags · up to 6, comma separated<input value={tags} disabled={disabled} onChange={event => setTags(event.target.value)} /></label><label>Expires · your time zone<input type="datetime-local" value={expires} required disabled={disabled} onChange={event => setExpires(event.target.value)} /></label></div><fieldset disabled={disabled || loading}><legend>Supporting sources · choose 1–5</legend>{sources.map(source => <label className={styles.source} key={sourceKey(source)}><input type="checkbox" checked={chosen.includes(sourceKey(source))} disabled={!chosen.includes(sourceKey(source)) && chosen.length >= 5} onChange={event => setChosen(previous => event.target.checked ? [...previous, sourceKey(source)] : previous.filter(value => value !== sourceKey(source)))} /><span><strong>{source.label}</strong><small>{source.kind.replaceAll('_', ' ')} · {source.trust.replaceAll('_', ' ')} · recorded {date(source.recordedAt)}<br />Source {source.id} · revision {source.revision}</small></span></label>)}{loading && <p role="status">Loading supporting sources…</p>}{catalog?.hasMore && catalog.nextCursor && <button type="button" className="button button-secondary" onClick={() => void load(catalog.nextCursor!)}>More sources</button>}{!loading && !sources.length && <p>No supported canonical sources are available in this scope.</p>}</fieldset>{error && <p className="error-text" role="alert">{error} <button type="button" className="button button-secondary" disabled={disabled || loading} onClick={() => void load()}>Retry sources</button></p>}<p className={styles.note}>This is staff-authored guidance. Approval makes it eligible as context; it does not change customer facts or operational permissions. Expiry must be within 90 days.</p><div className={styles.actions}><button type="button" className="button button-secondary" disabled={disabled} onClick={onCancel}>Cancel note</button><button type="submit" className="button button-primary" disabled={!ready}>Submit for manager review</button></div></form>;
}
function Revision({ revision }: { revision: KnowledgeRevision }) {
  return <article className={styles.revision}><h4>{revision.title} · revision {revision.revision}</h4><p className={styles.note}>{scopeLabel(revision.scope)} · {revision.state} · {eligibility(revision)} · context only</p><p className={styles.body}>{revision.body}</p><p className={styles.note}>Staff author {revision.author.actorId} · {date(revision.author.recordedAt)}<br />Expires {date(revision.expiresAt)}</p>{revision.review && <p className={styles.note}>Manager {revision.review.actorId} · {revision.review.decision} · {date(revision.review.decidedAt)}<br />{revision.review.notes}</p>}{revision.retraction && <p className={styles.note}>Retracted {date(revision.retraction.retractedAt)} · {revision.retraction.reason}</p>}<details><summary>Source evidence and revision details</summary><ul>{revision.sources.map(source => <li key={sourceKey(source)}>{source.label} · {source.trust.replaceAll('_', ' ')}<small>{source.id} · revision {source.revision} · {date(source.recordedAt)}</small></li>)}</ul><p>Source validity: {revision.sourceValidity.status} · checked {date(revision.sourceValidity.checkedAt)}</p>{revision.sourceValidity.invalidRefs.map(source => <p key={sourceKey(source)}>{source.kind} {source.id} · {source.reason}</p>)}<p>Revision {revision.id}{revision.supersedesRevisionId && ' · replaces ' + revision.supersedesRevisionId}</p></details></article>;
}
function KnowledgeDetail({ detail, canPropose, canReview, disabled, onCorrect, onReview, onRetract, onEarlier }: { detail: KnowledgeDetailWorkspace; canPropose: boolean; canReview: boolean; disabled: boolean; onCorrect: () => void; onReview: (decision: 'approve' | 'reject', notes: string) => void; onRetract: (reason: string) => void; onEarlier: () => void }) {
  const [notes, setNotes] = useState(''); const [checked, setChecked] = useState(false); const [reason, setReason] = useState('');
  const canApprove = !disabled && checked && notes.trim().length >= 10 && detail.pendingRevision?.sourceValidity.status === 'current' && Date.parse(detail.pendingRevision.expiresAt) > Date.now();
  return <section className={styles.detail} aria-label="Selected knowledge note"><header className={styles.heading}><h3>Note detail</h3>{canPropose && <button type="button" className="button button-secondary" disabled={disabled || Boolean(detail.pendingRevision)} onClick={onCorrect}>Propose correction</button>}</header><p className={styles.note}>Note snapshot {date(detail.asOf)}</p>{detail.currentReviewedRevision && <div><h3>Current reviewed revision</h3><Revision revision={detail.currentReviewedRevision} /></div>}{detail.pendingRevision && <div><h3>Pending review · inactive</h3><Revision revision={detail.pendingRevision} />{canReview && <form onSubmit={event => { event.preventDefault(); if (canApprove) onReview('approve', notes.trim()); }}><label>Manager review notes<textarea value={notes} minLength={10} maxLength={2000} required disabled={disabled} onChange={event => setNotes(event.target.value)} /></label><label className={styles.source}><input type="checkbox" checked={checked} disabled={disabled} onChange={event => setChecked(event.target.checked)} /><span>I reviewed this revision, its sources and expiry. Approval adds context only, not customer-confirmed facts or executable policy.</span></label><div className={styles.actions}><button type="button" className="button button-secondary" disabled={disabled || !checked || notes.trim().length < 10} onClick={() => onReview('reject', notes.trim())}>Reject context</button><button type="submit" className="button button-primary" disabled={!canApprove}>Approve for context</button></div></form>}</div>}{canReview && detail.currentReviewedRevision && !detail.currentReviewedRevision.retraction && <details><summary>Retract reviewed context</summary><p className={styles.note}>Retract this exact reviewed revision. No older revision is restored.</p><label>Retraction reason<textarea value={reason} minLength={10} maxLength={2000} disabled={disabled} onChange={event => setReason(event.target.value)} /></label><button type="button" className="button button-secondary" disabled={disabled || reason.trim().length < 10} onClick={() => onRetract(reason.trim())}>Retract context</button></details>}<details className={styles.history}><summary>Revision history · {detail.history.length} loaded</summary>{detail.history.map(revision => <Revision key={revision.id} revision={revision} />)}{!detail.history.length && <p>No older revisions.</p>}{detail.hasMoreHistory && detail.nextBeforeRevision && <button type="button" className="button button-secondary" disabled={disabled} onClick={onEarlier}>Load earlier revisions</button>}</details></section>;
}
