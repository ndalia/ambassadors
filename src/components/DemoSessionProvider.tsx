'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { errorMessage, getCustomer, getCustomers, selectDemoPersona } from '@/lib/api-client';
import type { Customer } from '@/contracts';

export type WorkspaceRole = 'operator' | 'manager';
type StaffPersona = 'operator_demo' | 'manager_demo';
type DemoSessionContextValue = {
  persona: StaffPersona | null;
  workspaceRole: WorkspaceRole;
  selectedCustomerId: string;
  customers: Customer[];
  busy: boolean;
  restoring: boolean;
  error: string | null;
  selectWorkspaceRole: (role: WorkspaceRole) => Promise<boolean>;
  selectCustomer: (id: string) => Promise<boolean>;
  refreshCustomers: () => Promise<void>;
};
const DemoSessionContext = createContext<DemoSessionContextValue | null>(null);
const PERSONA_KEY = 'ambassadors.localDemoPersona';
const CUSTOMER_KEY = 'ambassadors.selectedCustomer';

export function DemoSessionProvider({ children }: { children: ReactNode }) {
  const [persona, setPersona] = useState<StaffPersona | null>(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState('maya');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const restoreStarted = useRef(false);
  const customerSelection = useRef(0);
  const workspaceRole: WorkspaceRole = persona === 'manager_demo' ? 'manager' : 'operator';

  const selectPersona = useCallback(async (next: StaffPersona, isRestore = false) => {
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
      setCustomers((await getCustomers()).data);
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
    const next = savedPersona === 'manager_demo' ? 'manager_demo' : 'operator_demo';
    void selectPersona(next, true);
  }, [selectPersona]);

  const selectWorkspaceRole = useCallback(async (role: WorkspaceRole) => {
    if (role === 'operator') return selectPersona('operator_demo');
    if (role === 'manager') return selectPersona('manager_demo');
    return false;
  }, [selectPersona]);

  const selectCustomer = useCallback(async (id: string) => {
    const request = ++customerSelection.current;
    if (!customers.some((customer) => customer.id === id)) {
      try {
        const profile = (await getCustomer(id)).data;
        if (request !== customerSelection.current) return false;
        setCustomers((current) => [...current.filter((customer) => customer.id !== id), profile]);
      } catch (reason) { if (request === customerSelection.current) setError(errorMessage(reason)); return false; }
    }
    setSelectedCustomerId(id);
    try { window.localStorage.setItem(CUSTOMER_KEY, id); } catch { /* Selection remains active for this view. */ }
    return true;
  }, [customers]);

  return <DemoSessionContext.Provider value={{ persona, workspaceRole, selectedCustomerId, customers, busy, restoring, error, selectWorkspaceRole, selectCustomer, refreshCustomers }}>{children}</DemoSessionContext.Provider>;
}

export function useDemoSession() {
  const value = useContext(DemoSessionContext);
  if (!value) throw new Error('DemoSessionProvider is required.');
  return value;
}
