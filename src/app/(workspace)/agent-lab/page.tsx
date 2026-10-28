'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, BadgeCheck, Lock, ShieldCheck, ShoppingBag, Sparkles } from 'lucide-react';
import { PageTitle } from '@/components/PageTitle';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { errorMessage, getAgentCard, getCatalog, getCustomer, getCustomers, getDashboard, isStaffPersona } from '@/lib/api-client';
import { buildAgentRequest, previewProposals, summarizeAgentCard, type AgentCardSummary } from '@/lib/client/agent-lab';
import type { Customer, Product } from '@/contracts';

export default function AgentLab() {
  const { persona } = useDemoSession();
  const [card, setCard] = useState<AgentCardSummary | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [budgetDollars, setBudgetDollars] = useState('');
  const [styles, setStyles] = useState<string[]>([]);
  const [a2aRequests, setA2aRequests] = useState<{ count: number; live: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getAgentCard()
      .then((value) => {
        if (!active) return;
        const summary = summarizeAgentCard(value);
        setCard(summary);
        setCardError(summary ? null : 'The Agent Card endpoint did not return a recognisable card.');
      })
      .catch((reason) => { if (active) setCardError(errorMessage(reason)); });
    getCatalog().then((result) => { if (active) setProducts(result.data); }).catch(() => { /* proposals preview stays empty */ });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    setError(null);
    setA2aRequests(null);
    if (!persona) { setCustomers([]); return; }
    let active = true;
    const load = isStaffPersona(persona)
      ? getCustomers().then((result) => result.data)
      : getCustomer(persona).then((result) => [result.data]);
    load.then((list) => {
      if (!active) return;
      setCustomers(list);
      setCustomerId((current) => list.some((item) => item.id === current) ? current : list[0]?.id ?? null);
    }).catch((reason) => { if (active) setError(errorMessage(reason)); });
    if (isStaffPersona(persona)) {
      getDashboard().then((result) => { if (active) setA2aRequests({ count: result.data.a2aRequests, live: result.dataMode === 'live_demo' }); }).catch(() => { /* metric is optional here */ });
    }
    return () => { active = false; };
  }, [persona]);

  const customer = customers.find((item) => item.id === customerId) ?? null;

  useEffect(() => {
    if (!customer) return;
    setBudgetDollars(String(Math.round(customer.budgetCents / 100)));
    setStyles(customer.preferredStyles.slice(0, 2));
  }, [customer]);

  const request = useMemo(() => customer ? buildAgentRequest(customer, Number(budgetDollars) * 100, styles) : null, [customer, budgetDollars, styles]);
  const proposals = useMemo(() => request ? previewProposals(products, request) : [], [products, request]);
  const budgetClamped = Boolean(customer && Number(budgetDollars) * 100 > customer.budgetCents);
  const skill = card?.skills.find((item) => item.id === 'recommend_and_prepare_cart');

  return (
    <>
      <PageTitle
        eyebrow="PERSONAL AGENT CHANNEL"
        title="A governed path for agent customers."
        description="Personal agents reach the business over A2A with a customer-issued delegation. They can ask for proposals; only the customer can approve a purchase."
      />
      <div className="notice" role="note"><strong>Simulation.</strong> This page reads the real published Agent Card, but it does not send an A2A request: calls require a customer delegation token that must never be exposed to the browser. Verify the protocol with the official-client scripts in <code>scripts/verify-a2a.mjs</code>.</div>
      {error && <div className="error-banner" role="alert">{error}</div>}

      <div className="agent-grid">
        <section className="panel" aria-labelledby="card-title">
          <div className="panel-heading">
            <div><div className="eyebrow">Published Agent Card · live</div><h2 id="card-title">{card?.name ?? 'Agent Card'}</h2></div>
            {card && <span className="status-tag status-approved"><BadgeCheck size={12} aria-hidden="true" /> Read from /api/a2a/agent-card</span>}
          </div>
          {cardError && <p className="error-text" role="alert">{cardError}</p>}
          {!card && !cardError && <p className="loading-state" role="status">Reading the Agent Card…</p>}
          {card && (
            <>
              <p className="agent-description">{card.description}</p>
              <dl className="scope-list">
                <div><dt>Endpoint</dt><dd>{card.interfaceUrl ?? 'Not declared'}</dd></div>
                <div><dt>Protocol</dt><dd>A2A {card.protocolVersion ?? '—'} · JSON-RPC</dd></div>
                <div><dt>Streaming</dt><dd>{card.streaming === undefined ? 'Not declared' : card.streaming ? 'Supported' : 'No'}</dd></div>
                <div><dt>Auth</dt><dd>{card.securityScheme ?? 'Not declared'} (bearer delegation)</dd></div>
                <div><dt>Card version</dt><dd>{card.version}</dd></div>
              </dl>
              {skill && <div className="skill-card"><small>Skill · {skill.id}</small><strong>{skill.name}</strong><p>{skill.description}</p></div>}
            </>
          )}
        </section>

        <section className="panel" aria-labelledby="boundary-title">
          <div className="eyebrow">Approval boundary</div>
          <h2 id="boundary-title">What the agent may and may not do</h2>
          <ul className="boundary-list">
            <li className="allowed"><Sparkles size={15} aria-hidden="true" /><div><strong>Request proposals</strong><small>Within the delegated customer&apos;s budget and stated styles.</small></div></li>
            <li className="allowed"><ShieldCheck size={15} aria-hidden="true" /><div><strong>Read the customer&apos;s own profile</strong><small>Only with a fresh, unexpired delegation for that customer.</small></div></li>
            <li className="denied"><Lock size={15} aria-hidden="true" /><div><strong>Mint purchase consent</strong><small>Consent is issued only to the signed-in customer.</small></div></li>
            <li className="denied"><ShoppingBag size={15} aria-hidden="true" /><div><strong>Complete a purchase alone</strong><small>Every proposal returns <code>requiresCustomerApproval: true</code>.</small></div></li>
          </ul>
          <div className="protocol-status">
            <span className="source-badge live">Agent Card · read live</span>
            <span className="source-badge">A2A send · not from browser</span>
            {a2aRequests !== null && <span className="source-badge">{a2aRequests.count} A2A {a2aRequests.count === 1 ? 'request' : 'requests'} {a2aRequests.live ? 'recorded' : '· illustrative sample'}</span>}
          </div>
        </section>
      </div>

      <section className="panel agent-builder" aria-labelledby="builder-title">
        <div className="panel-heading">
          <div><div className="eyebrow">Structured request · simulation, not sent</div><h2 id="builder-title">Compose a personal-agent brief</h2></div>
        </div>
        {!persona && <p className="empty-state">Choose a customer persona (their own agent) or a staff persona in the header to compose a brief.</p>}
        {persona && !customer && !error && <p className="loading-state" role="status">Loading customer profile…</p>}
        {customer && request && (
          <div className="builder-layout">
            <div className="builder-form">
              {customers.length > 1 && (
                <label>Delegating customer
                  <select value={customer.id} onChange={(event) => setCustomerId(event.target.value)}>
                    {customers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
              )}
              {customers.length === 1 && <p className="muted-small">Delegating customer: <strong>{customer.name}</strong> (your own agent)</p>}
              <label>Budget cap (USD)
                <input type="number" inputMode="numeric" min={0} step={1} value={budgetDollars} onChange={(event) => setBudgetDollars(event.target.value)} aria-describedby="budget-hint" />
                <small className="field-hint" id="budget-hint">{budgetClamped ? `Capped at the customer's $${(customer.budgetCents / 100).toFixed(0)} budget — an agent cannot raise it.` : `Up to the customer's $${(customer.budgetCents / 100).toFixed(0)} budget.`}</small>
              </label>
              <fieldset className="style-picker">
                <legend>Preferred styles</legend>
                {customer.preferredStyles.map((style) => (
                  <label key={style} className="style-option">
                    <input type="checkbox" checked={styles.includes(style)} onChange={(event) => setStyles((current) => event.target.checked ? [...current, style] : current.filter((item) => item !== style))} />
                    {style}
                  </label>
                ))}
              </fieldset>
              <div className="locked-scope"><Lock size={13} aria-hidden="true" /> <span><code>customerApprovalRequired: true</code> is fixed by the skill and cannot be changed.</span></div>
            </div>
            <div className="builder-output">
              <small className="field-hint">Data part for skill <code>recommend_and_prepare_cart</code></small>
              <pre className="code-panel" aria-label="Structured request JSON">{JSON.stringify(request, null, 2)}</pre>
              <div className="proposal-preview">
                <div className="eyebrow">Catalog preview · computed in this browser</div>
                {proposals.length ? (
                  <ol>
                    {proposals.map((item) => (
                      <li key={item.productId}><span>{item.name}</span><code>${(item.priceCents / 100).toFixed(2)}</code><small>matches {item.matched.join(', ')}</small></li>
                    ))}
                  </ol>
                ) : <p className="empty-state">No catalog items match these styles within this budget.</p>}
                <p className="muted-small">This is not an agent response. A real reply comes from the A2A server, and any purchase still needs the customer&apos;s approval in their own experience.</p>
                <Link className="inline-link" href={'/customers/' + customer.id}>Open {customer.name.split(' ')[0]}&apos;s customer experience <ArrowRight size={14} aria-hidden="true" /></Link>
              </div>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
