import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: true }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));

import { issueSession, type Principal } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { appendCampaignBatchRecipients, createCampaignBatch, launchCampaignBatch, parseBatchList, parseRecipientPage } from '../../src/server/campaign-batches';
import { POST as createRoute } from '../../src/app/api/v1/campaign-batches/route';
import { POST as actionRoute } from '../../src/app/api/v1/campaign-batches/[id]/[action]/route';

const origin = 'http://127.0.0.1:3000';
const workerScript = fileURLToPath(new URL('../../scripts/campaign-batch-worker.mjs', import.meta.url));
const id = '11111111-1111-4111-8111-111111111111';
const at = '2026-11-03T20:00:00Z';
const receipt = { id, name: 'Spring synthetic outreach', sourceVersion: 'spring-v1', contentDigest: createHash('sha256').update('spring-v1\x1fSynthetic offer').digest('hex'), recipientCount: 0, chunkSize: 100 as const, state: 'draft' as const, version: 1, createdAt: at };
const detail = { ...receipt, content: 'Synthetic offer', completedCount: 0, failedCount: 0, attentionCount: 0, cancelledCount: 0, queuedCount: 0, runningCount: 0, launchedAt: null, cancelledAt: null };
const principal: Principal = { actorId: 'manager_demo', role: 'manager', orgId: 'northline', expiresAt: Date.now() + 60_000 };

function request(input: unknown, persona = 'manager_demo', path = '/api/v1/campaign-batches') {
  return new Request(origin + path, { method: 'POST', headers: { cookie: issueSession(persona).cookie.split(';')[0]!, origin, host: '127.0.0.1:3000', 'content-type': 'application/json' }, body: JSON.stringify(input) });
}
beforeEach(() => {
  vi.resetAllMocks(); m.configured = true;
  for (const [name, value] of Object.entries({ AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_APP_ORIGIN: origin, AMBASSADORS_SESSION_SECRET: 'campaign-batch-test-secret-at-least-32-characters' })) vi.stubEnv(name, value);
  m.rpc.mockImplementation(async (name: string) => {
    if (name.endsWith('_create')) return receipt;
    if (name.endsWith('_append')) return { ...detail, recipientCount: 100, version: 2, queuedCount: 100 };
    if (name.endsWith('_get')) return detail;
    if (name.endsWith('_list')) return { asOf: at, items: [receipt], total: 1, hasMore: false };
    if (name.endsWith('_recipients')) return { asOf: at, items: [], total: 0, hasMore: false };
    if (name.endsWith('_launch')) return { batchId: id, state: 'queued', version: 3, affectedRecipients: 100, idempotencyKey: 'campaign-launch-001' };
    throw new Error(name);
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('synthetic campaign batch boundary', () => {
  it('creates a draft with a server-verifiable exact content digest and no transport metadata', async () => {
    const result = await createCampaignBatch(principal, { name: receipt.name, sourceVersion: receipt.sourceVersion, content: 'Synthetic offer', idempotencyKey: 'campaign-create-001', expectedActorId: 'manager_demo' });
    expect(result).toEqual(receipt);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_campaign_batch_create', expect.objectContaining({ p_content: 'Synthetic offer', p_key: 'campaign-create-001' }));
    expect(JSON.stringify(m.rpc.mock.calls)).not.toContain('twilio');
  });
  it('keeps each admission call bounded to 100 recipients and rejects a forged actor before RPC', async () => {
    await expect(appendCampaignBatchRecipients(principal, id, { expectedVersion: 1, customerIds: Array.from({ length: 101 }, (_, i) => `synthetic-customer-${i}`), idempotencyKey: 'campaign-append-001', expectedActorId: 'manager_demo' })).rejects.toThrow();
    await expect(appendCampaignBatchRecipients(principal, id, { expectedVersion: 1, customerIds: ['synthetic-customer-00001'], idempotencyKey: 'campaign-append-002', expectedActorId: 'operator_demo' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
    await expect(appendCampaignBatchRecipients(principal, id, { expectedVersion: 1, customerIds: ['synthetic-customer-00001'], idempotencyKey: 'campaign-append-003', expectedActorId: 'manager_demo' })).resolves.toMatchObject({ recipientCount: 100, version: 2 });
  });
  it('requires manager launch authority and exact content/count confirmation', async () => {
    const response = await actionRoute(request({ expectedVersion: 1, contentDigest: receipt.contentDigest, recipientCount: 1, idempotencyKey: 'campaign-launch-001', expectedActorId: 'manager_demo' }, 'operator_demo', `/api/v1/campaign-batches/${id}/launch`), { params: Promise.resolve({ id, action: 'launch' }) });
    expect(response.status).toBe(403); expect(m.rpc).not.toHaveBeenCalled();
    await expect(launchCampaignBatch(principal, id, { expectedVersion: 1, contentDigest: receipt.contentDigest, recipientCount: 0, idempotencyKey: 'campaign-launch-002', expectedActorId: 'manager_demo' })).rejects.toThrow();
  });
  it('binds cursors to the campaign list and recipient page scope', () => {
    const page = parseBatchList(new Request(origin + '/api/v1/campaign-batches?limit=20&state=draft'));
    expect(page.after).toBeNull();
    expect(() => parseBatchList(new Request(origin + '/api/v1/campaign-batches?limit=20&cursor=forged'))).toThrow(AppError);
    const recipients = parseRecipientPage(new Request(origin + `/api/v1/campaign-batches/${id}/recipients?limit=50`), id);
    expect(recipients.after).toBeNull(); expect(recipients.scope).toContain(id);
  });
});

describe('synthetic campaign worker guard', () => {
  it('refuses hosted URLs before any database call', () => {
    const env = { NODE_ENV: 'test' as const, PATH: process.env.PATH ?? '/usr/bin:/bin', SUPABASE_URL: 'https://hosted.example.test', AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_CAMPAIGN_FAKE_TRANSPORT: 'true', PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'disposable', PGUSER: 'nobody' };
    expect(() => execFileSync(process.execPath, [workerScript], { env, stdio: 'pipe', timeout: 5000 })).toThrow(/local loopback fake-transport/);
  });
  it('accepts arbitrary loopback HTTP ports but requires explicit disposable database selection', () => {
    const env = { NODE_ENV: 'test' as const, PATH: process.env.PATH ?? '/usr/bin:/bin', SUPABASE_URL: 'http://127.0.0.1:49876', AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_CAMPAIGN_FAKE_TRANSPORT: 'true', PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: 'nobody' };
    expect(() => execFileSync(process.execPath, [workerScript], { env, stdio: 'pipe', timeout: 5000 })).toThrow(/explicit disposable PGDATABASE/);
  });
  it.each([
    { PGPORT: '54328', PGDATABASE: 'ordinary-database', AMBASSADORS_CAMPAIGN_REHEARSAL_DATABASE: 'ordinary-database' },
    { PGPORT: '54328', PGDATABASE: 'ambassadors_roadmap_http_123_456_abcdef', AMBASSADORS_CAMPAIGN_REHEARSAL_DATABASE: 'ambassadors_roadmap_http_123_456_123456' },
    { PGPORT: '65536', PGDATABASE: 'ambassadors_roadmap_http_123_456_abcdef', AMBASSADORS_CAMPAIGN_REHEARSAL_DATABASE: 'ambassadors_roadmap_http_123_456_abcdef' },
  ])('rejects an unowned or malformed alternate database target before connecting: %o', target => {
    const env = { NODE_ENV: 'test' as const, PATH: process.env.PATH ?? '/usr/bin:/bin', SUPABASE_URL: 'http://127.0.0.1:49876', AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_CAMPAIGN_FAKE_TRANSPORT: 'true', PGHOST: '127.0.0.1', ...target };
    expect(() => execFileSync(process.execPath, [workerScript], { env, stdio: 'pipe', timeout: 5000 })).toThrow(/explicitly owned loopback HTTP rehearsal/);
  });
});

describe('synthetic campaign draft route', () => {
  it('accepts a same-origin manager draft and rejects unknown query parameters', async () => {
    const response = await createRoute(request({ name: receipt.name, sourceVersion: receipt.sourceVersion, content: 'Synthetic offer', idempotencyKey: 'campaign-create-002', expectedActorId: 'manager_demo' }));
    expect(response.status).toBe(200); expect((await response.json()).data).toEqual(receipt);
    const bad = await createRoute(new Request(origin + '/api/v1/campaign-batches?state=draft', { method: 'POST', headers: { cookie: issueSession('manager_demo').cookie.split(';')[0]!, origin, host: '127.0.0.1:3000', 'content-type': 'application/json' }, body: JSON.stringify({}) }));
    expect(bad.status).toBe(400);
  });
});
