'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CustomerContextView, Product, RecommendationFeedbackValue, RecommendationFeedbackWorkspace } from '../../contracts';
import { ApiError, createIdempotencyKey, errorMessage, isUncertainMutationError } from '../api-client';
import { getPortalCatalog, getPortalCustomer, getPortalRecommendationFeedback, setPortalRecommendationFeedback } from './portal-api';

type Command = Parameters<typeof setPortalRecommendationFeedback>[0];
export function usePortalRecommendationFeedback(customerId: string, enabled: boolean, blocked: boolean, onContext: (view: CustomerContextView) => void, onCatalog: (products: Product[]) => void) {
  const [workspace, setWorkspace] = useState<RecommendationFeedbackWorkspace | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPending] = useState<Command | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [awaitingRank, setAwaitingRank] = useState(false);
  const active = useRef(false);
  const epoch = useRef(0);
  const sequence = useRef(0);
  const currentCustomer = useRef(customerId); currentCustomer.current = customerId;
  const blockedNow = useRef(blocked); blockedNow.current = blocked;
  const onContextNow = useRef(onContext); onContextNow.current = onContext;
  const onCatalogNow = useRef(onCatalog); onCatalogNow.current = onCatalog;
  const busyNow = useRef(false);
  const readOwner = useRef<object | null>(null);
  const keys = useRef(new Map<string, string>());
  const refresh = useCallback(async (explicit = true): Promise<void> => {
    if (!active.current || !enabled || currentCustomer.current !== customerId || document.hidden || !explicit && readOwner.current) return;
    const request = ++sequence.current; const owner = {}; readOwner.current = owner; setRefreshing(true);
    if (explicit) setReady(false);
    try {
      const [feedback, context, catalog] = await Promise.all([getPortalRecommendationFeedback(customerId), getPortalCustomer(customerId), getPortalCatalog()]);
      if (!active.current || currentCustomer.current !== customerId || request !== sequence.current) return;
      if (feedback.revision !== context.feedbackRevision) throw new ApiError('CONFLICT', 'Your choices and personal edit changed while loading. Refresh your edit to see them together.');
      setWorkspace(feedback); onContextNow.current(context); onCatalogNow.current(catalog); setAvailable(true); setReady(true); setReadError(null); setAwaitingRank(false);
    } catch (reason) {
      if (!active.current || currentCustomer.current !== customerId || request !== sequence.current) return;
      setReady(false);
      if (reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') setAvailable(false);
      else { setAvailable(true); setReadError(errorMessage(reason)); }
    } finally { if (readOwner.current === owner) { readOwner.current = null; if (active.current && currentCustomer.current === customerId) setRefreshing(false); } }
  }, [customerId, enabled]);
  useEffect(() => {
    active.current = true; epoch.current++; busyNow.current = false; readOwner.current = null; keys.current.clear();
    setWorkspace(null); setAvailable(null); setReady(false); setBusy(false); setRefreshing(false); setPending(null); setReadError(null); setWriteError(null); setSaved(false); setAwaitingRank(false);
    if (enabled) void refresh();
    const interval = enabled ? window.setInterval(() => { if (!busyNow.current) void refresh(false); }, 5000) : undefined;
    return () => { active.current = false; epoch.current++; sequence.current++; if (interval !== undefined) window.clearInterval(interval); };
  }, [enabled, refresh]);
  async function vote(productId: string, value: RecommendationFeedbackValue | 'clear', replay?: Command) {
    if (!enabled || blockedNow.current || busyNow.current || !active.current || currentCustomer.current !== customerId || !replay && (!workspace || !ready || pending)) return;
    let command = replay;
    if (!command) {
      const signature = JSON.stringify([productId, value, workspace!.revision]);
      let key = keys.current.get(signature); if (!key) { key = createIdempotencyKey('recommendation-feedback'); keys.current.set(signature, key); }
      command = { customerId, productId, value, expectedFeedbackRevision: workspace!.revision, idempotencyKey: key };
    }
    if (command.customerId !== customerId) return;
    const started = epoch.current;
    busyNow.current = true; sequence.current++; setBusy(true); setReady(false); setWriteError(null); setSaved(false);
    try {
      await setPortalRecommendationFeedback(command);
      if (!active.current || epoch.current !== started || currentCustomer.current !== customerId) return;
      setPending(null); setSaved(true); setAwaitingRank(true);
    } catch (reason) {
      if (!active.current || epoch.current !== started || currentCustomer.current !== customerId) return;
      const uncertain = isUncertainMutationError(reason);
      setPending(uncertain ? command : null);
      setWriteError(uncertain ? 'Your choice is not confirmed. Recover the same request before making another choice.' : reason instanceof ApiError && reason.code === 'CONFLICT' ? 'Your saved choices changed. Review the refreshed edit, then choose again explicitly.' : errorMessage(reason));
    } finally {
      if (active.current && epoch.current === started && currentCustomer.current === customerId) { busyNow.current = false; setBusy(false); void refresh(); }
    }
  }
  return { workspace, available, ready, busy, refreshing, pending, readError, writeError, saved, awaitingRank, disabled: blocked || !ready || busy || Boolean(pending), refresh: () => refresh(), vote: (productId: string, value: RecommendationFeedbackValue | 'clear') => vote(productId, value), recover: () => pending ? vote(pending.productId, pending.value, pending) : Promise.resolve() };
}
