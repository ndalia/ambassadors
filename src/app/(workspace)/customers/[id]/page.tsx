'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { StaffCustomerDetail } from '@/components/StaffCustomerDetail';
import { useDemoSession } from '@/components/DemoSessionProvider';

export default function CustomerPage() {
  const { id } = useParams<{ id: string }>();
  const { authMode, persona, restoring, busy, selectedCustomerId, selectCustomer } = useDemoSession();
  const [syncError, setSyncError] = useState<string | null>(null);
  useEffect(() => {
    if (!persona || selectedCustomerId === id) return;
    let active = true;
    setSyncError(null);
    void selectCustomer(id).then((ok) => { if (active && !ok) setSyncError('This customer profile could not be opened.'); });
    return () => { active = false; };
  }, [id, persona, selectedCustomerId, selectCustomer]);
  if (syncError) return <div className="error-banner" role="alert">{syncError}</div>;
  if (restoring || !persona || selectedCustomerId !== id) return <p className="loading-state" role="status">Opening customer profile…</p>;
  return <StaffCustomerDetail customerId={id} actorId={persona} disabled={busy} hosted={authMode === 'supabase'} />;
}
