'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PortalCatalogAvailability } from '../../contracts';
import { errorMessage } from '../api-client';
import { getPortalCatalogAvailability } from './portal-api';

export function usePortalAvailability(customerId: string, enabled: boolean) {
  const [snapshot, setSnapshot] = useState<PortalCatalogAvailability | null>(null);
  const [error, setError] = useState<string | null>(null); const [loading, setLoading] = useState(false);
  const active = useRef(false); const generation = useRef(0); const owner = useRef<{ customerId: string } | null>(null); const queued = useRef(false);
  const currentCustomer = useRef(customerId); currentCustomer.current = customerId;
  const refreshLatest = useRef<() => Promise<void>>(async () => {});
  const refresh = useCallback(async () => {
    if (!active.current || !enabled || document.hidden) return;
    if (owner.current) { queued.current = true; return; }
    const request = { customerId }; owner.current = request; queued.current = false; const started = generation.current; setLoading(true);
    try {
      const result = await getPortalCatalogAvailability(customerId);
      if (active.current && started === generation.current && currentCustomer.current === customerId) { setSnapshot(result); setError(null); }
    } catch (reason) {
      if (active.current && started === generation.current && currentCustomer.current === customerId) { setSnapshot(null); setError(errorMessage(reason)); }
    } finally {
      if (owner.current === request) owner.current = null;
      if (active.current) { if (started === generation.current) setLoading(false); if (!owner.current && queued.current && !document.hidden) void refreshLatest.current(); }
    }
  }, [customerId, enabled]);
  refreshLatest.current = refresh;
  useEffect(() => {
    active.current = true; generation.current++; if (owner.current?.customerId !== customerId) owner.current = null; queued.current = false; setSnapshot(null); setError(null); setLoading(false);
    if (enabled) void refresh();
    const interval = window.setInterval(() => { if (!owner.current) void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(); }; document.addEventListener('visibilitychange', visible);
    return () => { active.current = false; generation.current++; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [enabled, refresh]);
  const current = enabled && snapshot?.customerId === customerId ? snapshot : null;
  return { snapshot: current, error, loading, refresh };
}
