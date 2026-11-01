'use client';
import Link from 'next/link';
import { createContext, useContext, type ReactNode } from 'react';
import { useApplicationSession } from '@/lib/client/use-application-session';
import { SignInPanel, SessionStatus, SessionUnavailable } from './SignInPanel';
const PortalAccount = createContext<{ mode: 'local-demo' | 'supabase'; signOut?: () => Promise<void>; busy?: boolean }>({ mode: 'local-demo' });
export const usePortalAccount = () => useContext(PortalAccount);
export function PortalSessionGate({ customerId, children }: { customerId: string; children: ReactNode }) {
  const auth = useApplicationSession();
  if (auth.config?.configured === false) return <SessionUnavailable retry={auth.retry} busy={auth.checking} />;
  if (auth.config?.mode === 'local-demo' && auth.config.configured) return <PortalAccount.Provider value={{ mode: 'local-demo' }}>{children}</PortalAccount.Provider>;
  if (!auth.session) return <SignInPanel auth={auth} />;
  if (auth.session.role !== 'customer') return <SessionStatus>This storefront requires a customer account.<br /><Link className="inline-link" href="/dashboard">Return to your workspace →</Link> <button type="button" className="button button-secondary" disabled={auth.busy} onClick={() => void auth.signOut()}>Sign out</button></SessionStatus>;
  if (auth.session.customerId !== customerId) return <SessionStatus>Your account can open only your own storefront.<br /><Link className="inline-link" href={'/shop/' + encodeURIComponent(auth.session.customerId!)}>Open your storefront →</Link> <button type="button" className="button button-secondary" disabled={auth.busy} onClick={() => void auth.signOut()}>Sign out</button></SessionStatus>;
  return <PortalAccount.Provider value={{ mode: 'supabase', signOut: auth.signOut, busy: auth.busy || auth.checking }}>{children}</PortalAccount.Provider>;
}
