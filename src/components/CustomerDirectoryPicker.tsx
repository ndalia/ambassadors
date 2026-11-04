'use client';

import { useEffect, useState } from 'react';
import type { Customer } from '@/contracts';
import { errorMessage, getCustomerDirectory } from '@/lib/api-client';

export function CustomerDirectoryPicker({ customers, selectedCustomerId, disabled, onSelect }: { customers: Customer[]; selectedCustomerId: string; disabled: boolean; onSelect: (id: string) => Promise<void> }) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ query: string; customers: Customer[]; hasMore: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!query.trim()) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setError(null);
      void getCustomerDirectory(query.trim()).then(response => { if (active) setResult({ query, ...response.data }); }).catch(reason => { if (active) setError(errorMessage(reason)); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [query]);
  const searching = Boolean(query.trim());
  const ready = !searching || result?.query === query;
  const options = searching ? ready ? result!.customers : [] : customers;
  const selected = customers.find(customer => customer.id === selectedCustomerId);
  return <div className="persona-control"><label htmlFor="customer-search">Customer search</label><input id="customer-search" type="search" placeholder="Search by name…" maxLength={80} value={query} disabled={disabled} onChange={event => { setQuery(event.target.value); setError(null); }} /><label htmlFor="selected-customer">Selected customer</label><select id="selected-customer" value={selectedCustomerId} disabled={disabled || !customers.length} onChange={event => void onSelect(event.target.value)}>{selected && !options.some(customer => customer.id === selected.id) && <option value={selected.id}>{selected.name}</option>}{!customers.length && <option value="">No customer records</option>}{options.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select><small role="status">{error ?? (!ready ? 'Searching…' : searching && !options.length ? 'No matching names. Try another prefix.' : result?.hasMore && searching ? 'Showing 50 matches. Refine your search.' : 'Search by the start of a customer’s name.')}</small></div>;
}
