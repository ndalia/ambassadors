import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppError } from './errors';

if (typeof window !== 'undefined') throw new Error('Database access is server-only');

export const ORG_ID = 'northline';
export function isDbConfigured(): boolean {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

let client: SupabaseClient | undefined;
export function getDb(): SupabaseClient {
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Configure the isolated demo database before performing this action.');
  client ??= createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return client;
}

const codes = new Set(['NOT_CONFIGURED', 'NOT_FOUND', 'INVALID_INPUT', 'UNAUTHORIZED', 'CONSENT_REQUIRED', 'INSUFFICIENT_STOCK', 'STORE_FULFILLMENT_RULE_MISSING', 'APPROVAL_REQUIRED', 'CONFLICT', 'IDEMPOTENCY_REPLAY']);

function credentialReplayDetails(value: unknown): { reason: 'CREDENTIAL_ALREADY_ISSUED'; receipt: Record<string, unknown> } | undefined {
  if (typeof value !== 'string') return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(value); }
  catch { return undefined; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const source = parsed as Record<string, unknown>;
  if (source.reason !== 'CREDENTIAL_ALREADY_ISSUED') return undefined;
  const receiptSource = source.receipt;
  if (!receiptSource || typeof receiptSource !== 'object' || Array.isArray(receiptSource)) {
    return { reason: 'CREDENTIAL_ALREADY_ISSUED', receipt: {} };
  }

  const rawReceipt = receiptSource as Record<string, unknown>;
  const receipt: Record<string, unknown> = {};
  for (const key of ['id', 'customerId', 'productId', 'expiresAt'] as const) {
    if (typeof rawReceipt[key] === 'string') receipt[key] = rawReceipt[key];
  }
  for (const key of ['allowPurchases', 'simulated'] as const) {
    if (typeof rawReceipt[key] === 'boolean') receipt[key] = rawReceipt[key];
  }
  if (typeof rawReceipt.maxPriceCents === 'number' && Number.isFinite(rawReceipt.maxPriceCents)) {
    receipt.maxPriceCents = rawReceipt.maxPriceCents;
  }
  return { reason: 'CREDENTIAL_ALREADY_ISSUED', receipt };
}

export type RpcOptions = { get?: boolean };

export async function rpc<T>(name: string, args: Record<string, unknown>, options?: RpcOptions): Promise<T> {
  const result = options === undefined ? await getDb().rpc(name, args) : await getDb().rpc(name, args, options);
  const { data, error } = result;
  if (error) {
    if (error.message === 'CONFLICT') {
      const credentialReplay = credentialReplayDetails(error.details);
      if (credentialReplay) {
        throw new AppError('CONFLICT', 'This credential was already issued. Use a new idempotency key to issue another.', credentialReplay);
      }
    }
    if (codes.has(error.message)) throw new AppError(error.message, error.details || error.message);
    throw new AppError('INTERNAL_ERROR', 'The database could not complete this action. Check migration and database connectivity.');
  }
  return data as T;
}
