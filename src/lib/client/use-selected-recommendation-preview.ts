'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CustomerRecommendationPreview } from '../../contracts';
import { errorMessage, getCustomerRecommendationPreview, type DemoPersona } from '../api-client';

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim().length > 0);
const revision = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
function verifiedPreview(value: unknown, customerId: string): CustomerRecommendationPreview {
  const invalid = () => new Error('The recommendation preview evidence is invalid or does not match this customer.');
  if (!object(value) || value.customerId !== customerId || typeof value.checkedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value.checkedAt) || !Number.isFinite(Date.parse(value.checkedAt)) || !revision(value.profileRevision) || !revision(value.feedbackRevision) || !(value.brainRevision === null || revision(value.brainRevision)) || !object(value.preferences)) throw invalid();
  for (const field of ['styles', 'colors']) {
    const preference = value.preferences[field];
    if (!object(preference) || !['profile', 'customer_confirmed'].includes(preference.source as string) || !strings(preference.values)) throw invalid();
  }
  if (!Array.isArray(value.recommendations) || value.recommendations.length > 10) throw invalid();
  const ids = new Set<string>();
  for (const item of value.recommendations) {
    if (!object(item) || !object(item.product) || !object(item.factors) || typeof item.reason !== 'string' || !Number.isFinite(item.score)) throw invalid();
    const product = item.product;
    if (typeof product.id !== 'string' || !product.id.trim() || ids.has(product.id) || typeof product.name !== 'string' || !product.name.trim() || typeof product.category !== 'string' || typeof product.color !== 'string' || !strings(product.tags) || !Number.isSafeInteger(product.priceCents) || (product.priceCents as number) < 0 || typeof product.isSale !== 'boolean' || typeof product.imageHint !== 'string') throw invalid();
    for (const factor of ['style', 'color', 'budget', 'sale', 'stock', 'feedback']) if (!Number.isFinite(item.factors[factor])) throw invalid();
    ids.add(product.id);
  }
  return value as CustomerRecommendationPreview;
}

export function useSelectedRecommendationPreview(customerId: string | null, persona: DemoPersona | null) {
  const scope = JSON.stringify([persona, customerId]);
  const [snapshot, setSnapshot] = useState<CustomerRecommendationPreview | null>(null);
  const [check, setCheck] = useState({ scope: '', pending: false, error: null as string | null });
  const controller = useRef<{ scope: string; read: () => Promise<void> } | null>(null);
  const refresh = useCallback(() => controller.current?.scope === scope ? controller.current.read() : Promise.resolve(), [scope]);
  useEffect(() => {
    let active = true; let pending: Promise<void> | null = null;
    setSnapshot(null); setCheck({ scope, pending: false, error: null });
    const current = { scope, read };
    async function read(): Promise<void> {
      if (!active || persona !== 'operator_demo' || !customerId || document.hidden) return;
      if (pending) return pending;
      setCheck({ scope, pending: true, error: null });
      pending = (async () => {
        try {
          const result = await getCustomerRecommendationPreview(customerId);
          if (!active || controller.current !== current) return;
          const preview = verifiedPreview(result.data, customerId);
          setSnapshot(preview); setCheck({ scope, pending: false, error: null });
        } catch (reason) { if (active && controller.current === current) setCheck({ scope, pending: false, error: errorMessage(reason) }); }
        finally { pending = null; }
      })();
      return pending;
    }
    controller.current = current; void read();
    const timer = window.setInterval(() => void read(), 5000);
    const visible = () => { if (!document.hidden) void read(); };
    document.addEventListener('visibilitychange', visible); window.addEventListener('focus', visible);
    return () => { active = false; if (controller.current === current) controller.current = null; window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); window.removeEventListener('focus', visible); };
  }, [customerId, persona, scope]);
  return { view: persona === 'operator_demo' && snapshot?.customerId === customerId ? snapshot : null, pending: check.scope === scope && check.pending, error: check.scope === scope ? check.error : null, refresh };
}
