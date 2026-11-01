'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { ReplyContextOperation, ReplyContextOperationUpdate } from '@/components/ReplyContextPanel';
import { HostedFeatureNotice } from '@/components/HostedFeatureNotice';
import { CustomerRepliesInbox } from '@/components/CustomerRepliesInbox';
import { useDemoSession } from '@/components/DemoSessionProvider';

export default function CustomerRepliesPage() {
  const { authMode } = useDemoSession();
  if (authMode === 'supabase') return <HostedFeatureNotice title="Customer replies" />;
  return <Suspense fallback={<p className="loading-state" role="status">Opening customer replies…</p>}><CustomerRepliesEntry /></Suspense>;
}

function CustomerRepliesEntry() {
  const { persona, selectedCustomerId, selectCustomer } = useDemoSession();
  const [contextOperations, setContextOperations] = useState<Record<string, ReplyContextOperation | undefined>>({});
  const updateContextOperation = useCallback((key: string, update: ReplyContextOperationUpdate) => {
    setContextOperations((current) => ({ ...current, [key]: update(current[key]) }));
  }, []);
  const router = useRouter();
  const query = useSearchParams();
  const customerId = query?.get('customerId') ?? '';
  const replyId = query?.get('replyId') ?? '';
  const hasTarget = Boolean(customerId || replyId || query?.has('customerId') || query?.has('replyId'));
  const validTarget = hasTarget && query?.getAll('customerId').length === 1 && query?.getAll('replyId').length === 1 && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(customerId) && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(replyId);
  const targetKey = validTarget ? persona + ':' + customerId + ':' + replyId : '';
  const [entry, setEntry] = useState<{ key: string; state: 'pending' | 'ready' | 'ignored' | 'error'; from: string }>({ key: '', state: 'ignored', from: '' });
  const current = useRef({ persona, selectedCustomerId, targetKey }); current.current = { persona, selectedCustomerId, targetKey };
  const select = useRef(selectCustomer); select.current = selectCustomer;
  const generation = useRef(0);
  useEffect(() => {
    const request = ++generation.current;
    if (!targetKey || !persona) return;
    let active = true;
    if (current.current.selectedCustomerId === customerId) setEntry({ key: targetKey, state: 'ready', from: customerId });
    else {
      setEntry({ key: targetKey, state: 'pending', from: current.current.selectedCustomerId });
      void select.current(customerId).then((ok) => {
        if (active && generation.current === request && current.current.targetKey === targetKey) setEntry((previous) => previous.state === 'ignored' ? previous : { ...previous, state: ok ? 'ready' : 'error' });
      }).catch(() => { if (active && generation.current === request && current.current.targetKey === targetKey) setEntry((previous) => ({ ...previous, state: 'error' })); });
    }
    return () => { active = false; };
  }, [targetKey, customerId, persona]);
  const manualSelection = Boolean(targetKey && entry.key === targetKey && entry.state !== 'ignored' && selectedCustomerId !== customerId && (entry.state === 'ready' || selectedCustomerId !== entry.from));
  useEffect(() => {
    if (!manualSelection) return;
    generation.current++; setEntry((previous) => ({ ...previous, state: 'ignored' })); router.replace('/customer-replies');
  }, [manualSelection, router]);
  const useSelectedCustomer = () => { generation.current++; setEntry({ key: targetKey, state: 'ignored', from: selectedCustomerId }); router.replace('/customer-replies'); };
  if (hasTarget && !validTarget) return <div className="notice" role="status"><p>This reply link is invalid. Open the inbox and choose a customer.</p><button className="button button-secondary" type="button" onClick={useSelectedCustomer}>Open reply inbox</button></div>;
  if (targetKey && !manualSelection && !(entry.key === targetKey && entry.state === 'ignored')) {
    if (entry.key === targetKey && entry.state === 'error') return <div className="error-banner" role="alert"><p>The customer in this reply link could not be opened.</p><button className="button button-secondary" type="button" onClick={useSelectedCustomer}>Use selected customer</button></div>;
    if (entry.key !== targetKey || entry.state !== 'ready' || selectedCustomerId !== customerId) return <p className="loading-state" role="status">Opening the requested customer's replies…</p>;
  }
  const requestedReplyId = targetKey && entry.key === targetKey && entry.state === 'ready' && selectedCustomerId === customerId ? replyId : undefined;
  return <CustomerRepliesInbox key={(persona ?? 'loading') + ':' + selectedCustomerId + ':' + (requestedReplyId ?? '')} requestedReplyId={requestedReplyId} contextOperations={contextOperations} updateContextOperation={updateContextOperation} />;
}
