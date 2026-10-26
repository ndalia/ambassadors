'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { errorMessage, isDemoPersona, selectDemoPersona, type DemoPersona } from '@/lib/api-client';

type DemoSessionContextValue = {
  persona: DemoPersona | null;
  busy: boolean;
  restoring: boolean;
  error: string | null;
  selectPersona: (persona: DemoPersona) => Promise<void>;
};

const DemoSessionContext = createContext<DemoSessionContextValue | null>(null);
const PERSONA_KEY = 'ambassadors.localDemoPersona';

export function DemoSessionProvider({ children }: { children: ReactNode }) {
  const [persona, setPersona] = useState<DemoPersona | null>(null);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const restoreStarted = useRef(false);

  const selectPersona = useCallback(async (next: DemoPersona, isRestore = false) => {
    setBusy(true);
    setError(null);
    try {
      await selectDemoPersona(next);
      setPersona(next);
      try {
        window.localStorage.setItem(PERSONA_KEY, next);
      } catch {
        setError('The local demo session is active, but this browser could not remember the selected persona.');
      }
    } catch (reason) {
      if (isRestore) {
        try { window.localStorage.removeItem(PERSONA_KEY); } catch { /* the picker remains available */ }
        setPersona(null);
      }
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
      if (isRestore) setRestoring(false);
    }
  }, []);

  useEffect(() => {
    if (restoreStarted.current) return;
    restoreStarted.current = true;
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(PERSONA_KEY);
    } catch {
      setError('This browser cannot restore a saved demo persona. Choose one manually.');
      setRestoring(false);
      return;
    }
    if (!isDemoPersona(saved)) {
      setRestoring(false);
      return;
    }
    void selectPersona(saved, true);
  }, [selectPersona]);

  return (
    <DemoSessionContext.Provider value={{ persona, busy, restoring, error, selectPersona }}>
      {children}
    </DemoSessionContext.Provider>
  );
}

export function useDemoSession() {
  const value = useContext(DemoSessionContext);
  if (!value) throw new Error('DemoSessionProvider is required.');
  return value;
}
