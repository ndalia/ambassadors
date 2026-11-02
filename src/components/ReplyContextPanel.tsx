'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Save } from 'lucide-react';
import { useDemoSession } from './DemoSessionProvider';
import { CustomerExperienceControl } from './CustomerExperienceControl';
import { ApiError, applyCustomerReplyContext, createIdempotencyKey, errorMessage, getCustomerReplyContext, isStaffPersona, isUncertainMutationError } from '../lib/api-client';
import type { CustomerReply, CustomerReplyContextPatch, CustomerReplyContextReceipt, CustomerReplyContextWorkspace } from '../contracts';
import styles from './ReplyContextPanel.module.css';

type Command = { expectedReplyVersion: number; expectedContextRevision: number; patch: CustomerReplyContextPatch; idempotencyKey: string };
export type ReplyContextOperation = { command: Command; state: 'sending' | 'unknown' | 'conflict' | 'applied'; receipt?: CustomerReplyContextReceipt };
export type ReplyContextOperationUpdate = (current: ReplyContextOperation | undefined) => ReplyContextOperation | undefined;
export const replyContextKey = (customerId: string, replyId: string) => JSON.stringify([customerId, replyId]);
type Current = CustomerReplyContextWorkspace['current'];
type Draft = { preferredStyles: string; preferredColors: string; size: string; budget: string; notes: string };
const labels = { preferredStyles: 'Preferred styles', preferredColors: 'Preferred colors', size: 'Size', budgetCents: 'Budget', notes: 'Context notes' };
const fields = Object.keys(labels) as (keyof CustomerReplyContextPatch)[];
const blockedReasons = { OPERATOR_REQUIRED: 'Read-only. An Operator can apply context changes.', ALREADY_APPLIED: 'This reply already has a saved context application.', CONSENT_WITHDRAWN: 'Customer consent is no longer active. Context cannot be applied from this reply.', CONTACT_CHANGED: 'The original verified Telegram contact changed. Context cannot be applied from this reply.', FEATURE_DISABLED: 'Reply-linked context changes are disabled. Saved evidence remains available.' };
const tokens = (value: string) => [...new Set(value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean))];
function draftFrom(current: Current, patch: CustomerReplyContextPatch = {}): Draft {
  const value = { ...current, ...patch };
  return { preferredStyles: value.preferredStyles.join(', '), preferredColors: value.preferredColors.join(', '), size: value.size, budget: (value.budgetCents / 100).toFixed(2), notes: value.notes };
}
function changes(current: Current, draft: Draft): CustomerReplyContextPatch {
  const patch: CustomerReplyContextPatch = {};
  const preferredStyles = tokens(draft.preferredStyles), preferredColors = tokens(draft.preferredColors);
  if (JSON.stringify(preferredStyles) !== JSON.stringify(current.preferredStyles)) patch.preferredStyles = preferredStyles;
  if (JSON.stringify(preferredColors) !== JSON.stringify(current.preferredColors)) patch.preferredColors = preferredColors;
  if (draft.size.trim() !== current.size) patch.size = draft.size.trim();
  const budgetCents = Math.round(Number(draft.budget) * 100);
  if (budgetCents !== current.budgetCents) patch.budgetCents = budgetCents;
  if (draft.notes !== current.notes && draft.notes.trim() !== current.notes) patch.notes = draft.notes.trim();
  return patch;
}
function invalidDraft(draft: Draft, patch: CustomerReplyContextPatch): string | null {
  if (tokens(draft.preferredStyles).length > 12 || tokens(draft.preferredColors).length > 12 || [...tokens(draft.preferredStyles), ...tokens(draft.preferredColors)].some((value) => value.length > 40)) return 'Use at most 12 styles and 12 colors, each at most 40 characters.';
  if (!draft.size.trim() || draft.size.trim().length > 12) return 'Size must contain 1 to 12 characters.';
  if (!/^\d+(\.\d{1,2})?$/.test(draft.budget) || Number(draft.budget) > 10000) return 'Budget must be between $0.00 and $10,000.00, with at most two decimals.';
  if (patch.notes !== undefined && patch.notes.length > 2000) return 'Replacement context notes must be at most 2,000 characters. Unchanged existing notes can be preserved.';
  return null;
}
function valueLabel(field: keyof CustomerReplyContextPatch, value: unknown): string {
  if (field === 'budgetCents' && typeof value === 'number') return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value / 100);
  if (Array.isArray(value)) return value.join(', ') || 'None';
  return String(value ?? '') || 'Empty';
}
function Diff({ before, after, names }: { before: CustomerReplyContextPatch; after: CustomerReplyContextPatch; names: (keyof CustomerReplyContextPatch)[] }) {
  return <dl className={styles.diff}>{names.map((field) => <div key={field}><dt>{labels[field]}</dt><dd><span>Before</span><p>{valueLabel(field, before[field])}</p><span>After</span><p>{valueLabel(field, after[field])}</p></dd></div>)}</dl>;
}

export function ReplyContextPanel({ reply, customerId, operation, updateOperation }: { reply: CustomerReply; customerId: string; operation?: ReplyContextOperation; updateOperation: (update: ReplyContextOperationUpdate) => void }) {
  const { authMode, persona, refreshCustomers, customers } = useDemoSession();
  const skincare = Boolean(customers?.find(customer => customer.id === customerId)?.beauty);
  const visibleFields = skincare ? fields.filter(field => field === 'budgetCents' || field === 'notes') : fields;
  const [workspace, setWorkspace] = useState<CustomerReplyContextWorkspace | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const active = useRef(false), busyRef = useRef(false), sequence = useRef(0);
  const operationRef = useRef(operation); operationRef.current = operation;
  const updateRef = useRef(updateOperation); updateRef.current = updateOperation;
  const scope = persona + ':' + customerId + ':' + reply.id;
  const currentScope = useRef(scope); currentScope.current = scope;
  const refresh = useCallback(async (explicit = false) => {
    if (!isStaffPersona(persona) || reply.customerId !== customerId || busyRef.current) return;
    const request = ++sequence.current;
    setLoading(true); setReadError(null); setReviewed(false);
    try {
      const result = await getCustomerReplyContext(reply.id);
      if (!active.current || currentScope.current !== scope || sequence.current !== request) return;
      if (result.data.customerId !== customerId || result.data.replyId !== reply.id || result.data.receipt && (result.data.receipt.customerId !== customerId || result.data.receipt.replyId !== reply.id)) throw new ApiError('INVALID_RESPONSE', 'The context evidence does not match this customer and reply.');
      const held = operationRef.current;
      setWorkspace(result.data);
      setDraft(draftFrom(result.data.current, held && held.state !== 'applied' ? held.command.patch : {}));
      if (result.data.receipt) setWriteError(null);
      if (result.data.receipt && held) updateRef.current((current) => current ? { ...current, state: 'applied', receipt: result.data.receipt! } : current);
      else if (explicit && held?.state === 'conflict') { updateRef.current(() => undefined); setWriteError(null); }
    } catch (reason) { if (active.current && currentScope.current === scope && sequence.current === request) setReadError(errorMessage(reason)); }
    finally { if (active.current && currentScope.current === scope && sequence.current === request) setLoading(false); }
  }, [persona, reply.id, reply.customerId, customerId, scope]);
  useEffect(() => { active.current = true; void refresh(); return () => { active.current = false; sequence.current++; }; }, [refresh]);

  const current = workspace?.replyId === reply.id && workspace.customerId === customerId ? workspace.current : null;
  const receipt = workspace?.receipt ?? operation?.receipt;
  const pending = operation?.state === 'unknown' || operation?.state === 'sending';
  const conflict = operation?.state === 'conflict';
  const canStartExperience = persona === 'operator_demo' && receipt?.customerId === customerId && receipt.replyId === reply.id && !pending && !conflict;
  const patch = current && draft ? changes(current, draft) : {};
  if (skincare) { delete patch.preferredStyles; delete patch.preferredColors; delete patch.size; }
  const changedFields = fields.filter((field) => field in patch);
  const validation = draft ? invalidDraft(draft, patch) : null;
  const canEdit = persona === 'operator_demo' && workspace?.canApply && !receipt && !pending && !conflict && !loading && !busy;
  const ready = canEdit && reviewed && changedFields.length > 0 && !validation && !readError;
  function edit(field: keyof Draft, value: string) { setDraft((current) => current ? { ...current, [field]: value } : current); setReviewed(false); setWriteError(null); }
  const observation = `Reply from ${reply.customerName} (${reply.receivedAt}; ${reply.id}): ${reply.text}`;
  const appendedNotes = draft ? [draft.notes, observation].filter(Boolean).join('\n\n') : '';
  async function apply(replay?: Command) {
    if (persona !== 'operator_demo' || busyRef.current || loading || (!replay && !ready) || (replay && operation?.state !== 'unknown')) return;
    if (!workspace || !current) return;
    const command = replay ?? { expectedReplyVersion: workspace.replyVersion, expectedContextRevision: current.revision, patch, idempotencyKey: createIdempotencyKey('reply-context') };
    const update = updateRef.current;
    update(() => ({ command, state: 'sending' }));
    busyRef.current = true; sequence.current++; setBusy(true); setReviewed(false); setWriteError(null);
    try {
      const result = await applyCustomerReplyContext(reply.id, command);
      if (result.data.customerId !== customerId || result.data.replyId !== reply.id) throw new ApiError('INVALID_RESPONSE', 'The context receipt does not match this customer and reply.');
      update((held) => held?.command.idempotencyKey === command.idempotencyKey ? { command, state: 'applied', receipt: result.data } : held);
      if (!active.current || currentScope.current !== scope) return;
      setWorkspace((previous) => previous ? { ...previous, receipt: result.data, canApply: false, blockedReason: 'ALREADY_APPLIED' } : previous);
      busyRef.current = false;
      void refresh();
      if (refreshCustomers) void refreshCustomers();
    } catch (reason) {
      const uncertain = isUncertainMutationError(reason);
      const changed = reason instanceof ApiError && reason.code === 'CONFLICT';
      update((held) => held?.command.idempotencyKey !== command.idempotencyKey || held.state === 'applied' ? held : uncertain || changed ? { command, state: uncertain ? 'unknown' : 'conflict' } : undefined);
      if (active.current && currentScope.current === scope) setWriteError(uncertain ? 'The context application outcome is not confirmed. Recover the original request or refresh its saved evidence.' : changed ? 'The reply or customer context changed. Refresh context, then explicitly review the proposed changes again.' : errorMessage(reason));
    } finally { busyRef.current = false; if (active.current && currentScope.current === scope) setBusy(false); }
  }
  if (!isStaffPersona(persona)) return null;
  if (reply.customerId !== customerId) return <p role="alert">This reply does not belong to the selected customer.</p>;
  return <section className={styles.section} aria-label="Reply-linked customer context"><header className={styles.heading}><div><div className="eyebrow">REPLY EVIDENCE</div><h3>Use what the customer told you.</h3><p>Review specific profile changes against the incoming message. Applying context leaves the reply's review status unchanged.</p></div><button className="button button-secondary" type="button" disabled={loading || busy || operation?.state === 'sending'} onClick={() => void refresh(true)}><RefreshCw size={13} />Refresh context</button></header>
    {readError && <p className={styles.error} role="alert">{readError}</p>}{writeError && <p className={styles.error} role="alert">{writeError}</p>}
    {loading && <p className={styles.message} role="status">Reading current customer context…</p>}
    {current ? <>
      <div className={styles.comparison}><article className={styles.evidence} aria-label="Incoming reply evidence"><h4>Verified incoming reply</h4><blockquote>{reply.text}</blockquote><small>{reply.customerName} · {new Date(reply.receivedAt).toLocaleString()}</small><code>Reply {reply.id} · version {workspace!.replyVersion}</code></article><article className={styles.current} aria-label="Current saved context"><h4>Current saved context</h4><small>Revision {current.revision} · as of this read</small><dl>{visibleFields.map((field) => <div key={field}><dt>{labels[field]}</dt><dd>{valueLabel(field, current[field])}</dd></div>)}</dl></article></div>
      {receipt ? <><article className={styles.receipt} aria-label="Saved reply context receipt"><h4>Context application recorded</h4><p>This immutable record shows the changes applied from this reply. Current saved context is shown separately above.</p><Diff before={receipt.previousValues} after={receipt.patch} names={receipt.appliedFields} /><small>By {receipt.appliedBy === 'operator_demo' ? 'Operator' : receipt.appliedBy} · {new Date(receipt.appliedAt).toLocaleString()}</small><code>Receipt {receipt.id} · context {receipt.previousContextRevision} → {receipt.contextRevision} · reply version {receipt.replyVersion}</code></article>{canStartExperience && <section className={styles.section} aria-label="Follow-up customer experience"><h4>Queue a fresh customer experience</h4><p className={styles.message}>{authMode === 'supabase' || skincare ? 'This separately queues recommendations from saved customer context, purchase history, and feedback. The customer’s messaging choices still apply.' : 'This is a separate Telegram workflow using the customer’s current authorized preferences, purchase history, and feedback. Customer-confirmed styles and colors may take precedence over profile edits. The customer’s messaging choices determine whether a message can be sent.'}</p><CustomerExperienceControl customerId={reply.customerId} customerName={reply.customerName} persona={persona} hosted={authMode === 'supabase'} disabled={loading || busy || Boolean(readError) || Boolean(writeError)} /></section>}</> : <>
        {pending && <div className={styles.notice}><h4>Held request · context revision {operation!.command.expectedContextRevision} · reply version {operation!.command.expectedReplyVersion}</h4><p>Recovery keeps these original versions. The comparison uses the current saved values displayed above.</p><p>{operation?.state === 'sending' ? 'The original context application is still in progress.' : 'The original patch, revisions and key are held until the outcome is confirmed.'}</p><Diff before={current} after={operation!.command.patch} names={fields.filter((field) => field in operation!.command.patch)} />{persona === 'operator_demo' ? <button className="button button-secondary" type="button" disabled={busy || loading || operation?.state !== 'unknown'} onClick={() => void apply(operation!.command)}>Recover same context request</button> : <p>Read-only. An Operator can recover the original request.</p>}</div>}
        {conflict && <p className={styles.notice} role="alert">The saved versions changed. Refresh context before another application, then review the before/after changes again. Proposed fields remain available for comparison.</p>}
        {workspace!.blockedReason && <p className={styles.message}>{blockedReasons[workspace!.blockedReason]}</p>}
        {persona === 'operator_demo' && workspace!.canApply && draft && <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void apply(); }}><h4>Proposed profile changes</h4><p className={styles.message}>Only changed fields will be saved. Preferences are chosen by you; the reply is not parsed automatically.</p><div className={styles.inputs}>{!skincare && <><label>Proposed styles<input value={draft.preferredStyles} disabled={!canEdit} onChange={(event) => edit('preferredStyles', event.target.value)} /><small>Comma-separated, up to 12.</small></label><label>Proposed colors<input value={draft.preferredColors} disabled={!canEdit} onChange={(event) => edit('preferredColors', event.target.value)} /><small>Comma-separated, up to 12.</small></label><label>Proposed size<input value={draft.size} maxLength={12} disabled={!canEdit} onChange={(event) => edit('size', event.target.value)} /></label></>}<label>Proposed budget ($)<input type="number" min="0" max="10000" step="0.01" value={draft.budget} disabled={!canEdit} onChange={(event) => edit('budget', event.target.value)} /></label></div><label>Proposed context notes<textarea value={draft.notes} disabled={!canEdit} onChange={(event) => edit('notes', event.target.value)} /><small>{draft.notes.length}/2000 · unchanged legacy notes are preserved in full.</small></label><div className={styles.actions}><button className="button button-secondary" type="button" disabled={!canEdit || appendedNotes.length > 2000} onClick={() => edit('notes', appendedNotes)}>Append attributed reply observation</button>{appendedNotes.length > 2000 && <small>Appending this full reply would exceed 2,000 characters. Edit a concise observation explicitly.</small>}</div>
          <div aria-label="Proposed context diff"><h4>Review before / after</h4>{changedFields.length ? <Diff before={current} after={patch} names={changedFields} /> : <p className={styles.message}>No changes proposed.</p>}</div>{validation && <p className={styles.error} role="alert">{validation}</p>}<label className={styles.check}><input type="checkbox" checked={reviewed} disabled={!canEdit || !changedFields.length || Boolean(validation)} onChange={(event) => setReviewed(event.target.checked)} /><span>I reviewed this reply and the exact before/after changes.</span></label><button className="button button-primary" type="submit" disabled={!ready}><Save size={14} />{busy ? 'Applying context…' : 'Apply context changes'}</button>
        </form>}
      </>}
    </> : !loading && <p className={styles.message}>Current context is unavailable. Refresh context to try again.</p>}
  </section>;
}
