'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CustomerContextView } from '../../contracts';
import { errorMessage, getCustomerContext, isStaffPersona, type DemoPersona } from '../api-client';

type RankingCheck = { checkedAt: string | null; pending: boolean; error: string | null };

export function useAgentLabRanking(customerId: string | null, persona: DemoPersona | null, customerIds: string[]) {
  const scope = JSON.stringify([customerId, persona]);
  const ids = JSON.stringify(customerIds);
  const currentScope = useRef(scope); currentScope.current = scope;
  const alive = useRef(false);
  const sequence = useRef(0);
  const inFlight = useRef(new Map<string, { scope: string; request: number; promise: Promise<void> }>());
  const [snapshots, setSnapshots] = useState<{ persona: DemoPersona | null; views: Record<string, CustomerContextView> }>({ persona: null, views: {} });
  const [observations, setObservations] = useState<{ persona: DemoPersona | null; checks: Record<string, RankingCheck & { scope: string }> }>({ persona: null, checks: {} });
  const [selected, setSelected] = useState<{ scope: string; view: CustomerContextView } | null>(null);
  const [failure, setFailure] = useState<{ scope: string; message: string } | null>(null);
  const read = useCallback((id: string): Promise<void> => {
    if (!isStaffPersona(persona) || document.hidden) return Promise.resolve();
    const pending = inFlight.current.get(id);
    if (pending?.scope === scope) return pending.promise;
    const request = ++sequence.current;
    const record = (update: (previous: RankingCheck) => RankingCheck) => setObservations((previous) => {
      const checks = previous.persona === persona ? previous.checks : {};
      return { persona, checks: { ...checks, [id]: { ...update(checks[id] ?? { checkedAt: null, pending: false, error: null }), scope } } };
    });
    record((previous) => ({ ...previous, pending: true, error: null }));
    if (id === customerId) setFailure(null);
    const current = () => alive.current && currentScope.current === scope && inFlight.current.get(id)?.request === request;
    const promise = (async () => {
      try {
        const result = await getCustomerContext(id);
        if (!current()) return;
        if (result.data.customer.id !== id) throw new Error('The ranked edit does not match this customer.');
        const checkedAt = new Date().toISOString();
        record(() => ({ checkedAt, pending: false, error: null }));
        setSnapshots((previous) => ({ persona, views: { ...(previous.persona === persona ? previous.views : {}), [id]: result.data } }));
        if (id === customerId) { setSelected({ scope, view: result.data }); setFailure(null); }
      } catch (reason) {
        if (current()) {
          const message = errorMessage(reason);
          record((previous) => ({ ...previous, pending: false, error: message }));
          if (id === customerId) setFailure({ scope, message });
        }
      }
      finally { if (inFlight.current.get(id)?.request === request) inFlight.current.delete(id); }
    })();
    inFlight.current.set(id, { scope, request, promise });
    return promise;
  }, [customerId, persona, scope]);
  const refresh = useCallback(() => customerId ? read(customerId) : Promise.resolve(), [customerId, read]);
  const readCurrent = useRef(read); readCurrent.current = read;
  useEffect(() => {
    alive.current = true;
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); inFlight.current.clear(); };
  }, [refresh]);
  useEffect(() => {
    for (const id of JSON.parse(ids) as string[]) void readCurrent.current(id);
  }, [persona, ids]);
  const checks: Record<string, RankingCheck> = observations.persona === persona ? Object.fromEntries(Object.entries(observations.checks).map(([id, check]) => [id, { checkedAt: check.checkedAt, pending: check.scope === scope && check.pending, error: check.error }])) : {};
  return { checks, views: snapshots.persona === persona ? snapshots.views : {}, view: selected?.scope === scope ? selected.view : null, error: failure?.scope === scope ? failure.message : null, refresh };
}
