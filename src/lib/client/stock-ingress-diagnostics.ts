import type { Result, StockIngressDiagnostics } from '../../contracts';
import { ApiError } from '../api-client';

export async function getStockIngressDiagnostics(): Promise<StockIngressDiagnostics> {
  const response = await fetch('/api/workflows/stock-ingress-diagnostics', { method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  let result: Result<StockIngressDiagnostics>;
  try { result = await response.json() as Result<StockIngressDiagnostics>; }
  catch { throw new ApiError('INVALID_RESPONSE', 'Stock diagnostics could not be verified.'); }
  if (!response.ok || !result || result.ok !== true) throw new ApiError('UNAVAILABLE', 'Stock diagnostics are unavailable.');
  const data = result.data;
  if (!data || data.limit !== 20 || typeof data.asOf !== 'string' || !Number.isFinite(Date.parse(data.asOf)) || !Array.isArray(data.entries) || data.entries.length > 20 || data.entries.some((entry) => !entry || typeof entry.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry.id) || typeof entry.receivedAt !== 'string' || !Number.isFinite(Date.parse(entry.receivedAt)) || entry.capability !== 'stock_adjustments' || entry.stage !== 'validation' || entry.reason !== 'INVALID_INPUT' || entry.httpStatus !== 400)) throw new ApiError('INVALID_RESPONSE', 'Stock diagnostics could not be verified.');
  return data;
}
