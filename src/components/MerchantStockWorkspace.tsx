'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { StockLocation, ZapierStockAdjustmentReceipt } from '../contracts';
import type { ZapierStockSourcePage } from '../contracts/source-pages';
import { ApiError, errorMessage, getBrowserSessionRevision, getZapierStockSourcePage, isStaffPersona } from '../lib/api-client';
import { useDemoSession } from './DemoSessionProvider';
import styles from './MerchantCatalogWorkspace.module.css';

const PAGE_SIZE = 20;
type StockEntry = ZapierStockSourcePage['rows'][number];
type StockFilters = { q: string; location: 'all' | StockLocation; outOfStock: boolean };

const locations: Record<StockLocation, string> = { ONLINE: 'Online', 'SF-STORE': 'San Francisco store' };
const dateLabel = (value: string | null) => !value ? 'No stock movement recorded' : Number.isNaN(Date.parse(value)) ? 'Time not reported' : new Date(value).toLocaleString();
const rowKey = (row: { productId: string; locationId: StockLocation }) => JSON.stringify([row.productId, row.locationId]);
const signed = (value: number) => value > 0 ? '+' + value : String(value);
const reasons: Record<NonNullable<ZapierStockAdjustmentReceipt['reason']>, string> = {
  REVISION_MISMATCH: 'Stock changed before this movement was applied. Purchases also advance the inventory revision.',
  EVENT_TIME_IN_FUTURE: 'The source movement time is too far in the future.',
  INSUFFICIENT_STOCK: 'This movement would reduce available stock below zero.',
  QUANTITY_LIMIT: 'This movement would exceed the supported stock quantity.',
};

function roleFor(persona: string | null, workspaceRole?: string): 'operator' | 'manager' | null {
  if (workspaceRole === 'operator' || workspaceRole === 'manager') return workspaceRole;
  return persona === 'operator_demo' ? 'operator' : persona === 'manager_demo' ? 'manager' : null;
}

export function MerchantStockWorkspace() {
  const { authMode, hostedSession, persona, workspaceRole, busy, restoring } = useDemoSession();
  if (!isStaffPersona(persona)) return null;
  const role = roleFor(persona, authMode === 'supabase' ? workspaceRole : undefined);
  if (!role) return null;
  const actorId = hostedSession?.actorId ?? persona;
  const scope = [authMode ?? 'local-demo', actorId, role, hostedSession?.expiresAt ?? persona, getBrowserSessionRevision()].join(':');
  return <StockSession key={scope} manager={role === 'manager'} hosted={authMode === 'supabase'} scope={scope} paused={Boolean(busy || restoring)} />;
}

function StockSession({ manager, hosted, scope, paused }: { manager: boolean; hosted: boolean; scope: string; paused: boolean }) {
  const [page, setPage] = useState<ZapierStockSourcePage | null>(null);
  const [filters, setFilters] = useState<StockFilters>({ q: '', location: 'all', outOfStock: false });
  const [cursor, setCursor] = useState<string | undefined>();
  const [cursorStack, setCursorStack] = useState<(string | undefined)[]>([]);
  const [selection, setSelection] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const alive = useRef(false);
  const inFlight = useRef<AbortController | null>(null);
  const queued = useRef(false);
  const blocked = useRef(false);
  const sequence = useRef(0);
  const scopeRef = useRef(scope);
  const selectionRef = useRef(selection);
  const refreshLatest = useRef<(explicit?: boolean) => Promise<void>>(async () => {});
  scopeRef.current = scope;
  selectionRef.current = selection;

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
      const result = await getZapierStockSourcePage({ q: filters.q, location: filters.location, outOfStock: filters.outOfStock, cursor, limit: PAGE_SIZE }, controller.signal);
      if (alive.current && scopeRef.current === scope && request === sequence.current && !controller.signal.aborted) {
        setPage(result.data);
        setError(null);
        blocked.current = false;
        if (selectionRef.current && !result.data.rows.some(row => rowKey(row) === selectionRef.current)) setSelection('');
      }
    } catch (reason) {
      if (alive.current && scopeRef.current === scope && request === sequence.current && !controller.signal.aborted) {
        setError(reason instanceof ApiError && reason.code === 'NOT_CONFIGURED' ? 'Stock source updates are not configured for this workspace.' : errorMessage(reason));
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

  function changeFilters(next: Partial<StockFilters>) {
    setFilters(current => ({ ...current, ...next }));
    setCursor(undefined);
    setCursorStack([]);
    setSelection('');
    setPage(null);
    setError(null);
  }
  function previousPage() {
    if (loading || !cursorStack.length) return;
    setCursor(cursorStack.at(-1));
    setCursorStack(stack => stack.slice(0, -1));
    setSelection('');
    setPage(null);
  }
  function nextPage() {
    if (loading || !page?.nextCursor) return;
    setCursorStack(stack => [...stack, cursor]);
    setCursor(page.nextCursor);
    setSelection('');
    setPage(null);
  }
  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); if (alive.current) setNotice(label + ' copied.'); }
    catch { if (alive.current) setNotice('Select and copy the displayed text.'); }
  }

  const selected: StockEntry | undefined = page?.rows.find(row => rowKey(row) === selection);
  const sample = selected ? JSON.stringify({ eventId: '<stable source movement ID>', productId: selected.productId, locationId: selected.locationId, occurredAt: '<source movement time with timezone>', expectedRevision: selected.revision, adjustment: '<signed nonzero integer: positive adds, negative removes>' }, null, 2) : '';
  const pageNumber = cursorStack.length + 1;

  return <section id="stock-by-location" className={styles.panel} aria-label="Merchant stock source"><header className={styles.heading}><div><div className="eyebrow">AVAILABLE STOCK</div><h2>Stock by location</h2><p>Current available quantities include completed purchases and accepted stock movements.</p></div><button className="button button-secondary" type="button" disabled={loading || paused} onClick={() => void refresh(true)}>{loading ? 'Checking stock…' : 'Refresh stock'}</button></header>
    {error && <p className={styles.error} role="alert">{error}{page ? ' The last successful stock snapshot remains below.' : ' Stock quantities and movement history are unavailable.'}</p>}{notice && <p className={styles.note} role="status">{notice}</p>}
    {!page ? <p className={styles.note} role="status">{loading || paused ? 'Loading available stock…' : 'No verified stock snapshot is available.'}</p> : <>
      <p className={styles.note}>{!hosted && <>{page.enabled ? page.configured ? 'Stock movements enabled' : 'Stock configuration required' : 'Stock movements disabled'}. </>}Inventory revisions advance when stock changes, including purchases.</p>
      <div className={styles.stockFilters} role="group" aria-label="Stock table filters"><label>Find product or mapping ID<input type="search" aria-label="Find stock product or mapping ID" value={filters.q} maxLength={80} placeholder="Product name or exact ID" onChange={event => changeFilters({ q: event.target.value })} /></label><label>Location<select aria-label="Stock location filter" value={filters.location} onChange={event => changeFilters({ location: event.target.value as StockFilters['location'] })}><option value="all">All locations</option><option value="ONLINE">Online</option><option value="SF-STORE">San Francisco store</option></select></label><label className={styles.stockCheckbox}><input type="checkbox" checked={filters.outOfStock} onChange={event => changeFilters({ outOfStock: event.target.checked })} />Out of stock only</label></div>
      <p className={styles.note} role="status">Showing {page.rows.length} of {page.total} matching product/location mappings · page {pageNumber}. Live snapshot; mappings are ordered by product name, product ID, and location.</p>
      <div className={styles.scroll} tabIndex={0} role="region" aria-label="Current stock by product and location"><table><thead><tr><th>Product / mapping ID</th><th>Location / mapping ID</th><th>Available quantity</th><th>Inventory revision</th><th>Latest accepted source time</th></tr></thead><tbody>{page.rows.map(row => <tr key={rowKey(row)}><td><strong>{row.productName}</strong><code>{row.productId}</code></td><td><strong>{locations[row.locationId]}</strong><code>{row.locationId}</code></td><td><strong>{row.quantity}</strong><small>{row.quantity === 0 ? 'Out of stock' : 'Available'}</small></td><td>Revision {row.revision}</td><td>{dateLabel(row.lastSourceAt)}</td></tr>)}</tbody></table></div>{!page.rows.length && <p className={styles.note}>{page.total ? 'No product/location mappings match these filters on the current page.' : 'No product/location stock mappings are available.'}</p>}
      <div className={styles.pagination} aria-label="Stock source pages"><span>Page {pageNumber} · {page.total} matching mappings</span><div><button className="button button-secondary" type="button" disabled={loading || !cursorStack.length} onClick={previousPage}>Previous</button><button className="button button-secondary" type="button" disabled={loading || !page.nextCursor} onClick={nextPage}>Next</button></div></div>
      {manager && !hosted && <details className={styles.setup}><summary>Stock source setup and location mapping</summary><dl><div><dt>Movement endpoint · POST</dt><dd><code>{page.endpoint}</code></dd></div><div><dt>Inventory revision endpoint · GET</dt><dd><code>{page.revisionEndpointTemplate}</code></dd></div><div><dt>Authentication</dt><dd>Bearer token · {page.configured ? 'configured on the server' : 'not configured'}</dd></div></dl><p>Use one stable event ID for each stock movement. Reuse the same ID and body to recover an unconfirmed response. A positive adjustment adds stock; a negative adjustment removes stock. Do not send an absolute stock count.</p><p>A cloud Zap needs a reachable deployment; it cannot connect to a localhost address.</p><p className={styles.note}>Mapping choices include only rows on this page.</p><label>Product and location for stock mapping<select aria-label="Product and location for stock mapping" value={selection} onChange={event => { setSelection(event.target.value); setNotice(null); }}><option value="">Choose a product and location from this page</option>{page.rows.map(row => <option key={rowKey(row)} value={rowKey(row)}>{row.productName} · {locations[row.locationId]} · {row.productId} / {row.locationId}</option>)}</select></label>{selected ? <><p>Product <code>{selected.productId}</code> · location <code>{selected.locationId}</code> · available {selected.quantity} · inventory revision {selected.revision}</p><p>Read current revision and quantity: <code>{page.revisionEndpointTemplate.replace('{productId}', encodeURIComponent(selected.productId)).replace('{locationId}', encodeURIComponent(selected.locationId))}</code></p><div className="launch-row"><button className="button button-secondary" type="button" onClick={() => void copy(selected.productId, 'Stock product ID')}>Copy stock product ID</button><button className="button button-secondary" type="button" onClick={() => void copy(selected.locationId, 'Stock location ID')}>Copy stock location ID</button></div><p>Read the current inventory revision before submitting. Replace the adjustment placeholder with the signed movement quantity as a JSON number. The available quantity is context, not an adjustment.</p><pre aria-label="Stock movement sample JSON">{sample}</pre><button className="button button-secondary" type="button" onClick={() => void copy(sample, 'Stock movement template')}>Copy stock event template</button></> : <p>Choose an exact existing product/location mapping from this page to prepare its movement template.</p>}</details>}
      {!hosted && <section className={styles.receipts} aria-label="Stock movement receipts"><h3>Recent stock movements</h3>{page.receipts.length ? page.receipts.slice(0, 20).map(receipt => <article key={receipt.id}><header><strong>{receipt.status === 'applied' ? 'Applied stock movement' : 'Conflict · stock unchanged'}</strong><span>{dateLabel(receipt.receivedAt)}</span></header><p>Product <code>{receipt.productId}</code> · {locations[receipt.locationId]} <code>{receipt.locationId}</code> · event <code>{receipt.eventId}</code></p>{receipt.reason && <p>{reasons[receipt.reason]}</p>}<dl><div><dt>Requested movement</dt><dd>{signed(receipt.adjustment)}</dd></div><div><dt>Recorded before → after</dt><dd>{receipt.quantityBefore} → {receipt.quantityAfter}</dd></div><div><dt>Inventory revision</dt><dd>{receipt.revision} · event expected {receipt.expectedRevision}</dd></div><div><dt>Movement occurred</dt><dd>{dateLabel(receipt.occurredAt)}</dd></div>{receipt.appliedAt && <div><dt>Accepted</dt><dd>{dateLabel(receipt.appliedAt)}</dd></div>}</dl>{receipt.status === 'conflict' && <p className={styles.error}>Reconcile this stock movement with current stock values explicitly. Never blindly retry a stock adjustment.</p>}</article>) : <p className={styles.note}>No stock movements have been recorded.</p>}<p className={styles.note}>Receipt quantities describe each recorded event. The table above shows current available stock.</p></section>}
    </>}
  </section>;
}
