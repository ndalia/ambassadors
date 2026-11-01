'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ZapierCatalogSource, ZapierCatalogUpdateReceipt } from '../contracts';
import { ApiError, errorMessage, getZapierCatalogSource, isStaffPersona } from '../lib/api-client';
import { useDemoSession } from './DemoSessionProvider';
import styles from './MerchantCatalogWorkspace.module.css';

const dateLabel = (value: string | null) => !value ? 'No source update recorded' : Number.isNaN(Date.parse(value)) ? 'Time not reported' : new Date(value).toLocaleString();
const fieldNames = { priceCents: 'Price', isSale: 'Sale status', tags: 'Tags', beauty: 'Skincare attributes' };
const reasons: Record<NonNullable<ZapierCatalogUpdateReceipt['reason']>, string> = { SOURCE_EVENT_NOT_NEWER: 'This source event is not newer than the last accepted update.', REVISION_MISMATCH: 'The product source revision changed before this event was applied.', EVENT_TIME_IN_FUTURE: 'The source update time is in the future.', CATALOG_DRIFT: 'Current product values differ from the saved source baseline.' };
export function MerchantCatalogWorkspace() {
  const { authMode, persona } = useDemoSession();
  if (!isStaffPersona(persona)) return null;
  return <CatalogSession key={persona} manager={persona === 'manager_demo'} hosted={authMode === 'supabase'} />;
}
function CatalogSession({ manager, hosted }: { manager: boolean; hosted: boolean }) {
  const [source, setSource] = useState<ZapierCatalogSource | null>(null);
  const [productId, setProductId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const alive = useRef(false); const inFlight = useRef(false); const queued = useRef(false); const blocked = useRef(false); const sequence = useRef(0);
  const refreshLatest = useRef<(explicit?: boolean) => Promise<void>>(async () => {});
  const refresh = useCallback(async (explicit = false) => {
    if (document.hidden || inFlight.current) { if (explicit) queued.current = true; return; }
    if (blocked.current && !explicit) return;
    inFlight.current = true; queued.current = false; setLoading(true); const request = ++sequence.current;
    try { const result = await getZapierCatalogSource(); if (alive.current && sequence.current === request) { setSource(result.data); setError(null); blocked.current = false; } }
    catch (reason) { if (alive.current && sequence.current === request) { setError(reason instanceof ApiError && reason.code === 'NOT_CONFIGURED' ? 'Catalog source updates are not configured for this workspace.' : errorMessage(reason)); if (reason instanceof ApiError && ['NOT_CONFIGURED', 'UNAUTHORIZED'].includes(reason.code)) blocked.current = true; } }
    finally { inFlight.current = false; if (alive.current) { setLoading(false); if (queued.current && !document.hidden) { queued.current = false; void refreshLatest.current(true); } } }
  }, []);
  refreshLatest.current = refresh;
  useEffect(() => {
    alive.current = true; void refresh(true); const interval = window.setInterval(() => { void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(true); }; document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; sequence.current++; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
  async function copy(value: string, label: string) { try { await navigator.clipboard.writeText(value); if (alive.current) setNotice(label + ' copied.'); } catch { if (alive.current) setNotice('Select and copy the displayed text.'); } }
  const selected = source?.products.find((entry) => entry.product.id === productId);
  const sample = selected ? JSON.stringify({ eventId: '<stable source event ID>', productId: selected.product.id, occurredAt: '<source updated_at with timezone>', expectedRevision: selected.revision, patch: { priceCents: selected.product.priceCents, isSale: selected.product.isSale, tags: selected.product.tags, ...(selected.product.beauty ? { beauty: { routineStep: selected.product.beauty.routineStep, benefits: selected.product.beauty.benefits, features: selected.product.beauty.features } } : {}) } }, null, 2) : '';
  return <section className={styles.panel} aria-label="Merchant catalog source"><header className={styles.heading}><div><div className="eyebrow">CURRENT PRODUCT VALUES</div><h2>Catalog</h2><p>Current saved product facts and prices.</p></div><button className="button button-secondary" type="button" disabled={loading} onClick={() => void refresh(true)}>{loading ? 'Checking…' : 'Refresh catalog'}</button></header>
    {error && <p className={styles.error} role="alert">{error}{source ? ' The last successful snapshot remains below.' : ' Catalog values and update history are unavailable.'}</p>}{notice && <p className={styles.note} role="status">{notice}</p>}
    {!source ? <p className={styles.note} role="status">{loading ? 'Loading catalog values…' : 'No verified catalog snapshot is available.'}</p> : <>
      <p className={styles.note}>{!hosted && <>{source.enabled ? source.configured ? 'Catalog updates enabled' : 'Configuration required' : 'Catalog updates disabled'} · </>}Showing {Math.min(source.products.length, 200)} of {source.total} products.</p>
      <div className={styles.scroll} tabIndex={0} role="region" aria-label="Current catalog products"><table><thead><tr><th>Product / mapping ID</th><th>Price</th><th>Sale status</th><th>Tags</th><th>Source revision / updated</th></tr></thead><tbody>{source.products.slice(0, 200).map(({ product, revision, lastSourceAt }) => <tr key={product.id}><td><strong>{product.name}</strong><small>{product.category}{product.beauty ? ' · ' + product.beauty.routineStep : ' · ' + product.color}</small><code>{product.id}</code></td><td>{new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(product.priceCents / 100)}</td><td>{product.isSale ? 'On sale' : 'Regular price'}</td><td>{product.tags.length ? product.tags.join(', ') : 'No tags'}</td><td><strong>Revision {revision}</strong><small>{dateLabel(lastSourceAt)}</small></td></tr>)}</tbody></table></div>{!source.products.length && <p className={styles.note}>No products are available in this catalog snapshot.</p>}
      {manager && !hosted && <details className={styles.setup}><summary>Catalog source setup and product mapping</summary><dl><div><dt>Update endpoint · POST</dt><dd><code>{source.endpoint}</code></dd></div><div><dt>Product revision endpoint · GET</dt><dd><code>{source.revisionEndpointTemplate}</code></dd></div><div><dt>Authentication</dt><dd>Bearer token · {source.configured ? 'configured on the server' : 'not configured'}</dd></div></dl><p>Local adapter: a cloud Zap cannot reach a localhost address. A reachable deployment and server configuration are needed for cloud connectivity.</p><label>Product for source mapping<select aria-label="Product for source mapping" value={productId} onChange={(event) => { setProductId(event.target.value); setNotice(null); }}><option value="">Choose a product</option>{source.products.slice(0, 200).map(({ product }) => <option key={product.id} value={product.id}>{product.name} · {product.id}</option>)}</select></label>{selected ? <><p>Product mapping ID: <code>{selected.product.id}</code> · source revision {selected.revision}</p><p>Read current revision: <code>{source.revisionEndpointTemplate.replace('{productId}', encodeURIComponent(selected.product.id))}</code></p><button className="button button-secondary" type="button" onClick={() => void copy(selected.product.id, 'Product mapping ID')}>Copy product ID</button><p>Use the stable source event ID and the source record's update time with a timezone. Read its current source revision before submitting. Map only changed price, sale status, tags, or skincare attributes; the template below shows current values.</p><pre aria-label="Catalog update sample JSON">{sample}</pre><button className="button button-secondary" type="button" onClick={() => void copy(sample, 'Catalog event template')}>Copy event template</button></> : <p>Choose an exact existing product to prepare its source mapping template.</p>}</details>}
      {!hosted && <section className={styles.receipts} aria-label="Catalog source receipts"><h3>Recent source updates</h3>{source.receipts.length ? source.receipts.slice(0, 20).map((receipt) => <article key={receipt.id}><header><strong>{receipt.status === 'applied' ? receipt.appliedFields.length ? 'Applied' : 'Source confirmed · values unchanged' : receipt.status === 'ignored_stale' ? 'Ignored stale update' : 'Conflict'}</strong><span>{dateLabel(receipt.receivedAt)}</span></header><p>Product <code>{receipt.productId}</code> · event <code>{receipt.eventId}</code></p>{receipt.reason && <p>{reasons[receipt.reason]}</p>}<dl><div><dt>Changed fields</dt><dd>{receipt.appliedFields.length ? receipt.appliedFields.map((field) => fieldNames[field]).join(', ') : 'None'}</dd></div><div><dt>Source revision</dt><dd>{receipt.revision} · event expected {receipt.expectedRevision}</dd></div><div><dt>Source updated</dt><dd>{dateLabel(receipt.occurredAt)}</dd></div>{receipt.appliedAt && <div><dt>Accepted</dt><dd>{dateLabel(receipt.appliedAt)}</dd></div>}</dl>{receipt.status === 'conflict' && <p className={styles.error}>Reconcile this event with current product values explicitly. Do not automatically retry it against a newer revision.</p>}</article>) : <p className={styles.note}>No catalog source events have been recorded.</p>}</section>}
    </>}
  </section>;
}
