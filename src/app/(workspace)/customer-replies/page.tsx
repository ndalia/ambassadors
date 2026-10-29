'use client';

import { CustomerRepliesInbox } from '@/components/CustomerRepliesInbox';
import { useDemoSession } from '@/components/DemoSessionProvider';

export default function CustomerRepliesPage() {
  const { persona, selectedCustomerId } = useDemoSession();
  return <CustomerRepliesInbox key={(persona ?? 'loading') + ':' + selectedCustomerId} />;
}
