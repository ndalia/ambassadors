'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { DEMO_SESSION_EXPIRED_EVENT, errorMessage, getCustomer, getCustomerDirectory, getCustomersPage, selectDemoPersona } from '@/lib/api-client';
import { useRouter } from 'next/navigation';
import { useApplicationSession, type ApplicationSession } from '@/lib/client/use-application-session';
import { SignInPanel, SessionStatus, SessionUnavailable } from './SignInPanel';
import type { HostedSession } from '@/lib/client/auth-session';
import type { Customer } from '@/contracts';

export type WorkspaceRole = 'operator' | 'manager';
type StaffPersona = 'operator_demo' | 'manager_demo';
type DemoSessionContextValue = {
  authMode?: 'local-demo' | 'supabase';
  hostedSession?: HostedSession;
  signOut?: () => Promise<void>;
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
const CUSTOMER_PAGE_SIZE = 20;

export function DemoSessionProvider({ children }: { children: ReactNode }) {
  const auth = useApplicationSession();
  if (auth.config?.configured === false) return <SessionUnavailable retry={auth.retry} busy={auth.checking} />;
  if (auth.config?.mode === 'local-demo' && auth.config.configured) return <LocalDemoSessionProvider>{children}</LocalDemoSessionProvider>;
  if (!auth.session) return <SignInPanel auth={auth} />;
  if (auth.session.role === 'customer') return <CustomerWorkspaceRedirect customerId={auth.session.customerId!} />;
  return <HostedWorkspaceSession key={auth.session.actorId + ':' + auth.session.role} auth={auth} session={auth.session}>{children}</HostedWorkspaceSession>;
}
function CustomerWorkspaceRedirect({ customerId }: { customerId: string }) {
  const router = useRouter(); useEffect(() => { router.replace('/shop/' + encodeURIComponent(customerId)); }, [customerId, router]);
  return <SessionStatus>Opening your storefront…</SessionStatus>;
}
function HostedWorkspaceSession({ children, auth, session }: { children: ReactNode; auth: ApplicationSession; session: HostedSession }) {
  const persona = session.actorId as StaffPersona; const [customers, setCustomers] = useState<Customer[]>([]); const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [loading, setLoading] = useState(true); const [error, setError] = useState<string | null>(null); const active = useRef(false); const sequence = useRef(0);
  const selection = useRef(0);
  const key = 'ambassadors.hosted.selectedCustomer.' + persona;
  const refreshCustomers = useCallback(async () => {
    const request = ++sequence.current;
    const selectedAtStart = selection.current;
    try { const directory = await getCustomerDirectory(); const response = { data: directory.data.customers }; let saved: string | null = null; try { saved = localStorage.getItem(key); } catch {} if (saved && !response.data.some(item => item.id === saved)) { try { response.data.push((await getCustomer(saved)).data); } catch {} } if (!active.current || request !== sequence.current || selectedAtStart !== selection.current) return; setCustomers(response.data); setSelectedCustomerId(current => response.data.some(item => item.id === current) ? current : (() => { let saved: string | null = null; try { saved = localStorage.getItem(key); } catch {} return response.data.find(item => item.id === saved)?.id ?? response.data[0]?.id ?? ''; })()); setError(null); }
    catch (reason) { if (active.current && request === sequence.current) setError(errorMessage(reason)); }
    finally { if (active.current && request === sequence.current) setLoading(false); }
  }, [key]);
  useEffect(() => { active.current = true; void refreshCustomers(); return () => { active.current = false; sequence.current++; }; }, [refreshCustomers]);
  const selectCustomer = useCallback(async (id: string) => { if (auth.busy || auth.checking) return false; const request = ++selection.current; if (!customers.some(item => item.id === id)) { try { const profile = (await getCustomer(id)).data; if (!active.current || request !== selection.current) return false; setCustomers(current => [...current.slice(0, 50), profile]); } catch (reason) { if (active.current && request === selection.current) setError(errorMessage(reason)); return false; } } if (!active.current || request !== selection.current) return false; setSelectedCustomerId(id); try { localStorage.setItem(key, id); } catch {} return true; }, [customers, key, auth.busy, auth.checking]);
  if (loading) return <SessionStatus>Loading your workspace…<br /><button type="button" className="button button-secondary" disabled={auth.busy} onClick={() => void auth.signOut()}>Sign out</button></SessionStatus>;
  if (error && !customers.length) return <SessionStatus>{error}<br /><button type="button" className="button button-secondary" onClick={() => void refreshCustomers()}>Retry workspace</button> <button type="button" className="button button-secondary" onClick={() => void auth.signOut()}>Sign out</button></SessionStatus>;
  return <DemoSessionContext.Provider value={{ authMode: 'supabase', hostedSession: session, signOut: auth.signOut, persona, workspaceRole: session.role as WorkspaceRole, selectedCustomerId, customers, busy: auth.busy || auth.checking, restoring: false, error: auth.error ?? error, selectWorkspaceRole: async () => false, selectCustomer, refreshCustomers }}>{children}</DemoSessionContext.Provider>;
}
function LocalDemoSessionProvider({ children }: { children: ReactNode }) {
  const [persona, setPersona] = useState<StaffPersona | null>(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState('maya');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const restoreStarted = useRef(false);
  const customerSelection = useRef(0);
  const sessionGeneration = useRef(0);
  const selectedCustomer = useRef('maya');
  const directorySequence = useRef(0);
  const directoryAbort = useRef<AbortController | null>(null);
  const workspaceRole: WorkspaceRole = persona === 'manager_demo' ? 'manager' : 'operator';

  const selectPersona = useCallback(async (next: StaffPersona, isRestore = false) => {
    setBusy(true); setError(null);
    try {
      const session = (await selectDemoPersona(next)).data;
      sessionGeneration.current++;
      customerSelection.current++;
      directorySequence.current++;
      directoryAbort.current?.abort();
      directoryAbort.current = null;
      setPersona(next);
      setExpiresAt(Date.parse(session.expiresAt));
      window.localStorage.setItem(PERSONA_KEY, next);
      return true;
    } catch (reason) { setError(errorMessage(reason)); return false; }
    finally { setBusy(false); if (isRestore) setRestoring(false); }
  }, []);

  const expireSession = useCallback(() => {
    sessionGeneration.current++;
    customerSelection.current++;
    directorySequence.current++;
    directoryAbort.current?.abort();
    directoryAbort.current = null;
    setPersona(null); setExpiresAt(null); setCustomers([]);
    setError('Your local demo session expired or is unavailable. Select a role to continue.');
  }, []);

  useEffect(() => {
    window.addEventListener(DEMO_SESSION_EXPIRED_EVENT, expireSession);
    return () => window.removeEventListener(DEMO_SESSION_EXPIRED_EVENT, expireSession);
  }, [expireSession]);

  useEffect(() => {
    if (expiresAt === null) return;
    const generation = sessionGeneration.current;
    const checkExpiry = () => { if (generation === sessionGeneration.current && Date.now() >= expiresAt) expireSession(); };
    const timer = window.setTimeout(checkExpiry, Math.max(0, expiresAt - Date.now()));
    window.addEventListener('focus', checkExpiry);
    document.addEventListener('visibilitychange', checkExpiry);
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', checkExpiry); document.removeEventListener('visibilitychange', checkExpiry); };
  }, [expiresAt, expireSession]);

  const refreshCustomers = useCallback(async () => {
    if (!persona) return;
    const generation = sessionGeneration.current;
    const request = ++directorySequence.current;
    const selection = customerSelection.current;
    directoryAbort.current?.abort();
    const controller = new AbortController();
    directoryAbort.current = controller;
    try {
      const result = await getCustomersPage({ limit: CUSTOMER_PAGE_SIZE }, controller.signal);
      if (generation !== sessionGeneration.current || request !== directorySequence.current || selection !== customerSelection.current || controller.signal.aborted) return;
      let preferred = selectedCustomer.current || 'maya';
      try { preferred = window.localStorage.getItem(CUSTOMER_KEY) || preferred; } catch { /* Keep the in-memory selection. */ }
      const firstPage = result.data.items;
      let next = firstPage;
      if (preferred && !firstPage.some(customer => customer.id === preferred)) {
        try {
          const profile = (await getCustomer(preferred)).data;
          if (profile) next = [...firstPage, profile];
        } catch { /* A stale browser selection must not hide the current directory. */ }
        if (generation !== sessionGeneration.current || request !== directorySequence.current || selection !== customerSelection.current || controller.signal.aborted) return;
      }
      const selected = next.some(customer => customer.id === preferred) ? preferred : next[0]?.id ?? '';
      selectedCustomer.current = selected;
      setCustomers(next);
      setSelectedCustomerId(selected);
      if (selected && selected !== preferred) { try { window.localStorage.setItem(CUSTOMER_KEY, selected); } catch {} }
      setError(null);
    } catch (reason) {
      if (generation === sessionGeneration.current && request === directorySequence.current && selection === customerSelection.current && !controller.signal.aborted) setError(errorMessage(reason));
    } finally {
      if (directoryAbort.current === controller) directoryAbort.current = null;
    }
  }, [persona]);

  useEffect(() => { void refreshCustomers(); }, [refreshCustomers]);

  useEffect(() => {
    if (restoreStarted.current) return;
    restoreStarted.current = true;
    let savedPersona: string | null = null;
    try {
      savedPersona = window.localStorage.getItem(PERSONA_KEY);
      const savedCustomer = window.localStorage.getItem(CUSTOMER_KEY);
      if (savedCustomer) { selectedCustomer.current = savedCustomer; setSelectedCustomerId(savedCustomer); }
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
    const generation = sessionGeneration.current;
    if (!customers.some((customer) => customer.id === id)) {
      try {
        const profile = (await getCustomer(id)).data;
        if (request !== customerSelection.current || generation !== sessionGeneration.current) return false;
        setCustomers((current) => current.some(customer => customer.id === id) ? current : [...current.slice(0, CUSTOMER_PAGE_SIZE), profile]);
      } catch (reason) { if (request === customerSelection.current && generation === sessionGeneration.current) setError(errorMessage(reason)); return false; }
    }
    if (request !== customerSelection.current || generation !== sessionGeneration.current) return false;
    selectedCustomer.current = id;
    setSelectedCustomerId(id);
    try { window.localStorage.setItem(CUSTOMER_KEY, id); } catch { /* Selection remains active for this view. */ }
    return true;
  }, [customers]);

  return <DemoSessionContext.Provider value={{ authMode: 'local-demo', persona, workspaceRole, selectedCustomerId, customers, busy, restoring, error, selectWorkspaceRole, selectCustomer, refreshCustomers }}>{children}</DemoSessionContext.Provider>;
}

export function useDemoSession() {
  const value = useContext(DemoSessionContext);
  if (!value) throw new Error('DemoSessionProvider is required.');
  return value;
}
