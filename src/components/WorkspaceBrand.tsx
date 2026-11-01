'use client';

import { useDemoSession } from './DemoSessionProvider';

export function WorkspaceBrand() {
  const { customers } = useDemoSession();
  return <div>{!customers.length ? 'Workspace' : customers.some(customer => customer.beauty) ? 'Dew Edit' : 'Northline Apparel'} <span className="topbar-divider">/</span> Ambassadors</div>;
}
