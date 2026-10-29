'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PortalOrderRequestOutcome } from '../../contracts';
import { ApiError, errorMessage } from '../api-client';
import { closePortalOrderRequest, getPortalOrderRequestOutcome } from './portal-api';
import { forgetPortalOrderRequest, readPortalOrderJournal, recordPortalOrderRequest, sameOrderRequest, type PortalOrderRequestEntry, type PortalPurchaseJournal } from './portal-order-journal';

export function usePortalOrderRecovery(customerId: string, enabled: boolean) {
  const [entries, setEntries] = useState<PortalOrderRequestEntry[]>([]);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, PortalOrderRequestOutcome>>({});
  const [readErrors, setReadErrors] = useState<Record<string, string | undefined>>({});
  const [busyKeys, setBusyKeys] = useState<string[]>([]);
  const entriesRef = useRef(entries), readyRef = useRef(false), errorRef = useRef<string | null>(null);
  const currentCustomer = useRef(customerId); currentCustomer.current = customerId;
  const currentEnabled = useRef(enabled); currentEnabled.current = enabled;
  const active = useRef(false), generation = useRef(0), inFlight = useRef(new Set<string>());
  const install = useCallback((value: PortalOrderRequestEntry[]) => { entriesRef.current = value; if (active.current) setEntries(value); }, []);
  const failedStorage = useCallback((reason: unknown) => { errorRef.current = errorMessage(reason); if (active.current) setStorageError(errorRef.current); }, []);
  useEffect(() => {
    active.current = true;
    try { install(readPortalOrderJournal()); } catch (reason) { failedStorage(reason); }
    readyRef.current = true; setReady(true);
    return () => { active.current = false; generation.current++; };
  }, [install, failedStorage]);
  useEffect(() => { generation.current++; return () => { generation.current++; }; }, [customerId]);
  const beforeSubmit = useCallback((entry: PortalOrderRequestEntry) => {
    if (!active.current || !readyRef.current || errorRef.current) throw new ApiError('RECOVERY_UNAVAILABLE', errorRef.current ?? 'Saved order requests are still loading.');
    if (entry.customerId !== currentCustomer.current || !currentEnabled.current) throw new ApiError('UNAUTHORIZED', 'The storefront customer changed before the order was submitted.');
    try { install(recordPortalOrderRequest(entry)); }
    catch (reason) { if (!(reason instanceof ApiError) || reason.code !== 'CONFLICT') failedStorage(reason); throw reason; }
  }, [install, failedStorage]);
  const resolved = useCallback((entry: PortalOrderRequestEntry) => {
    try { install(forgetPortalOrderRequest(entry)); errorRef.current = null; if (active.current) setStorageError(null); }
    catch (reason) { failedStorage(reason); }
  }, [install, failedStorage]);
  const journal: PortalPurchaseJournal = { beforeSubmit, resolved };
  function blocksProduct(productId: string) { return !ready || Boolean(storageError) || entriesRef.current.some((entry) => entry.customerId === customerId && entry.productId === productId); }
  async function inspect(entry: PortalOrderRequestEntry, close = false): Promise<PortalOrderRequestOutcome | undefined> {
    if (!active.current || !currentEnabled.current || entry.customerId !== currentCustomer.current || inFlight.current.has(entry.orderKey) || !entriesRef.current.some((item) => sameOrderRequest(item, entry))) return;
    const request = generation.current;
    inFlight.current.add(entry.orderKey); setBusyKeys(Array.from(inFlight.current)); setReadErrors((current) => ({ ...current, [entry.orderKey]: undefined }));
    try {
      const outcome = await (close ? closePortalOrderRequest(entry) : getPortalOrderRequestOutcome(entry));
      if (!active.current || request !== generation.current || currentCustomer.current !== entry.customerId || !currentEnabled.current) return;
      setOutcomes((current) => ({ ...current, [entry.orderKey]: outcome }));
      if (outcome.current || outcome.closure) resolved(entry);
      return outcome;
    } catch (reason) {
      if (active.current && request === generation.current && currentCustomer.current === entry.customerId) setReadErrors((current) => ({ ...current, [entry.orderKey]: errorMessage(reason) }));
    } finally { inFlight.current.delete(entry.orderKey); if (active.current) setBusyKeys(Array.from(inFlight.current)); }
  }
  return { entries: entries.filter((entry) => entry.customerId === customerId), outcomes: Object.values(outcomes).filter((outcome) => outcome.customerId === customerId), ready, storageError, readErrors, busyKeys, journal, blocksProduct, check: (entry: PortalOrderRequestEntry) => inspect(entry), close: (entry: PortalOrderRequestEntry) => inspect(entry, true) };
}
