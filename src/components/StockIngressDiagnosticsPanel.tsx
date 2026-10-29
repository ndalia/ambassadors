'use client';

import { useEffect, useState } from 'react';
import type { StockIngressDiagnostics } from '@/contracts';
import { isStaffPersona } from '@/lib/api-client';
import { getStockIngressDiagnostics } from '@/lib/client/stock-ingress-diagnostics';
import { useDemoSession } from './DemoSessionProvider';
import styles from './MerchantCatalogWorkspace.module.css';

export function StockIngressDiagnosticsPanel() {
  const { persona } = useDemoSession();
  return isStaffPersona(persona) ? <DiagnosticsSession key={persona} /> : null;
}
function DiagnosticsSession() {
  const [snapshot, setSnapshot] = useState<StockIngressDiagnostics | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let canceled = false;
    let pending = false;
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const result = await getStockIngressDiagnostics();
        if (!canceled) { setSnapshot(result); setFailed(false); }
      } catch { if (!canceled) setFailed(true); }
      finally { pending = false; }
    }
    void refresh();
    const interval = window.setInterval(() => void refresh(), 5000);
    return () => { canceled = true; window.clearInterval(interval); };
  }, []);
  return <section className={styles.panel} aria-labelledby="stock-ingress-title"><header className={styles.heading}><div><div className="eyebrow">STOCK INGEST · READ ONLY</div><h2 id="stock-ingress-title">Incoming stock update problems</h2><p>Validation failures observed after the incoming request was authenticated.</p></div></header>
    <p className={styles.note}>Newest 20 observations at most, retained on a bounded, best-effort basis. This is not a complete traffic history. Unauthenticated requests and domain failures are outside this view.</p>
    {failed && <p className={styles.error} role="alert">Stock diagnostics are unavailable.{snapshot ? ' Showing a historical snapshot; newer observations may be missing.' : ' No verified diagnostic history is available.'}</p>}
    {!snapshot && !failed && <p className={styles.note} role="status">Loading stock diagnostics…</p>}
    {snapshot && <><p className={styles.note}>Snapshot as of <time dateTime={snapshot.asOf}>{new Date(snapshot.asOf).toLocaleString()}</time> · {snapshot.entries.length} retained observations.</p><div className={styles.receipts}>{snapshot.entries.length ? snapshot.entries.map((entry) => <article key={entry.id}><header><strong>Invalid stock update · HTTP 400</strong><time dateTime={entry.receivedAt}>{new Date(entry.receivedAt).toLocaleString()}</time></header><p>Validation · INVALID_INPUT</p><p>Diagnostic ID <code>{entry.id}</code></p></article>) : <p className={styles.note}>No stock validation problems are recorded in this retained history.</p>}</div></>}
    <p className={styles.note}><a className="inline-link" href="#stock-by-location">Review stock mappings and manager setup guidance →</a></p>
  </section>;
}
