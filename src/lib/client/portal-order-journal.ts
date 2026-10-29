import { ApiError } from '../api-client';

export type PortalOrderRequestEntry = { customerId: string; productId: string; orderKey: string };
export type PortalPurchaseJournal = { beforeSubmit: (entry: PortalOrderRequestEntry) => void; resolved: (entry: PortalOrderRequestEntry) => void };
export const PORTAL_ORDER_JOURNAL_KEY = 'ambassadors.portalOrderRequests';
const unavailable = () => new ApiError('RECOVERY_UNAVAILABLE', 'Saved order requests could not be safely retained. Checkout is paused; keep this tab and contact support.');
export function sameOrderRequest(left: PortalOrderRequestEntry, right: PortalOrderRequestEntry): boolean {
  return left.customerId === right.customerId && left.productId === right.productId && left.orderKey === right.orderKey;
}
function validEntry(value: unknown): value is PortalOrderRequestEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return Object.keys(entry).sort().join(',') === 'customerId,orderKey,productId' && ['customerId', 'productId'].every((key) => typeof entry[key] === 'string' && entry[key].trim().length > 0 && entry[key].length <= 120) && typeof entry.orderKey === 'string' && entry.orderKey.length >= 8 && entry.orderKey.length <= 160;
}
function validJournal(value: unknown): value is PortalOrderRequestEntry[] {
  return Array.isArray(value) && value.length <= 20 && value.every(validEntry) && new Set(value.map((entry) => entry.orderKey)).size === value.length;
}
export function readPortalOrderJournal(): PortalOrderRequestEntry[] {
  try {
    const raw = window.sessionStorage.getItem(PORTAL_ORDER_JOURNAL_KEY);
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    if (!validJournal(value)) throw unavailable();
    return value;
  } catch { throw unavailable(); }
}
function writeJournal(entries: PortalOrderRequestEntry[]): PortalOrderRequestEntry[] {
  if (!validJournal(entries)) throw unavailable();
  try { window.sessionStorage.setItem(PORTAL_ORDER_JOURNAL_KEY, JSON.stringify(entries)); }
  catch { throw unavailable(); }
  return entries;
}
export function recordPortalOrderRequest(entry: PortalOrderRequestEntry): PortalOrderRequestEntry[] {
  if (!validEntry(entry)) throw unavailable();
  const entries = readPortalOrderJournal();
  if (entries.some((item) => sameOrderRequest(item, entry))) return entries;
  if (entries.some((item) => item.orderKey === entry.orderKey || item.customerId === entry.customerId && item.productId === entry.productId)) throw new ApiError('CONFLICT', 'Check the saved outcome of the earlier order for this product before starting another purchase.');
  if (entries.length >= 20) throw new ApiError('RECOVERY_UNAVAILABLE', 'There are 20 saved order requests. Check their outcomes before starting another purchase.');
  return writeJournal([...entries, entry]);
}
export function forgetPortalOrderRequest(entry: PortalOrderRequestEntry): PortalOrderRequestEntry[] {
  return writeJournal(readPortalOrderJournal().filter((item) => !sameOrderRequest(item, entry)));
}
