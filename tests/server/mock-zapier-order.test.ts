import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  assertExecuteConfiguration,
  createOrLoadMockOrderArtifact,
  main,
  sendMockZapierOrder,
} from '../../scripts/mock-zapier-order.mjs';

const origin = 'http://127.0.0.1:3000';
const token = 'private-zapier-token-' + 'x'.repeat(40);
const fields = {
  externalOrderId: 'merchant-order-mock-001',
  customerId: 'maya',
  productId: 'denim-wide-01',
  quantity: 2,
  paidTotalCents: 4000,
  occurredAt: '2026-10-28T12:00:00Z',
};
const receipt = { id: '11111111-1111-4111-8111-111111111111', eventId: '', customerId: 'maya', externalOrderId: 'merchant-order-mock-001', status: 'recorded' };

let temporary = '';
beforeEach(() => { temporary = mkdtempSync(`${tmpdir()}/ambassadors-mock-zapier-order-test-`); });
afterEach(() => { rmSync(temporary, { recursive: true, force: true }); });

describe('provider-free Zapier order mock runner', () => {
  it('stores and replays the exact same event body across calls', () => {
    const artifactPath = resolve(temporary, 'order.json');
    const first = createOrLoadMockOrderArtifact(artifactPath, fields);
    const replay = createOrLoadMockOrderArtifact(artifactPath, fields);

    expect(first.reused).toBe(false);
    expect(replay.reused).toBe(true);
    expect(replay.payload).toEqual(first.payload);
    expect(replay.body).toBe(first.body);
    expect(replay.bodySha256).toBe(first.bodySha256);
    expect(JSON.parse(readFileSync(artifactPath, 'utf8')).body).toBe(first.body);

    const secondProcess = JSON.parse(execFileSync(process.execPath, [
      resolve(process.cwd(), 'scripts/mock-zapier-order.mjs'), '--dry-run', '--artifact', artifactPath,
    ], { encoding: 'utf8' }));
    expect(secondProcess.payload.eventId).toBe(first.payload.eventId);
    expect(secondProcess.body).toBe(first.body);
  });

  it('sends the artifact body with a server-only bearer and no browser origin headers', async () => {
    const artifact = createOrLoadMockOrderArtifact(resolve(temporary, 'order.json'), fields);
    const boundReceipt = { ...receipt, eventId: artifact.payload.eventId };
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init: RequestInit) => new Response(JSON.stringify({ ok: true, data: boundReceipt }), { status: 200 }));
    const fetchImpl = fetchMock as unknown as typeof fetch;

    const result = await sendMockZapierOrder({ origin, artifact, token, fetchImpl });
    const [url, init] = fetchMock.mock.calls[0]!;
    const headers = new Headers(init.headers);
    expect(result).toEqual({ status: 200, data: boundReceipt });
    expect(url).toBe(`${origin}/api/integrations/mock/order-events`);
    expect(init.method).toBe('POST');
    expect(init.body).toBe(artifact.body);
    expect(headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.has('origin')).toBe(false);
    expect(headers.has('sec-fetch-site')).toBe(false);
  });

  it('redacts an untrusted 401 response instead of exposing its body or token', async () => {
    const artifact = createOrLoadMockOrderArtifact(resolve(temporary, 'order.json'), fields);
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init: RequestInit) => new Response(JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED', message: `token=${token}`, details: { token } } }), { status: 401 }));
    const fetchImpl = fetchMock as unknown as typeof fetch;

    const failure = await sendMockZapierOrder({ origin, artifact, token, fetchImpl }).catch(error => error as Error & { code?: string });
    expect(failure).toMatchObject({ code: 'REMOTE_REJECTED' });
    const message = (failure as Error).message;
    expect(message).toBe('The local order ingress rejected the event (HTTP 401, UNAUTHORIZED).');
    expect(message).not.toContain(token);
  });

  it('rejects an unbound success receipt before printing it', async () => {
    const artifact = createOrLoadMockOrderArtifact(resolve(temporary, 'order.json'), fields);
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init: RequestInit) => new Response(JSON.stringify({ ok: true, data: { ...receipt, eventId: 'wrong-event' } }), { status: 200 }));
    const fetchImpl = fetchMock as unknown as typeof fetch;

    await expect(sendMockZapierOrder({ origin, artifact, token, fetchImpl })).rejects.toMatchObject({ code: 'REMOTE_REJECTED' });
  });

  it('rejects a foreign origin before invoking transport', async () => {
    const artifact = createOrLoadMockOrderArtifact(resolve(temporary, 'order.json'), fields);
    const fetchImpl = vi.fn();

    await expect(sendMockZapierOrder({ origin: 'https://merchant.example', artifact, token, fetchImpl })).rejects.toMatchObject({ code: 'CONFIGURATION' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('requires private app configuration in execute mode and does not create an artifact first', async () => {
    const artifactPath = resolve(temporary, 'missing.json');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await main(['--execute', '--artifact', artifactPath], {
        NODE_ENV: 'test',
        AMBASSADORS_AUTH_MODE: 'local',
        AMBASSADORS_LOCAL_DEMO: 'true',
        AMBASSADORS_APP_ORIGIN: origin,
        AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED: 'true',
        SUPABASE_URL: 'http://127.0.0.1:54321',
        SUPABASE_SERVICE_ROLE_KEY: 'server-only',
      });
      expect(result).toBe(1);
      expect(errorSpy.mock.calls[0]?.[0]).toContain('AMBASSADORS_ZAPIER_TOKEN');
      expect(existsSync(artifactPath)).toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('accepts only the exact loopback app origin for execute configuration', () => {
    expect(assertExecuteConfiguration(origin, {
      NODE_ENV: 'test',
      AMBASSADORS_AUTH_MODE: 'local',
      AMBASSADORS_LOCAL_DEMO: 'true',
      AMBASSADORS_APP_ORIGIN: origin,
      AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED: 'true',
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_SERVICE_ROLE_KEY: 'server-only',
      AMBASSADORS_ZAPIER_TOKEN: token,
    })).toBe(origin);
    expect(() => assertExecuteConfiguration('http://127.0.0.1:3001', {
      NODE_ENV: 'test',
      AMBASSADORS_AUTH_MODE: 'local',
      AMBASSADORS_LOCAL_DEMO: 'true',
      AMBASSADORS_APP_ORIGIN: origin,
      AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED: 'true',
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_SERVICE_ROLE_KEY: 'server-only',
      AMBASSADORS_ZAPIER_TOKEN: token,
    })).toThrow('exact AMBASSADORS_APP_ORIGIN');
  });

  it('refuses hosted Supabase data in execute mode', () => {
    expect(() => assertExecuteConfiguration(origin, {
      NODE_ENV: 'test',
      AMBASSADORS_AUTH_MODE: 'local',
      AMBASSADORS_LOCAL_DEMO: 'true',
      AMBASSADORS_APP_ORIGIN: origin,
      AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED: 'true',
      SUPABASE_URL: 'https://hosted.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'server-only',
      AMBASSADORS_ZAPIER_TOKEN: token,
    })).toThrow('HTTP loopback database URL');
  });

  it('does not echo an unknown option value that could be a credential', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await main([`--token=${token}`])).toBe(1);
      expect(errorSpy.mock.calls[0]?.[0]).not.toContain(token);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
