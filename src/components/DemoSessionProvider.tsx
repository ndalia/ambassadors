'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { errorMessage, getCustomer, getCustomers, isDemoPersona, isStaffPersona, selectDemoPersona, type DemoPersona } from '@/lib/api-client';
import type { Customer } from '@/contracts';

export type WorkspaceRole = 'operator' | 'manager' | 'customer';
type DemoSessionContextValue = {
  persona: DemoPersona | null;
  workspaceRole: WorkspaceRole;
  selectedCustomerId: string;
  customers: Customer[];
  busy: boolean;
  restoring: boolean;
  error: string | null;
  selectPersona: (persona: DemoPersona) => Promise<boolean>;
  selectWorkspaceRole: (role: WorkspaceRole) => Promise<boolean>;
  selectCustomer: (id: string) => Promise<boolean>;
  refreshCustomers: () => Promise<void>;
};
const DemoSessionContext = createContext<DemoSessionContextValue | null>(null);
const PERSONA_KEY = 'ambassadors.localDemoPersona';
const CUSTOMER_KEY = 'ambassadors.selectedCustomer';

export function DemoSessionProvider({ children }: { children: ReactNode }) {
  const [persona, setPersona] = useState<DemoPersona | null>(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState('maya');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const restoreStarted = useRef(false);
  const workspaceRole: WorkspaceRole = persona === 'manager_demo' ? 'manager' : persona === 'operator_demo' || !persona ? 'operator' : 'customer';

  const selectPersona = useCallback(async (next: DemoPersona, isRestore = false) => {
    setBusy(true); setError(null);
    try {
      await selectDemoPersona(next);
      setPersona(next);
      window.localStorage.setItem(PERSONA_KEY, next);
      return true;
    } catch (reason) { setError(errorMessage(reason)); return false; }
    finally { setBusy(false); if (isRestore) setRestoring(false); }
  }, []);

  const refreshCustomers = useCallback(async () => {
    if (!persona) return;
    try {
      if (isStaffPersona(persona)) setCustomers((await getCustomers()).data);
      else {
        const customer = (await getCustomer(persona)).data;
        setCustomers((current) => current.some((item) => item.id === customer.id) ? current : [...current, customer]);
      }
    } catch (reason) { setError(errorMessage(reason)); }
  }, [persona]);

  useEffect(() => { void refreshCustomers(); }, [refreshCustomers]);

  useEffect(() => {
    if (restoreStarted.current) return;
    restoreStarted.current = true;
    let savedPersona: string | null = null;
    try {
      savedPersona = window.localStorage.getItem(PERSONA_KEY);
      const savedCustomer = window.localStorage.getItem(CUSTOMER_KEY);
      if (savedCustomer) setSelectedCustomerId(savedCustomer);
    } catch { /* The active view can still be selected without browser persistence. */ }
    const next = isDemoPersona(savedPersona) ? savedPersona : 'operator_demo';
    void selectPersona(next, true);
  }, [selectPersona]);

  const selectWorkspaceRole = useCallback(async (role: WorkspaceRole) => {
    if (role === 'operator') return selectPersona('operator_demo');
    if (role === 'manager') return selectPersona('manager_demo');
    if (!isDemoPersona(selectedCustomerId) || isStaffPersona(selectedCustomerId)) {
      setError('Customer purchase view is not available for this profile yet.'); return false;
    }
    return selectPersona(selectedCustomerId);
  }, [selectPersona, selectedCustomerId]);

  const selectCustomer = useCallback(async (id: string) => {
    if (!customers.some((customer) => customer.id === id)) {
      try {
        const profile = (await getCustomer(id)).data;
        setCustomers((current) => [...current.filter((customer) => customer.id !== id), profile]);
      } catch (reason) { setError(errorMessage(reason)); return false; }
    }
    if (workspaceRole === 'customer') {
      if (!isDemoPersona(id) || isStaffPersona(id)) { setError('Customer purchase view is not available for this profile yet.'); return false; }
      if (!await selectPersona(id)) return false;
    }
    setSelectedCustomerId(id);
    try { window.localStorage.setItem(CUSTOMER_KEY, id); } catch { /* Selection remains active for this view. */ }
    return true;
  }, [customers, workspaceRole, selectPersona]);

  return <DemoSessionContext.Provider value={{ persona, workspaceRole, selectedCustomerId, customers, busy, restoring, error, selectPersona, selectWorkspaceRole, selectCustomer, refreshCustomers }}>{children}</DemoSessionContext.Provider>;
}

export function useDemoSession() {
  const value = useContext(DemoSessionContext);
  if (!value) throw new Error('DemoSessionProvider is required.');
  return value;
}
