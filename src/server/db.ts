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

const codes = new Set(['NOT_FOUND', 'INVALID_INPUT', 'UNAUTHORIZED', 'CONSENT_REQUIRED', 'INSUFFICIENT_STOCK', 'STORE_FULFILLMENT_RULE_MISSING', 'APPROVAL_REQUIRED', 'CONFLICT', 'IDEMPOTENCY_REPLAY']);
export async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getDb().rpc(name, args);
  if (error) {
    if (codes.has(error.message)) throw new AppError(error.message, error.details || error.message);
    throw new AppError('INTERNAL_ERROR', 'The database could not complete this action. Check migration and database connectivity.');
  }
  return data as T;
}
