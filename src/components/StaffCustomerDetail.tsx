'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowUpRight, MessagesSquare, Shirt, Sparkles } from 'lucide-react';
import { PurchaseHistoryRows } from './PurchaseHistoryRows';
import { RelationshipAgentPanel } from './RelationshipAgentPanel';
import { PageTitle } from '@/components/PageTitle';
import { getCustomerContext, getCustomerRecommendationFeedback, errorMessage } from '@/lib/api-client';
import { productVisuals } from '@/fixtures/product-visuals';
import { SavedRecommendationFeedback } from '@/components/RecommendationFeedback';
import type { CustomerContextView, RecommendationFeedbackWorkspace } from '@/contracts';

export function StaffCustomerDetail({ customerId, actorId, disabled = false, hosted = false }: { customerId: string; actorId?: 'operator_demo' | 'manager_demo'; disabled?: boolean; hosted?: boolean }) {
  const [view, setView] = useState<CustomerContextView | null>(null);
  const [feedback, setFeedback] = useState<RecommendationFeedbackWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let sequence = 0;
    let inFlight = false;
    setView(null); setFeedback(null); setError(null);
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      const request = ++sequence;
      try {
        const [result, choices] = await Promise.all([getCustomerContext(customerId), getCustomerRecommendationFeedback(customerId)]);
        if (!active || request !== sequence) return;
        if (result.data.customer.id !== customerId || result.data.feedbackRevision !== choices.data.revision) throw new Error('Customer feedback and recommendations changed while loading. Waiting for a matching snapshot.');
        setView(result.data); setFeedback(choices.data); setError(null);
      } catch (reason) { if (active && request === sequence) setError(errorMessage(reason)); }
      finally { inFlight = false; }
    };
    void refresh();
    const interval = window.setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    return () => { active = false; window.clearInterval(interval); };
  }, [customerId]);

  if (!view) return error ? <div className="error-banner" role="alert">{error}</div> : <p className="loading-state" role="status">Loading customer relationship…</p>;
  const customer = view.customer;
  return <div className="staff-customer-detail">
    <div className="staff-customer-heading"><PageTitle eyebrow="CUSTOMER RELATIONSHIP" title={customer.name} description="Their preferences, recent orders, and a personal edit shaped by the context they’ve shared." />{!hosted && <a className="button button-primary" href={'/shop/' + encodeURIComponent(customer.id)} target="_blank" rel="noreferrer">Open storefront <ArrowUpRight size={15} /></a>}</div>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {actorId && <RelationshipAgentPanel customerId={customerId} actorId={actorId} disabled={disabled} hosted={hosted} />}
    <section className="staff-profile-overview"><div className="staff-profile-initials">{customer.name.split(' ').map((part) => part[0]).join('').slice(0, 2)}</div><div><div className="eyebrow">PERSONAL PREFERENCES</div><h2>{(customer.beauty?.routineInterests ?? customer.preferredStyles).join(' · ')}</h2><p>{!customer.beauty && <>Size {customer.size} <span>·</span> </>}${(customer.budgetCents / 100).toFixed(0)} budget <span>·</span> {(customer.beauty?.productPreferences ?? customer.preferredColors).join(', ')}</p>{customer.beauty && <p>{customer.beauty.vipEarlyAccess ? 'VIP early access eligible' : 'Public-release access'} · {customer.beauty.source} · saved {new Date(customer.beauty.updatedAt).toLocaleString()}</p>}</div>{!hosted && <Link href="/agent-lab" className="button button-secondary"><MessagesSquare size={14} />Open conversation</Link>}</section>
    <div className="staff-profile-columns"><section className="staff-profile-context"><div className="eyebrow">CUSTOMER CONTEXT</div><h2>What matters to {customer.name.split(' ')[0]}</h2><p>{view.notes || 'No additional context has been saved.'}</p><dl className="scope-list"><div><dt>Messages</dt><dd>{view.messagePreference === 'proactive' ? 'Recommendations and updates' : view.messagePreference === 'transactional' ? 'Order updates only' : 'No messages'}</dd></div><div><dt>AI recommendations</dt><dd>{customer.consented ? 'Permission granted' : 'Permission needed'}</dd></div></dl><Link className="inline-link" href="/customers">Edit customer context →</Link></section>
      <section className="staff-profile-orders"><div className="eyebrow">RECENT ACTIVITY</div><h2>Recent purchases</h2>{view.purchaseHistory.length ? <PurchaseHistoryRows purchases={view.purchaseHistory} limit={5} /> : <p>No purchases recorded yet. Their storefront is ready when they find a favorite.</p>}</section></div>
    {feedback && <SavedRecommendationFeedback workspace={feedback} staff />}
    <section className="staff-personal-edit"><div className="section-heading"><div><div className="eyebrow">CURRENT RECOMMENDATIONS</div><h2>A personal edit for {customer.name.split(' ')[0]}</h2></div><span className="muted-small">Feedback revision {view.feedbackRevision} · explicit likes add at most 12 points</span></div><div className="staff-edit-grid">{view.recommendations.slice(0, 6).map((match) => {
      const visual = productVisuals[match.product.id];
      return <article key={match.product.id}><div className="staff-edit-photo">{visual?.imageUrl ? <img src={visual.imageUrl} alt={visual.imageAlt} /> : match.product.beauty ? <Sparkles size={60} strokeWidth={.7} /> : <Shirt size={60} strokeWidth={.7} />}</div><div className="staff-edit-item-copy"><div><h3>{match.product.name}</h3><strong>${(match.product.priceCents / 100).toFixed(2)}</strong></div><p>{match.reason}</p><details><summary>Why this ranks · {match.score}</summary><dl>{Object.entries(match.factors).map(([factor, value]) => <div key={factor}><dt>{factor === 'feedback' ? 'Explicit feedback (0–12)' : factor}</dt><dd>{String(value)}</dd></div>)}</dl></details></div></article>;
    })}</div></section>
  </div>;
}
