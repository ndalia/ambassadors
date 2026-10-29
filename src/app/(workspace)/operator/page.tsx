'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { PageTitle } from '@/components/PageTitle';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { createIdempotencyKey, errorMessage, getCatalog, getCases, getCustomer, getCustomers, getPlaybooks, getRun, isStaffPersona, notifyWorkflowChanged, resolveCase, type DataMode } from '@/lib/api-client';
import type { AgentRun, Customer, HumanCase, Playbook, Product } from '@/contracts';

export default function Operator() {
  const { persona } = useDemoSession();
  const [cases, setCases] = useState<HumanCase[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [run, setRun] = useState<AgentRun | null>(null);
  const [dataMode, setDataMode] = useState<DataMode>('unknown');
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resolution, setResolution] = useState('');
  const [evidence, setEvidence] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const resolutionKeys = useRef(new Map<string, { signature: string; key: string }>());

  const refreshQueue = useCallback(async () => {
    if (persona !== 'operator_demo') {
      setCases([]);
      setCustomers([]);
      setProducts([]);
      setPlaybooks([]);
      setRun(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [caseResult, customerResult, productResult, playbookResult] = await Promise.all([
        getCases(),
        getCustomers(),
        getCatalog(),
        getPlaybooks(),
      ]);
      setCases(caseResult.data);
      setCustomers(customerResult.data);
      setProducts(productResult.data);
      setPlaybooks(playbookResult.data);
      setDataMode(caseResult.dataMode);
      setSelectedCaseId((current) => current && caseResult.data.some((item) => item.id === current)
        ? current
        : (caseResult.data.find((item) => item.state !== 'resolved') ?? caseResult.data[0])?.id ?? null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [persona]);

  useEffect(() => {
    void refreshQueue();
    window.addEventListener('ambassadors:workflow-updated', refreshQueue);
    return () => window.removeEventListener('ambassadors:workflow-updated', refreshQueue);
  }, [refreshQueue]);

  const selectedCase = cases.find((item) => item.id === selectedCaseId) ?? null;
  const customer = selectedCase ? customers.find((item) => item.id === selectedCase.customerId) : undefined;
  const product = selectedCase ? products.find((item) => item.id === selectedCase.productId) : undefined;
  const casePlaybooks = selectedCase ? playbooks.filter((item) => item.sourceCaseId === selectedCase.id) : [];

  useEffect(() => {
    setResolution('');
    setEvidence('');
    setDetailError(null);
    setRun(null);
    if (!selectedCase || dataMode !== 'live_demo') return;
    let active = true;
    setDetailLoading(true);
    getRun(selectedCase.runId)
      .then((response) => { if (active) setRun(response.data); })
      .catch((reason) => { if (active) setDetailError(errorMessage(reason)); })
      .finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [selectedCaseId, selectedCase?.runId, dataMode]);

  async function submitResolution(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedCase || !resolution.trim() || !evidence.trim() || dataMode !== 'live_demo') return;
    const signature = resolution.trim() + '\n' + evidence.trim();
    const previous = resolutionKeys.current.get(selectedCase.id);
    const idempotencyKey = previous?.signature === signature ? previous.key : createIdempotencyKey('case-resolve');
    resolutionKeys.current.set(selectedCase.id, { signature, key: idempotencyKey });
    setSubmitting(true);
    setError(null);
    try {
      const response = await resolveCase(selectedCase.id, {
        operatorId: 'operator_demo',
        resolution: resolution.trim(),
        storeId: 'SF-STORE',
        evidence: evidence.trim(),
        idempotencyKey,
      });
      setCases((current) => current.map((item) => item.id === response.data.id ? response.data : item));
      const [runResult, playbookResult] = await Promise.all([
        getRun(response.data.runId),
        getPlaybooks(),
      ]);
      setRun(runResult.data);
      setPlaybooks(playbookResult.data);
      notifyWorkflowChanged();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <PageTitle
        eyebrow="MANAGED HUMAN EXECUTION"
        title="When automation stops, the work doesn't."
        description="Review the persisted failure trace, complete the simulated fulfillment, and record evidence for manager review."
      />
      {!persona && <div className="notice" role="status">Choose Operator under View as to load the case queue.</div>}
      {persona && persona !== 'operator_demo' && <div className="notice" role="status">Choose Operator under View as to resolve a case.</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {persona === 'operator_demo' && (
        <>
          <div className="data-toolbar">
            <span className={dataMode === 'live_demo' ? 'source-badge live' : 'source-badge'}>
              {dataMode === 'live_demo' ? 'Persisted operator queue' : dataMode === 'seeded' ? 'Seeded sample queue · resolution disabled' : 'Data source not reported'}
            </span>
          </div>
          {loading ? <div className="panel loading-state" role="status">Loading cases and customer context…</div> : !cases.length ? (
            <div className="panel empty-state">No human cases are recorded. Complete a customer request that needs operator help to create one.</div>
          ) : (
            <div className="operator-layout">
              <section className="panel case-list-panel">
                <div className="eyebrow">CASES</div>
                <h2>Operator inbox</h2>
                <div className="case-list">
                  {cases.map((item) => (
                    <button
                      className="case-select"
                      type="button"
                      key={item.id}
                      aria-pressed={selectedCaseId === item.id}
                      onClick={() => setSelectedCaseId(item.id)}
                    >
                      <span className="case-dot" aria-hidden="true" />
                      <span><strong>{item.summary}</strong><small>{item.failureCode} · {item.state} · {item.customerId}</small></span>
                    </button>
                  ))}
                </div>
              </section>
              {selectedCase && (
                <section className="panel case-detail">
                  <div className="eyebrow">CASE CONTEXT</div>
                  <h2>{selectedCase.summary}</h2>
                  <div className="workflow-ids"><span>Case <code>{selectedCase.id}</code></span><span>Run <code>{selectedCase.runId}</code></span></div>
                  <div className="case-context-grid">
                    <div><small>Customer</small><strong>{customer?.name ?? selectedCase.customerId}</strong></div>
                    <div><small>Product</small><strong>{product?.name ?? selectedCase.productId}</strong></div>
                    <div><small>Failure</small><strong>{selectedCase.failureCode}</strong></div>
                    <div><small>Suggested location</small><strong>{selectedCase.locationSuggestion ?? 'Not provided'}</strong></div>
                  </div>
                  {detailLoading && <p className="muted-small" role="status">Loading persisted run trace…</p>}
                  {detailError && <p className="error-text" role="alert">{detailError}</p>}
                  {dataMode === 'seeded' && <div className="notice">This case is sample data. It has no persisted run or resolution, and write actions are disabled.</div>}
                  {run && (
                    <div className="trace-panel">
                      <h3>Persisted action trace</h3>
                      <ol className="event-list">
                        {run.events.map((event) => <li key={event.id}><span>{event.type.replaceAll('_', ' ')}</span><strong>{event.summary}</strong><small>{new Date(event.timestamp).toLocaleString()}</small></li>)}
                      </ol>
                    </div>
                  )}
                  {selectedCase.state === 'resolved' ? (
                    <div className="success-panel" role="status">
                      <strong>Operator resolution persisted.</strong>
                      <p>{selectedCase.resolution}</p>
                      <p>Evidence: {selectedCase.evidence}</p>
                      {run?.receiptId && <p>Receipt ID: <code>{run.receiptId}</code></p>}
                      {selectedCase.operatorMinutes !== undefined && <small className="muted-small">Database RPC elapsed estimate: {selectedCase.operatorMinutes} minute(s); this is not measured operator UI time.</small>}
                    </div>
                  ) : (
                    <form className="resolution-form" onSubmit={submitResolution}>
                      <div className="eyebrow">COMPLETE SIMULATED FULFILLMENT</div>
                      <button className="button button-secondary" type="button" onClick={() => {
                        setResolution('Fulfill the consented demo order from SF-STORE under Northline standing policy for orders up to $100.');
                        setEvidence('Demo policy review: SF-STORE fulfillment only, order value at most $100, and existing product-scoped customer consent required. The server validates current stock and consent before creating the receipt.');
                      }}>Use demo resolution notes</button>
                      <label>Store location
                        <select value="SF-STORE" disabled aria-label="Store location">
                          <option value="SF-STORE">SF-STORE · only location accepted by this API</option>
                        </select>
                      </label>
                      <label>Resolution
                        <textarea value={resolution} onChange={(event) => setResolution(event.target.value)} minLength={10} maxLength={2000} required placeholder="Describe how the consented order was completed under existing policy." />
                      </label>
                      <label>Evidence from operator
                        <textarea value={evidence} onChange={(event) => setEvidence(event.target.value)} minLength={10} maxLength={2000} required placeholder="Record what you confirmed about stock, the linked customer consent, and policy limits." />
                      </label>
                      <button className="button button-primary" type="submit" disabled={dataMode !== 'live_demo' || submitting || resolution.trim().length < 10 || evidence.trim().length < 10}>
                        {submitting ? 'Saving resolution…' : 'Complete resolution and propose playbook'}
                      </button>
                      {dataMode !== 'live_demo' && <small className="muted-small">Resolution requires the isolated persisted demo database.</small>}
                    </form>
                  )}
                  {casePlaybooks.map((item) => (
                    <div className="playbook-summary" key={item.id}>
                      <div className="eyebrow">PROPOSED LEARNING</div>
                      <strong>{item.code.replaceAll('_', ' ')}</strong>
                      <p>{item.description}</p>
                      <span className="tag">{item.status} · {item.enabled ? 'enabled' : 'not active'}</span>
                      <p>Scope: max {'$' + (item.constraints.maxOrderValueCents / 100).toFixed(2)} · store stock at least {item.constraints.storeStockGte} · customer consent required: {item.constraints.customerConsentRequired ? 'yes' : 'no'}.</p>
                      <Link className="inline-link" href="/intelligence">Manager review in Intelligence <span aria-hidden="true">→</span></Link>
                    </div>
                  ))}
                </section>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}
