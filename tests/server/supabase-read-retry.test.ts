import { describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';

type Call = { url: string; method: string; headers: Headers; body: string | undefined };

function response(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function client(fetchImpl: typeof fetch) {
  return createClient('http://127.0.0.1:55433', 'unit-service-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchImpl },
  });
}

describe('Supabase read RPC transport', () => {
  it('uses GET, preserves nullable arguments, and retries one transient 503', async () => {
    const calls: Call[] = [];
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? init.body : undefined });
      return calls.length === 1
        ? response(503, { code: 'PGRST000', message: 'temporary connection failure' }, { 'retry-after': '0' })
        : response(200, { total: 7 });
    };

    const result = await client(fetchImpl).rpc('ambassadors_local_customer_page', {
      p_org: 'northline', p_limit: 20,
    }, { get: true });

    expect(result.error).toBeNull();
    expect(result.data).toEqual({ total: 7 });
    expect(calls).toHaveLength(2);
    expect(calls.every(call => call.method === 'GET')).toBe(true);
    expect(new URL(calls[0].url).searchParams.has('p_q')).toBe(false);
    expect(new URL(calls[0].url).searchParams.has('p_after')).toBe(false);
    expect(calls[1].headers.get('x-retry-count')).toBe('1');
  });

  it('serializes an intentional literal null filter as text', async () => {
    const urls: string[] = [];
    const fetchImpl = async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return response(200, { total: 0 });
    };

    await client(fetchImpl).rpc('ambassadors_local_customer_page', {
      p_org: 'northline', p_q: 'null', p_limit: 20,
    }, { get: true });

    expect(new URL(urls[0]).searchParams.get('p_q')).toBe('null');
  });

  it('retries a GET after a transport rejection', async () => {
    const calls: string[] = [];
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${String(input)}`);
      if (calls.length === 1) throw new TypeError('socket reset');
      return response(200, { total: 7 });
    };

    const result = await client(fetchImpl).rpc('ambassadors_skincare_audience_counts', {
      p_org: 'northline', p_as_of: '2026-11-03T00:00:00.000Z',
      p_early_access_at: '2026-11-01T00:00:00.000Z', p_public_release_at: '2026-11-02T00:00:00.000Z',
    }, { get: true });

    expect(result.error).toBeNull();
    expect(calls).toHaveLength(2);
    expect(calls.every(call => call.startsWith('GET '))).toBe(true);
  }, 10_000);

  it('does not replay default POST mutation or volatile RPC calls after 503', async () => {
    const calls: Call[] = [];
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? init.body : undefined });
      return response(503, { code: 'PGRST000', message: 'temporary connection failure' });
    };
    const db = client(fetchImpl);

    const mutation = await db.rpc('ambassadors_mutation', { p_key: 'mutation-key' });
    const volatileRead = await db.rpc('ambassadors_local_fulfillment_approval_get', { p_case: 'case-id' });

    expect(mutation.error?.code).toBe('PGRST000');
    expect(volatileRead.error?.code).toBe('PGRST000');
    expect(calls).toHaveLength(2);
    expect(calls.map(call => call.method)).toEqual(['POST', 'POST']);
    expect(calls.every(call => call.headers.get('x-retry-count') === null)).toBe(true);
  });
});
