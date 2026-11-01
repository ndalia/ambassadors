'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { StockLocation, ZapierStockAdjustmentReceipt, ZapierStockSource } from '../contracts';
import { ApiError, errorMessage, getZapierStockSource, isStaffPersona } from '../lib/api-client';
import { useDemoSession } from './DemoSessionProvider';
import styles from './MerchantCatalogWorkspace.module.css';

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
export function MerchantStockWorkspace() {
  const { authMode, persona } = useDemoSession();
  if (!isStaffPersona(persona)) return null;
  return <StockSession key={persona} manager={persona === 'manager_demo'} hosted={authMode === 'supabase'} />;
}
function StockSession({ manager, hosted }: { manager: boolean; hosted: boolean }) {
  const [source, setSource] = useState<ZapierStockSource | null>(null); const [selection, setSelection] = useState('');
  const [search, setSearch] = useState(''); const [location, setLocation] = useState<StockLocation | 'all'>('all'); const [outOfStockOnly, setOutOfStockOnly] = useState(false);
  const [error, setError] = useState<string | null>(null); const [notice, setNotice] = useState<string | null>(null); const [loading, setLoading] = useState(false);
  const alive = useRef(false); const inFlight = useRef(false); const queued = useRef(false); const blocked = useRef(false); const sequence = useRef(0);
  const refreshLatest = useRef<(explicit?: boolean) => Promise<void>>(async () => {});
  const refresh = useCallback(async (explicit = false) => {
    if (document.hidden || inFlight.current) { if (explicit) queued.current = true; return; }
    if (blocked.current && !explicit) return;
    inFlight.current = true; queued.current = false; setLoading(true); const request = ++sequence.current;
    try { const result = await getZapierStockSource(); if (alive.current && sequence.current === request) { setSource(result.data); setError(null); blocked.current = false; } }
    catch (reason) { if (alive.current && sequence.current === request) { setError(reason instanceof ApiError && reason.code === 'NOT_CONFIGURED' ? 'Stock source updates are not configured for this workspace.' : errorMessage(reason)); if (reason instanceof ApiError && ['NOT_CONFIGURED', 'UNAUTHORIZED'].includes(reason.code)) blocked.current = true; } }
    finally { inFlight.current = false; if (alive.current) { setLoading(false); if (queued.current && !document.hidden) { queued.current = false; void refreshLatest.current(true); } } }
  }, []);
  refreshLatest.current = refresh;
  useEffect(() => {
    alive.current = true; void refresh(true); const interval = window.setInterval(() => { void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(true); }; document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; sequence.current++; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
  async function copy(value: string, label: string) { try { await navigator.clipboard.writeText(value); if (alive.current) setNotice(label + ' copied.'); } catch { if (alive.current) setNotice('Select and copy the displayed text.'); } }
  const loadedRows = source?.rows.slice(0, 400) ?? [];
  const searchTerm = search.trim().toLowerCase();
  const matchingRows = loadedRows.filter((row) => (!searchTerm || row.productName.toLowerCase().includes(searchTerm) || row.productId.toLowerCase().includes(searchTerm)) && (location === 'all' || row.locationId === location) && (!outOfStockOnly || row.quantity === 0));
  const selected = loadedRows.find((row) => rowKey(row) === selection);
  const sample = selected ? JSON.stringify({ eventId: '<stable source movement ID>', productId: selected.productId, locationId: selected.locationId, occurredAt: '<source movement time with timezone>', expectedRevision: selected.revision, adjustment: '<signed nonzero integer: positive adds, negative removes>' }, null, 2) : '';
  return <section id="stock-by-location" className={styles.panel} aria-label="Merchant stock source"><header className={styles.heading}><div><div className="eyebrow">AVAILABLE STOCK</div><h2>Stock by location</h2><p>Current available quantities include completed purchases and accepted stock movements.</p></div><button className="button button-secondary" type="button" disabled={loading} onClick={() => void refresh(true)}>{loading ? 'Checking stock…' : 'Refresh stock'}</button></header>
    {error && <p className={styles.error} role="alert">{error}{source ? ' The last successful stock snapshot remains below.' : ' Stock quantities and movement history are unavailable.'}</p>}{notice && <p className={styles.note} role="status">{notice}</p>}
    {!source ? <p className={styles.note} role="status">{loading ? 'Loading available stock…' : 'No verified stock snapshot is available.'}</p> : <>
      <p className={styles.note}>{!hosted && <>{source.enabled ? source.configured ? 'Stock movements enabled' : 'Stock configuration required' : 'Stock movements disabled'}. </>}Inventory revisions advance when stock changes, including purchases.</p>
      <div className={styles.stockFilters} role="group" aria-label="Stock table filters"><label>Find product or mapping ID<input type="search" aria-label="Find stock product or mapping ID" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Product name or exact ID" /></label><label>Location<select aria-label="Stock location filter" value={location} onChange={(event) => setLocation(event.target.value as StockLocation | 'all')}><option value="all">All locations</option><option value="ONLINE">Online</option><option value="SF-STORE">San Francisco store</option></select></label><label className={styles.stockCheckbox}><input type="checkbox" checked={outOfStockOnly} onChange={(event) => setOutOfStockOnly(event.target.checked)} />Out of stock only</label></div>
      <p className={styles.note} role="status">Showing {matchingRows.length} matching of {loadedRows.length} loaded product/location mappings · {source.total} total. Filters apply to the loaded snapshot, limited to 400 mappings.</p>
      <div className={styles.scroll} tabIndex={0} role="region" aria-label="Current stock by product and location"><table><thead><tr><th>Product / mapping ID</th><th>Location / mapping ID</th><th>Available quantity</th><th>Inventory revision</th><th>Latest accepted source time</th></tr></thead><tbody>{matchingRows.map((row) => <tr key={rowKey(row)}><td><strong>{row.productName}</strong><code>{row.productId}</code></td><td><strong>{locations[row.locationId]}</strong><code>{row.locationId}</code></td><td><strong>{row.quantity}</strong><small>{row.quantity === 0 ? 'Out of stock' : 'Available'}</small></td><td>Revision {row.revision}</td><td>{dateLabel(row.lastSourceAt)}</td></tr>)}</tbody></table></div>{!loadedRows.length ? <p className={styles.note}>No product/location stock mappings are available.</p> : !matchingRows.length ? <p className={styles.note}>No loaded product/location mappings match these filters.</p> : null}
      {manager && !hosted && <details className={styles.setup}><summary>Stock source setup and location mapping</summary><dl><div><dt>Movement endpoint · POST</dt><dd><code>{source.endpoint}</code></dd></div><div><dt>Inventory revision endpoint · GET</dt><dd><code>{source.revisionEndpointTemplate}</code></dd></div><div><dt>Authentication</dt><dd>Bearer token · {source.configured ? 'configured on the server' : 'not configured'}</dd></div></dl><p>Use one stable event ID for each stock movement. Reuse the same ID and body to recover an unconfirmed response. A positive adjustment adds stock; a negative adjustment removes stock. Do not send an absolute stock count.</p><p>A cloud Zap needs a reachable deployment; it cannot connect to a localhost address.</p><label>Product and location for stock mapping<select aria-label="Product and location for stock mapping" value={selection} onChange={(event) => { setSelection(event.target.value); setNotice(null); }}><option value="">Choose a product and location</option>{loadedRows.map((row) => <option key={rowKey(row)} value={rowKey(row)}>{row.productName} · {locations[row.locationId]} · {row.productId} / {row.locationId}</option>)}</select></label>{selected ? <><p>Product <code>{selected.productId}</code> · location <code>{selected.locationId}</code> · available {selected.quantity} · inventory revision {selected.revision}</p><p>Read current revision and quantity: <code>{source.revisionEndpointTemplate.replace('{productId}', encodeURIComponent(selected.productId)).replace('{locationId}', encodeURIComponent(selected.locationId))}</code></p><div className="launch-row"><button className="button button-secondary" type="button" onClick={() => void copy(selected.productId, 'Stock product ID')}>Copy stock product ID</button><button className="button button-secondary" type="button" onClick={() => void copy(selected.locationId, 'Stock location ID')}>Copy stock location ID</button></div><p>Read the current inventory revision before submitting. Replace the adjustment placeholder with the signed movement quantity as a JSON number. The available quantity is context, not an adjustment.</p><pre aria-label="Stock movement sample JSON">{sample}</pre><button className="button button-secondary" type="button" onClick={() => void copy(sample, 'Stock movement template')}>Copy stock event template</button></> : <p>Choose an exact existing product/location mapping to prepare its movement template.</p>}</details>}
      {!hosted && <section className={styles.receipts} aria-label="Stock movement receipts"><h3>Recent stock movements</h3>{source.receipts.length ? source.receipts.slice(0, 20).map((receipt) => <article key={receipt.id}><header><strong>{receipt.status === 'applied' ? 'Applied stock movement' : 'Conflict · stock unchanged'}</strong><span>{dateLabel(receipt.receivedAt)}</span></header><p>Product <code>{receipt.productId}</code> · {locations[receipt.locationId]} <code>{receipt.locationId}</code> · event <code>{receipt.eventId}</code></p>{receipt.reason && <p>{reasons[receipt.reason]}</p>}<dl><div><dt>Requested movement</dt><dd>{signed(receipt.adjustment)}</dd></div><div><dt>Recorded before → after</dt><dd>{receipt.quantityBefore} → {receipt.quantityAfter}</dd></div><div><dt>Inventory revision</dt><dd>{receipt.revision} · event expected {receipt.expectedRevision}</dd></div><div><dt>Movement occurred</dt><dd>{dateLabel(receipt.occurredAt)}</dd></div>{receipt.appliedAt && <div><dt>Accepted</dt><dd>{dateLabel(receipt.appliedAt)}</dd></div>}</dl>{receipt.status === 'conflict' && <p className={styles.error}>Reconcile the source movement before submitting a new event ID with a refreshed revision. Never blindly retry a stock adjustment.</p>}</article>) : <p className={styles.note}>No stock movements have been recorded.</p>}<p className={styles.note}>Receipt quantities describe each recorded event. The table above shows current available stock.</p></section>}
    </>}
  </section>;
}
