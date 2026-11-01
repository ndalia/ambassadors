'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, advanceBrowserSessionRevision, errorMessage, HOSTED_SESSION_CHECK_EVENT } from '../api-client';
import { getAuthConfiguration, getHostedSession, refreshHostedSession, signInHostedSession, signOutHostedSession, type AuthConfiguration, type HostedSession } from './auth-session';
const identity = (value: HostedSession | null) => value ? value.actorId + ':' + value.role + ':' + (value.customerId ?? '') : '';
export function useApplicationSession() {
  const [config, setConfig] = useState<AuthConfiguration | null>(null); const [session, setSession] = useState<HostedSession | null>(null);
  const [checking, setChecking] = useState(true); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const active = useRef(false); const sequence = useRef(0); const current = useRef<HostedSession | null>(null); const inFlight = useRef(false); const signedOut = useRef(false); const mutation = useRef(false); const read = useRef<AbortController | null>(null);
  const apply = useCallback((value: HostedSession | null) => { if (identity(value) !== identity(current.current)) advanceBrowserSessionRevision(); current.current = value; setSession(value); }, []);
  const check = useCallback(async (freshConfig = false) => {
    if (!active.current || inFlight.current || signedOut.current && !freshConfig) return;
    inFlight.current = true; const generation = ++sequence.current; setChecking(true); setError(null);
    try {
      const mode = await getAuthConfiguration(freshConfig); if (!active.current || generation !== sequence.current) return; setConfig(mode);
      if (mode.mode === 'local-demo' || !mode.configured || signedOut.current) return;
      const controller = new AbortController(); read.current = controller;
      let value: HostedSession;
      try { value = await getHostedSession(controller.signal); if (value.expiresAt <= Date.now() + 30_000) value = await refreshHostedSession(controller.signal); }
      catch (reason) { if (!(reason instanceof ApiError) || reason.code !== 'UNAUTHORIZED') throw reason; value = await refreshHostedSession(controller.signal); }
      if (active.current && generation === sequence.current) apply(value);
    } catch (reason) {
      if (active.current && generation === sequence.current) { apply(null); if (!(reason instanceof ApiError && reason.code === 'UNAUTHORIZED')) setError(errorMessage(reason)); }
    } finally { if (generation === sequence.current) { inFlight.current = false; if (active.current) setChecking(false); } }
  }, [apply]);
  useEffect(() => {
    active.current = true; void check();
    return () => { active.current = false; sequence.current++; read.current?.abort(); inFlight.current = false; };
  }, [check]);
  useEffect(() => {
    if (config?.mode !== 'supabase') return;
    const verify = () => { if (!document.hidden) void check(); };
    window.addEventListener('focus', verify); window.addEventListener(HOSTED_SESSION_CHECK_EVENT, verify); document.addEventListener('visibilitychange', verify);
    const timer = session ? window.setTimeout(() => { void check(); }, Math.max(0, session.expiresAt - Date.now() - 30_000)) : undefined;
    return () => { window.removeEventListener('focus', verify); window.removeEventListener(HOSTED_SESSION_CHECK_EVENT, verify); document.removeEventListener('visibilitychange', verify); if (timer !== undefined) window.clearTimeout(timer); };
  }, [config?.mode, session, check]);
  async function signIn(email: string, password: string) {
    if (inFlight.current || config?.mode !== 'supabase' || !config.configured) return false;
    inFlight.current = true; mutation.current = true; const generation = ++sequence.current; setBusy(true); setError(null);
    try { const value = await signInHostedSession(email, password); if (!active.current || generation !== sequence.current) return false; signedOut.current = false; apply(value); return true; }
    catch (reason) { if (active.current && generation === sequence.current) { apply(null); setError(errorMessage(reason)); } return false; }
    finally { if (generation === sequence.current) { inFlight.current = false; mutation.current = false; if (active.current) setBusy(false); } }
  }
  async function signOut() {
    if (mutation.current) return; mutation.current = true; read.current?.abort(); inFlight.current = true; const generation = ++sequence.current; setBusy(true); setChecking(false); setError(null); signedOut.current = true; apply(null);
    try { await signOutHostedSession(); }
    catch (reason) { if (active.current && generation === sequence.current) setError('Sign out could not be confirmed. ' + errorMessage(reason)); }
    finally { if (generation === sequence.current) { inFlight.current = false; mutation.current = false; if (active.current) setBusy(false); } }
  }
  return { config, session, checking, busy, error, signIn, signOut, retry: () => void check(true) };
}
export type ApplicationSession = ReturnType<typeof useApplicationSession>;
