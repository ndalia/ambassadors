'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Plus, Save } from 'lucide-react';
import { PageTitle } from '@/components/PageTitle';
import { PagedCustomerDirectory } from '@/components/PagedCustomerDirectory';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { PurchaseHistoryRows } from '@/components/PurchaseHistoryRows';
import { ZapierMerchantOrders } from '@/components/ZapierMerchantOrders';
import { ZapierCustomerSource } from '@/components/ZapierCustomerSource';
import { ApiError, createCustomerContext, createIdempotencyKey, errorMessage, getCatalog, getCustomerContext, isStaffPersona, updateCustomerContext } from '@/lib/api-client';
import { productVisuals } from '@/fixtures/product-visuals';
import type { CustomerContextInput, CustomerContextView, Product } from '@/contracts';

type Form = { name: string; size: string; budget: string; styles: string; colors: string; notes: string; consented: boolean; routineInterests: string; productPreferences: string };
const blank: Form = { name: '', size: '', budget: '', styles: '', colors: '', notes: '', consented: false, routineInterests: '', productPreferences: '' };
function values(view: CustomerContextView): Form { return { name: view.customer.name, size: view.customer.size, budget: (view.customer.budgetCents / 100).toFixed(2), styles: view.customer.preferredStyles.join(', '), colors: view.customer.preferredColors.join(', '), notes: view.notes, consented: view.customer.consented, routineInterests: view.customer.beauty?.routineInterests.join(', ') ?? '', productPreferences: view.customer.beauty?.productPreferences.join(', ') ?? '' }; }
function tokens(value: string): string[] { return [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))]; }

export default function CustomersPage() {
  const { authMode, persona, customers, selectedCustomerId, selectCustomer, refreshCustomers } = useDemoSession();
  const router = useRouter();
  const [view, setView] = useState<CustomerContextView | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [creating, setCreating] = useState(false);
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [contextConflict, setContextConflict] = useState(false);
  const [reload, setReload] = useState(0);
  const saveKey = useRef<{ signature: string; key: string } | null>(null);
  const saveSequence = useRef(0);
  const active = useRef(false);
  const scope = persona + ':' + selectedCustomerId;
  const currentScope = useRef(scope); currentScope.current = scope;
  const canEdit = isStaffPersona(persona);
  const beautyMode = Boolean(view?.customer.beauty) || creating && customers.some(customer => customer.beauty);

  useEffect(() => {
    active.current = true; saveSequence.current++; saveKey.current = null; setSaving(false); setContextConflict(false);
    return () => { active.current = false; saveSequence.current++; };
  }, [scope]);
  useEffect(() => { if (persona) void getCatalog().then((result) => setCatalog(result.data)).catch(() => {}); }, [persona]);
  useEffect(() => {
    if (!persona || !selectedCustomerId || creating) return;
    let active = true;
    setLoading(true); setError(null); setSaved(false);
    getCustomerContext(selectedCustomerId).then((result) => {
      if (active) { setView(result.data); setForm(values(result.data)); setContextConflict(false); }
    }).catch((reason) => { if (active) setError(errorMessage(reason)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [persona, selectedCustomerId, creating, reload]);

  async function choose(id: string) { saveSequence.current++; setSaving(false); setCreating(false); setSaved(false); await selectCustomer(id); }
  function addCustomer() { saveSequence.current++; setSaving(false); setContextConflict(false); setCreating(true); setView(null); setForm(blank); setError(null); setSaved(false); saveKey.current = null; }
  function reloadSavedContext() { saveSequence.current++; saveKey.current = null; setSaving(false); setReload((value) => value + 1); }
  function field<K extends keyof Form>(name: K, value: Form[K]) { setForm((current) => ({ ...current, [name]: value })); setSaved(false); }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canEdit || saving || contextConflict || (!creating && view?.customer.id !== selectedCustomerId)) return;
    const request = ++saveSequence.current;
    const isCurrent = () => active.current && currentScope.current === scope && saveSequence.current === request;
    const input = { name: form.name.trim(), size: beautyMode ? view?.customer.size ?? 'N/A' : form.size.trim(), budgetCents: Math.round(Number(form.budget) * 100), preferredStyles: tokens(form.styles), preferredColors: tokens(form.colors), notes: form.notes.trim(), consented: form.consented, ...(beautyMode ? { beauty: { routineInterests: tokens(form.routineInterests), productPreferences: tokens(form.productPreferences) } } : {}) };
    const signature = JSON.stringify({ customerId: creating ? 'new' : view?.customer.id, revision: view?.revision, ...input });
    if (saveKey.current?.signature !== signature) saveKey.current = { signature, key: createIdempotencyKey('customer-context') };
    setSaving(true); setError(null);
    try {
      const payload: CustomerContextInput = { ...input, idempotencyKey: saveKey.current.key };
      const result = creating ? await createCustomerContext(payload) : await updateCustomerContext(view!.customer.id, { ...payload, expectedRevision: view!.revision });
      if (!isCurrent()) return;
      setView(result.data); setForm(values(result.data)); setCreating(false); setSaved(true); saveKey.current = null;
      await refreshCustomers(); if (isCurrent()) await selectCustomer(result.data.customer.id);
    } catch (reason) { if (isCurrent()) { const conflict = reason instanceof ApiError && reason.code === 'CONFLICT'; setContextConflict(conflict); setError(conflict ? 'Newer customer context has been saved. Your unsaved edits are still here.' : errorMessage(reason)); } }
    finally { if (isCurrent()) setSaving(false); }
  }
  const styleSuggestions = [...new Set(catalog.flatMap((product) => product.tags))].sort();
  const colorSuggestions = [...new Set(catalog.map((product) => product.color))].sort();

  return <>
    <div className="customer-page-heading"><PageTitle eyebrow="CUSTOMERS" title="Customers" description="Find a customer, inspect their relationship, and update confirmed preferences." />{canEdit && <button className="button button-primary" type="button" onClick={addCustomer}><Plus size={15} />Add customer</button>}</div>
    {authMode === 'supabase' && <p className="muted-small">Organization-wide directory. Selecting a customer opens their profile.</p>}
    <div className="customer-management">{authMode === 'supabase' && canEdit ? <PagedCustomerDirectory key={persona} actorId={persona!} selectedCustomerId={creating ? '' : selectedCustomerId} onChoose={id => void choose(id)} refreshRevision={Number(saved)} /> : <section className="customer-directory" aria-label="Customer list"><div className="directory-heading"><strong>{customers.length} {authMode === 'supabase' ? 'loaded profiles' : 'customers'}</strong></div>{customers.map((customer) => <button key={customer.id} className="directory-person" type="button" aria-pressed={!creating && selectedCustomerId === customer.id} onClick={() => void choose(customer.id)}><span className="avatar">{customer.name.split(' ').map((part) => part[0]).join('').slice(0, 2)}</span><span><strong>{customer.name}</strong><small>{(customer.beauty?.routineInterests ?? customer.preferredStyles).slice(0, 2).join(' · ')}</small></span></button>)}</section>}
      <section className="panel customer-context-editor"><div className="panel-heading"><div><div className="eyebrow">{creating ? 'NEW CUSTOMER' : 'CUSTOMER PROFILE'}</div><h2>{creating ? 'Add a customer' : view?.customer.name ?? 'Customer context'}</h2></div>{view && <button className="button button-secondary" type="button" onClick={async () => { if (await selectCustomer(view.customer.id)) router.push(authMode === 'supabase' ? '/customers/' + encodeURIComponent(view.customer.id) : '/agent-lab'); }}>{authMode === 'supabase' ? 'Open relationship' : 'Open conversation'} <ArrowRight size={14} /></button>}</div>
        {error && <div className="error-banner" role="alert">{error}{contextConflict && <><p>Reloading saved context replaces your unsaved edits. Copy anything you want to keep before reloading.</p><button className="button button-secondary" type="button" disabled={loading} onClick={reloadSavedContext}>Reload saved context</button></>}</div>}{loading && <p className="loading-state" role="status">Loading customer context…</p>}
        {!loading && (creating || view) && <form className="customer-context-form" onSubmit={save}><div className="form-two-up"><label>Name<input value={form.name} onChange={(event) => field('name', event.target.value)} required maxLength={120} disabled={!canEdit} autoComplete="name" /></label>{!beautyMode && <label>Size<input value={form.size} onChange={(event) => field('size', event.target.value)} required maxLength={20} disabled={!canEdit} placeholder="M" /></label>}</div>
          <label>Budget ($)<input type="number" min="1" step="0.01" value={form.budget} onChange={(event) => field('budget', event.target.value)} required disabled={!canEdit} placeholder="150.00" /></label>
          {!beautyMode && <><label>Preferred styles<input value={form.styles} onChange={(event) => field('styles', event.target.value)} required disabled={!canEdit} placeholder="minimal, wide-leg, classic" /><small>Use commas to separate styles. Catalog styles: {styleSuggestions.join(', ')}.</small></label>
          <label>Preferred colors<input value={form.colors} onChange={(event) => field('colors', event.target.value)} required disabled={!canEdit} placeholder="cream, navy, black" /><small>Catalog colors: {colorSuggestions.join(', ')}.</small></label></>}
          {beautyMode && <><label>Routine interests<input value={form.routineInterests} onChange={(event) => field('routineInterests', event.target.value)} disabled={!canEdit} placeholder="hydration, lip-care" /><small>Separate explicitly shared interests with commas.</small></label><label>Product preferences<input value={form.productPreferences} onChange={(event) => field('productPreferences', event.target.value)} disabled={!canEdit} placeholder="fragrance-free, lightweight" /></label>{view?.customer.beauty && <p className="muted-small">VIP early access: {view.customer.beauty.vipEarlyAccess ? 'Eligible' : 'Not eligible'} · {view.customer.beauty.source} · saved {new Date(view.customer.beauty.updatedAt).toLocaleString()}. Benefit eligibility is managed by the brand source.</p>}</>}
          <label>Customer context<textarea value={form.notes} onChange={(event) => field('notes', event.target.value)} rows={4} disabled={!canEdit} maxLength={4000} placeholder="What should their Ambassador know? Include goals, an occasion, constraints, or recent conversation context." /></label>
          <label className="context-consent"><input type="checkbox" checked={form.consented} onChange={(event) => field('consented', event.target.checked)} disabled={!canEdit} /><span>Customer agreed to use this context with OpenAI for recommendations.</span></label>
          <div className="launch-row">{canEdit && <button className="button button-primary" type="submit" disabled={saving || contextConflict}><Save size={14} />{saving ? 'Saving…' : creating ? 'Create customer' : 'Save context'}</button>}{saved && <span className="success-text" role="status">Context saved. Recommendations updated.</span>}{!canEdit && <span className="muted-small">Switch to Operator or Manager to edit customer context.</span>}</div>
        </form>}
        {authMode !== 'supabase' && !creating && !loading && view?.customer.id === selectedCustomerId && <ZapierCustomerSource key={(persona ?? 'loading') + ':' + selectedCustomerId} customer={view.customer} />}
        {authMode !== 'supabase' && !creating && !loading && view?.customer.id === selectedCustomerId && <ZapierMerchantOrders customer={view.customer} />}
        {view && <section className="customer-purchase-history"><div className="section-heading"><h2>Recent purchases</h2>{authMode !== 'supabase' && <a className="inline-link" href={'/shop/' + encodeURIComponent(view.customer.id)} target="_blank" rel="noreferrer">Open customer storefront ↗</a>}</div><p className="muted-small">Messages: {view.messagePreference === 'proactive' ? 'Recommendations and updates' : view.messagePreference === 'transactional' ? 'Order updates only' : 'No messages'}</p>{view.purchaseHistory.length ? <PurchaseHistoryRows purchases={view.purchaseHistory} /> : <p className="muted-small">No purchases recorded yet.</p>}</section>}
        {view && view.recommendations.length > 0 && <section className="context-matches"><div className="section-heading"><h2>Matches from loaded profile</h2><span className="muted-small">Context revision {view.revision} · feedback revision {view.feedbackRevision}</span></div><div className="context-match-grid">{view.recommendations.slice(0, 3).map((match) => { const visual = productVisuals[match.product.id]; return <article key={match.product.id}>{visual?.imageUrl && <img src={visual.imageUrl} alt={visual.imageAlt} />}<div><strong>{match.product.name}</strong><span>${(match.product.priceCents / 100).toFixed(2)}</span><p>{match.reason}</p><details className="match-factors"><summary>How this was ranked · {match.score}</summary><dl>{Object.entries(match.factors).map(([factor, value]) => <div key={factor}><dt>{factor}</dt><dd>{String(value)}</dd></div>)}</dl></details></div></article>; })}</div></section>}
      </section>
    </div>
  </>;
}
