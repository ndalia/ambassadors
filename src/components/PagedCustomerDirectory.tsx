'use client';

import { useEffect, useRef, useState } from 'react';
import { errorMessage, getCustomersPage } from '@/lib/api-client';
import type { Customer } from '@/contracts';

export function PagedCustomerDirectory({ actorId, selectedCustomerId, onChoose, refreshRevision = 0 }: {
  actorId: string; selectedCustomerId: string; onChoose: (id: string) => void; refreshRevision?: number;
}) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<string | undefined>();
  const [previous, setPrevious] = useState<(string | undefined)[]>([]);
  const [items, setItems] = useState<Customer[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);

  useEffect(() => {
    const request = ++sequence.current;
    const controller = new AbortController();
    setLoading(true); setError(null); setItems([]); setTotal(null); setNextCursor(null);
    const timer = window.setTimeout(() => {
      getCustomersPage({ q: query.trim(), cursor }, controller.signal).then(result => {
        if (request !== sequence.current || controller.signal.aborted) return;
        setItems(result.data.items); setTotal(result.data.total); setNextCursor(result.data.nextCursor);
      }).catch(reason => {
        if (request === sequence.current && !controller.signal.aborted) setError(errorMessage(reason));
      }).finally(() => { if (request === sequence.current && !controller.signal.aborted) setLoading(false); });
    }, query ? 250 : 0);
    return () => { sequence.current++; controller.abort(); window.clearTimeout(timer); };
  }, [actorId, query, cursor, refreshRevision]);

  return <section className="customer-directory" aria-label="Customer list" aria-busy={loading}>
    <div className="directory-heading"><strong>{total === null ? 'Customer directory' : total + ' matching customers'}</strong></div>
    <label className="queue-search">Search customer names<input type="search" value={query} maxLength={80} placeholder="Name starts with…" onChange={event => { setQuery(event.target.value); setCursor(undefined); setPrevious([]); }} /></label>
    {error && <p className="error-text" role="alert">{error}</p>}
    {loading && <p role="status">Loading customers…</p>}
    {!loading && !error && !items.length && <p className="empty-state">No customers match this search.</p>}
    {items.map(customer => <button key={customer.id} className="directory-person" type="button" aria-pressed={selectedCustomerId === customer.id} onClick={() => onChoose(customer.id)}><span className="avatar">{customer.name.split(' ').map(part => part[0]).join('').slice(0, 2)}</span><span><strong>{customer.name}</strong><small>{(customer.beauty?.routineInterests ?? customer.preferredStyles).slice(0, 2).join(' · ')}</small></span></button>)}
    <div className="queue-pagination"><button type="button" disabled={loading || !previous.length} onClick={() => { setCursor(previous.at(-1)); setPrevious(previous.slice(0, -1)); }}>Previous</button><span>Page {previous.length + 1}</span><button type="button" disabled={loading || !nextCursor} onClick={() => { if (nextCursor) { setPrevious([...previous, cursor]); setCursor(nextCursor); } }}>Next</button></div>
    <p className="muted-small">Counts reflect the current search. New or deleted customers may change later pages.</p>
  </section>;
}
