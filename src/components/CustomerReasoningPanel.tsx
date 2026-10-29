'use client';

import { BrainCircuit } from 'lucide-react';
import type { CustomerTaskReasoning, Product } from '@/contracts';

type Props = { reasoning?: CustomerTaskReasoning; products: Product[]; busy: boolean; disabled: boolean; error: string | null; onGenerate: () => Promise<void> };

export function CustomerReasoningPanel({ reasoning, products, busy, disabled, error, onGenerate }: Props) {
  const result = reasoning?.status === 'ready' ? reasoning.result : undefined;
  const generating = busy || reasoning?.status === 'generating';
  return <section className="panel customer-reasoning" aria-label="AI customer analysis">
    <div className="panel-heading"><div><div className="eyebrow">LIVE AI ANALYSIS</div><h2>Understand the customer. Choose the next move.</h2></div>
      {result && <span className="tag">{result.metadata.model}</span>}
    </div>
    {generating && <p className="loading-state" role="status">Analyzing this customer's profile and eligible products…</p>}
    {!reasoning && !generating && <p>Generate a reasoned customer summary and a personal message from the eligible recommendations.</p>}
    {error && <div className="error-banner" role="alert">{error}</div>}
    {reasoning?.status === 'failed' && <div className="error-banner" role="alert">AI analysis failed{reasoning.errorCode ? ': ' + reasoning.errorCode : '.'}</div>}
    {reasoning?.status === 'unknown' && <div className="notice" role="status">The AI request outcome is not confirmed. Refresh its status before starting another request.</div>}
    {!result && <button className="button button-primary" type="button" disabled={disabled || generating || Boolean(reasoning)} onClick={() => void onGenerate()}><BrainCircuit size={15} />{generating ? 'Generating AI analysis…' : 'Generate AI analysis'}</button>}
    {result && <>
      <p className="reasoning-summary">{result.summary}</p>
      <div className="eyebrow">PERSONALIZED MESSAGE</div><div className="outreach-message"><p>{result.message}</p></div>
      <h3>Product reasoning</h3><ol className="recommendation-list">{result.candidateRationales.map((candidate) => <li key={candidate.productId}><div><strong>{products.find((product) => product.id === candidate.productId)?.name ?? candidate.productId}</strong><small>{candidate.rationale}</small></div><span>${(candidate.priceCents / 100).toFixed(2)}</span></li>)}</ol>
      <details className="reasoning-metadata"><summary>Generation details</summary><dl className="scope-list"><div><dt>Model</dt><dd>{result.metadata.model}</dd></div><div><dt>Response</dt><dd>{result.metadata.responseId}</dd></div><div><dt>Input tokens</dt><dd>{result.metadata.inputTokens.toLocaleString()}</dd></div><div><dt>Output tokens</dt><dd>{result.metadata.outputTokens.toLocaleString()}</dd></div><div><dt>Saved</dt><dd>{new Date(reasoning!.updatedAt).toLocaleString()}</dd></div></dl></details>
    </>}
  </section>;
}
