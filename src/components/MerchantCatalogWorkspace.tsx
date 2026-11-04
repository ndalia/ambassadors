'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ZapierCatalogUpdateReceipt } from '../contracts';
import type { ZapierCatalogSourcePage } from '../contracts/source-pages';
import { ApiError, errorMessage, getBrowserSessionRevision, getZapierCatalogSourcePage, isStaffPersona } from '../lib/api-client';
import { useDemoSession } from './DemoSessionProvider';
import styles from './MerchantCatalogWorkspace.module.css';

const PAGE_SIZE = 20;
type CatalogEntry = ZapierCatalogSourcePage['products'][number];
type CatalogFilters = { q: string };

const dateLabel = (value: string | null) => !value ? 'No source update recorded' : Number.isNaN(Date.parse(value)) ? 'Time not reported' : new Date(value).toLocaleString();
const fieldNames = { priceCents: 'Price', isSale: 'Sale status', tags: 'Tags', beauty: 'Skincare attributes' };
const reasons: Record<NonNullable<ZapierCatalogUpdateReceipt['reason']>, string> = { SOURCE_EVENT_NOT_NEWER: 'This source event is not newer than the last accepted update.', REVISION_MISMATCH: 'The product source revision changed before this event was applied.', EVENT_TIME_IN_FUTURE: 'The source update time is in the future.', CATALOG_DRIFT: 'Current product values differ from the saved source baseline.' };

function roleFor(persona: string | null, workspaceRole?: string): 'operator' | 'manager' | null {
  if (workspaceRole === 'operator' || workspaceRole === 'manager') return workspaceRole;
  return persona === 'operator_demo' ? 'operator' : persona === 'manager_demo' ? 'manager' : null;
}

export function MerchantCatalogWorkspace() {
  const { authMode, hostedSession, persona, workspaceRole, busy, restoring } = useDemoSession();
  if (!isStaffPersona(persona)) return null;
  const role = roleFor(persona, authMode === 'supabase' ? workspaceRole : undefined);
  if (!role) return null;
  const actorId = hostedSession?.actorId ?? persona;
  const scope = [authMode ?? 'local-demo', actorId, role, hostedSession?.expiresAt ?? persona, getBrowserSessionRevision()].join(':');
  return <CatalogSession key={scope} manager={role === 'manager'} hosted={authMode === 'supabase'} scope={scope} paused={Boolean(busy || restoring)} />;
}

function CatalogSession({ manager, hosted, scope, paused }: { manager: boolean; hosted: boolean; scope: string; paused: boolean }) {
  const [page, setPage] = useState<ZapierCatalogSourcePage | null>(null);
  const [filters, setFilters] = useState<CatalogFilters>({ q: '' });
  const [cursor, setCursor] = useState<string | undefined>();
  const [cursorStack, setCursorStack] = useState<(string | undefined)[]>([]);
  const [productId, setProductId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const alive = useRef(false);
  const inFlight = useRef<AbortController | null>(null);
  const queued = useRef(false);
  const blocked = useRef(false);
  const sequence = useRef(0);
  const scopeRef = useRef(scope);
  const productIdRef = useRef(productId);
  const refreshLatest = useRef<(explicit?: boolean) => Promise<void>>(async () => {});
  scopeRef.current = scope;
  productIdRef.current = productId;

  const refresh = useCallback(async (explicit = false) => {
    if (paused || document.hidden || inFlight.current) {
      if (explicit) queued.current = true;
      return;
    }
    if (blocked.current && !explicit) return;
    const request = ++sequence.current;
    const controller = new AbortController();
    inFlight.current = controller;
    queued.current = false;
    setLoading(true);
    try {
      const result = await getZapierCatalogSourcePage({ q: filters.q, cursor, limit: PAGE_SIZE }, controller.signal);
      if (alive.current && scopeRef.current === scope && request === sequence.current && !controller.signal.aborted) {
        setPage(result.data);
        setError(null);
        blocked.current = false;
        if (productIdRef.current && !result.data.products.some(entry => entry.product.id === productIdRef.current)) setProductId('');
      }
    } catch (reason) {
      if (alive.current && scopeRef.current === scope && request === sequence.current && !controller.signal.aborted) {
        setError(reason instanceof ApiError && reason.code === 'NOT_CONFIGURED' ? 'Catalog source updates are not configured for this workspace.' : errorMessage(reason));
        if (reason instanceof ApiError && ['NOT_CONFIGURED', 'UNAUTHORIZED'].includes(reason.code)) blocked.current = true;
      }
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
      if (alive.current && request === sequence.current && !controller.signal.aborted) {
        setLoading(false);
        if (queued.current && !document.hidden && !paused) { queued.current = false; void refreshLatest.current(true); }
      }
    }
  }, [cursor, filters, paused, scope]);

  refreshLatest.current = refresh;
  useEffect(() => {
    alive.current = true;
    if (paused) {
      setLoading(false);
      return () => { alive.current = false; sequence.current++; inFlight.current?.abort(); inFlight.current = null; };
    }
    void refresh(true);
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(true); };
    document.addEventListener('visibilitychange', visible);
    return () => {
      alive.current = false;
      sequence.current++;
      inFlight.current?.abort();
      inFlight.current = null;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [paused, refresh]);

  function changeSearch(value: string) {
    setFilters({ q: value });
    setCursor(undefined);
    setCursorStack([]);
    setProductId('');
    setPage(null);
    setError(null);
  }
  function previousPage() {
    if (loading || !cursorStack.length) return;
    setCursor(cursorStack.at(-1));
    setCursorStack(stack => stack.slice(0, -1));
    setProductId('');
    setPage(null);
  }
  function nextPage() {
    if (loading || !page?.nextCursor) return;
    setCursorStack(stack => [...stack, cursor]);
    setCursor(page.nextCursor);
    setProductId('');
    setPage(null);
  }
  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); if (alive.current) setNotice(label + ' copied.'); }
    catch { if (alive.current) setNotice('Select and copy the displayed text.'); }
  }

  const selected: CatalogEntry | undefined = page?.products.find(entry => entry.product.id === productId);
  const sample = selected ? JSON.stringify({ eventId: '<stable source event ID>', productId: selected.product.id, occurredAt: '<source updated_at with timezone>', expectedRevision: selected.revision, patch: { priceCents: selected.product.priceCents, isSale: selected.product.isSale, tags: selected.product.tags, ...(selected.product.beauty ? { beauty: { routineStep: selected.product.beauty.routineStep, benefits: selected.product.beauty.benefits, features: selected.product.beauty.features } } : {}) } }, null, 2) : '';
  const pageNumber = cursorStack.length + 1;

  return <section className={styles.panel} aria-label="Merchant catalog source"><header className={styles.heading}><div><div className="eyebrow">CURRENT PRODUCT VALUES</div><h2>Catalog</h2><p>Current saved product facts and prices.</p></div><button className="button button-secondary" type="button" disabled={loading || paused} onClick={() => void refresh(true)}>{loading ? 'Checking…' : 'Refresh catalog'}</button></header>
    {error && <p className={styles.error} role="alert">{error}{page ? ' The last successful snapshot remains below.' : ' Catalog values and update history are unavailable.'}</p>}{notice && <p className={styles.note} role="status">{notice}</p>}
    {!page ? <p className={styles.note} role="status">{loading || paused ? 'Loading catalog values…' : 'No verified catalog snapshot is available.'}</p> : <>
      <div className={styles.stockFilters} role="group" aria-label="Catalog table filters"><label>Find product or mapping ID<input type="search" aria-label="Find catalog product or mapping ID" value={filters.q} maxLength={80} placeholder="Product name or exact ID" onChange={event => changeSearch(event.target.value)} /></label></div>
      <p className={styles.note} role="status">{!hosted && <>{page.enabled ? page.configured ? 'Catalog updates enabled' : 'Configuration required' : 'Catalog updates disabled'} · </>}Showing {page.products.length} of {page.total} matching products · page {pageNumber}. Live snapshot; products are ordered by name and ID.</p>
      <div className={styles.scroll} tabIndex={0} role="region" aria-label="Current catalog products"><table><thead><tr><th>Product / mapping ID</th><th>Price</th><th>Sale status</th><th>Tags</th><th>Source revision / updated</th></tr></thead><tbody>{page.products.map(({ product, revision, lastSourceAt }) => <tr key={product.id}><td><strong>{product.name}</strong><small>{product.category}{product.beauty ? ' · ' + product.beauty.routineStep : ' · ' + product.color}</small><code>{product.id}</code></td><td>{new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(product.priceCents / 100)}</td><td>{product.isSale ? 'On sale' : 'Regular price'}</td><td>{product.tags.length ? product.tags.join(', ') : 'No tags'}</td><td><strong>Revision {revision}</strong><small>{dateLabel(lastSourceAt)}</small></td></tr>)}</tbody></table></div>{!page.products.length && <p className={styles.note}>{page.total ? 'No products match this search on the current page.' : 'No products are available in this catalog snapshot.'}</p>}
      <div className={styles.pagination} aria-label="Catalog source pages"><span>Page {pageNumber} · {page.total} matching products</span><div><button className="button button-secondary" type="button" disabled={loading || !cursorStack.length} onClick={previousPage}>Previous</button><button className="button button-secondary" type="button" disabled={loading || !page.nextCursor} onClick={nextPage}>Next</button></div></div>
      {manager && !hosted && <details className={styles.setup}><summary>Catalog source setup and product mapping</summary><dl><div><dt>Update endpoint · POST</dt><dd><code>{page.endpoint}</code></dd></div><div><dt>Product revision endpoint · GET</dt><dd><code>{page.revisionEndpointTemplate}</code></dd></div><div><dt>Authentication</dt><dd>Bearer token · {page.configured ? 'configured on the server' : 'not configured'}</dd></div></dl><p>Local adapter: a cloud Zap cannot reach a localhost address. A reachable deployment and server configuration are needed for cloud connectivity.</p><p className={styles.note}>Mapping choices include only products on this page.</p><label>Product for source mapping<select aria-label="Product for source mapping" value={productId} onChange={event => { setProductId(event.target.value); setNotice(null); }}><option value="">Choose a product from this page</option>{page.products.map(({ product }) => <option key={product.id} value={product.id}>{product.name} · {product.id}</option>)}</select></label>{selected ? <><p>Product mapping ID: <code>{selected.product.id}</code> · source revision {selected.revision}</p><p>Read current revision: <code>{page.revisionEndpointTemplate.replace('{productId}', encodeURIComponent(selected.product.id))}</code></p><button className="button button-secondary" type="button" onClick={() => void copy(selected.product.id, 'Product mapping ID')}>Copy product ID</button><p>Use the stable source event ID and the source record's update time with a timezone. Read its current source revision before submitting. Map only changed price, sale status, tags, or skincare attributes; the template below shows current values.</p><pre aria-label="Catalog update sample JSON">{sample}</pre><button className="button button-secondary" type="button" onClick={() => void copy(sample, 'Catalog event template')}>Copy event template</button></> : <p>Choose an exact existing product from this page to prepare its source mapping template.</p>}</details>}
      {!hosted && <section className={styles.receipts} aria-label="Catalog source receipts"><h3>Recent source updates</h3>{page.receipts.length ? page.receipts.slice(0, 20).map(receipt => <article key={receipt.id}><header><strong>{receipt.status === 'applied' ? receipt.appliedFields.length ? 'Applied' : 'Source confirmed · values unchanged' : receipt.status === 'ignored_stale' ? 'Ignored stale update' : 'Conflict'}</strong><span>{dateLabel(receipt.receivedAt)}</span></header><p>Product <code>{receipt.productId}</code> · event <code>{receipt.eventId}</code></p>{receipt.reason && <p>{reasons[receipt.reason]}</p>}<dl><div><dt>Changed fields</dt><dd>{receipt.appliedFields.length ? receipt.appliedFields.map(field => fieldNames[field]).join(', ') : 'None'}</dd></div><div><dt>Source revision</dt><dd>{receipt.revision} · event expected {receipt.expectedRevision}</dd></div><div><dt>Source updated</dt><dd>{dateLabel(receipt.occurredAt)}</dd></div>{receipt.appliedAt && <div><dt>Accepted</dt><dd>{dateLabel(receipt.appliedAt)}</dd></div>}</dl>{receipt.status === 'conflict' && <p className={styles.error}>Reconcile this event with current product values explicitly. Do not automatically retry it against a newer revision.</p>}</article>) : <p className={styles.note}>No catalog source events have been recorded.</p>}</section>}
    </>}
  </section>;
}
