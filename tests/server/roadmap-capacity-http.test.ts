import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { runRoadmapCapacityHttp } from '../../scripts/roadmap-capacity-http.mjs';

const providerSecrets = [
  'OPENAI_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN',
  'RESEND_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY', 'SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL',
];

const baseOptions = (): Record<string, any> => ({
  origin: 'http://127.0.0.1:3210',
  ownedDatabase: 'ambassadors_roadmap_http_1700000000000_1234_abcdef',
  sql: vi.fn((sql: string) => sql.startsWith('select current_database()') || sql.startsWith('select (') ? 't' : ''),
  staffSessions: Array.from({ length: 100 }, (_, index) => ({ actor: index % 2 ? 'manager_demo' : 'operator_demo', cookie: `ambassadors_demo_session=staff-${String(index).padStart(3, '0')}` })),
  fixtureProvenance: { sourceHash: 'unit-fixture-source-v1', source: 'test' },
  durationMs: 90,
  requestTimeoutMs: 100,
  maxRawSamples: 5,
});

function promotionPreviewForTest() {
  return {
    brand: { name: 'Dew Edit', fictional: true },
    asOf: '2026-11-03T00:00:00.000Z',
    campaign: {
      id: 'dew-drop',
      title: 'The Dew Drop',
      productId: 'dew-lip-drop',
      earlyAccessAt: '2026-11-02T00:00:00.000Z',
      publicReleaseAt: '2026-11-06T00:00:00.000Z',
    },
    audience: { total: 12, vip: 4, returning: 4, new: 4, eligible: 12 },
    customers: [{
      customer: { id: 'maya', name: 'Maya Chen' },
      access: {
        campaignId: 'dew-drop', productId: 'dew-lip-drop', opensAt: '2026-11-02T00:00:00.000Z',
        publicReleaseAt: '2026-11-06T00:00:00.000Z', vipEligible: true, eligible: true,
        reason: 'VIP_EARLY_ACCESS', checkedAt: '2026-11-03T00:00:00.000Z',
      },
      recommendations: [{ product: { id: 'dew-lip-clear', name: 'Everyday Lip Veil' }, score: 0.9, reason: 'Routine fit' }],
    }],
    comparison: { limit: 3, total: 12, hasMore: true },
  };
}

function successForUrl(url: string) {
  const parsed = new URL(url);
  const path = parsed.pathname;
  if (path.endsWith('/demo/skincare/promotion-overview')) return promotionPreviewForTest();
  if (path.endsWith('/customers/page')) return { items: [{ id: 'capacity-http-v1-customer-00001', name: 'Capacity Maya 00001' }], total: 1, nextCursor: null, limit: 20 };
  if (path.includes('/customers/')) return { id: decodeURIComponent(path.split('/').at(-1)!), name: 'Capacity detail' };
  if (path.endsWith('/cases/triage/page')) return { items: [{ case: { id: '11111111-1111-4111-8111-111111111111' }, revision: 0, severity: 'normal', dueAt: null, assignee: null }], total: 1, nextCursor: null, limit: 20 };
  if (path.endsWith('/summary')) {
    const runId = path.split('/').at(-2)!;
    return { id: runId, customerId: runCustomerById.get(runId) ?? 'capacity-http-v1-customer-00001', state: 'completed', task: 'Synthetic capacity task' };
  }
  if (path.endsWith('/events/page')) return { items: [{ id: '11111111-1111-4111-8111-111111111111', runId: path.split('/').at(-3), type: 'tool_called', actor: 'brand_agent', timestamp: '2026-11-03T00:00:00.000Z', summary: 'Synthetic capacity event' }], total: 1, nextCursor: null, limit: 20 };
  const caseId = path.split('/').at(-2)!;
  return { caseId, orderId: '11111111-1111-4111-8111-111111111111', customerId: caseCustomerById.get(caseId) ?? 'capacity-http-v1-customer-00001', product: { id: 'capacity-http-v1-product', name: 'Synthetic capacity product', color: 'navy' }, quantity: 1, unitPriceCents: 8900, totalCents: 8900, location: 'SF-STORE', consentReference: null, expiresAt: null, approvalStatus: 'missing', canApprove: false, blockedReason: 'CASE_NOT_PENDING' };
}

function capacityUuid(seed: string) {
  const value = createHash('md5').update(seed).digest('hex');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-4${value.slice(13, 16)}-8${value.slice(17, 20)}-${value.slice(20, 32)}`;
}

async function startKeepAliveServer() {
  const source = `import { createServer } from 'node:http';
const server = createServer((request, response) => {
  const body = '{}';
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(body);
});
server.keepAliveTimeout = 2000;
server.keepAliveTimeoutBuffer = 0;
server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port)));
`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const port = await new Promise<number>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      const parsed = Number(output.trim());
      if (Number.isInteger(parsed) && parsed > 0) {
        child.stdout.off('data', onData);
        resolve(parsed);
      }
    };
    child.stdout.on('data', onData);
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`Keep-alive fixture exited before listening (${code ?? 'signal'}).`)));
  });
  return {
    child,
    origin: `http://127.0.0.1:${port}`,
    close: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    },
  };
}

const runCustomerById = new Map(Array.from({ length: 10_000 }, (_, index) => {
  const number = index + 1;
  return [capacityUuid(`capacity-http-v1:run:${number}`), `capacity-http-v1-customer-${String(number).padStart(5, '0')}`];
}));
const caseCustomerById = new Map(Array.from({ length: 2_500 }, (_, index) => {
  const number = (index + 1) * 4;
  return [capacityUuid(`capacity-http-v1:case:${number}`), `capacity-http-v1-customer-${String(number).padStart(5, '0')}`];
}));

beforeEach(() => {
  for (const name of providerSecrets) vi.stubEnv(name, undefined);
});

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('roadmap mixed HTTP capacity harness', () => {
  it('retains bounded transport failure evidence after the raw sample window advances', async () => {
    const options = baseOptions();
    options.maxRawSamples = 1;
    let first = true;
    options.fetchImpl = async (url: string) => {
      if (first) { first = false; throw new TypeError('private fixture transport message', { cause: { code: 'ECONNRESET' } }); }
      await new Promise(resolve => setTimeout(resolve, 1));
      return new Response(JSON.stringify({ ok: true, data: successForUrl(url) }));
    };
    const report = await runRoadmapCapacityHttp(options);
    expect(report.errorCodes).toEqual({ ECONNRESET: 1 });
    expect(report.errorSamples).toHaveLength(1);
    expect(report.errorSamples[0].errorCode).toBe('ECONNRESET');
    expect(Date.parse(report.errorSamples[0].startedAt)).toBeLessThanOrEqual(Date.parse(report.errorSamples[0].completedAt));
    expect(report.errorWindows.reduce((total: number, window: { errors: number }) => total + window.errors, 0)).toBe(report.requests.errors);
    expect(report.errorWindows[0].codes).toEqual({ ECONNRESET: 1 });
    expect(report.rawSamples).toHaveLength(1);
    expect(JSON.stringify(report)).not.toContain('private fixture transport message');
  });
  it('refuses public origins and inherited hosted Supabase configuration', async () => {
    await expect(runRoadmapCapacityHttp({ ...baseOptions(), origin: 'https://example.test' })).rejects.toThrow(/public origins/);
    vi.stubEnv('SUPABASE_URL', 'https://hosted.supabase.co');
    await expect(runRoadmapCapacityHttp(baseOptions())).rejects.toThrow(/hosted SUPABASE_URL/);
  });

  it('fails closed before seeding when the owned database or marker preflight is not proven', async () => {
    const wrongDatabase = baseOptions();
    wrongDatabase.sql = vi.fn((sql: string) => sql.startsWith('select current_database()') ? 'f' : 't');
    const wrongDatabaseReport = await runRoadmapCapacityHttp(wrongDatabase);
    expect(wrongDatabaseReport.status).toBe('FAILED_RUN');
    expect(wrongDatabaseReport.cleanup.seeded).toBe(false);
    expect(wrongDatabase.sql).toHaveBeenCalledTimes(1);

    const markedDatabase = baseOptions();
    let check = 0;
    markedDatabase.sql = vi.fn((sql: string) => {
      if (sql.startsWith('select current_database()')) return 't';
      if (sql.startsWith('select (') && check++ === 0) return 'f';
      return '';
    });
    const markedReport = await runRoadmapCapacityHttp(markedDatabase);
    expect(markedReport.status).toBe('FAILED_RUN');
    expect(markedReport.cleanup.seeded).toBe(false);
    expect(markedDatabase.sql).toHaveBeenCalledTimes(2);
  });

  it('seeds the bounded synthetic fixture, exercises mixed reads and retains a short-smoke report', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    // Cross a binary exponent boundary: subtracting the two rounded absolute
    // deadlines can incorrectly report 14.99999999999 ms for a full 15 ms wave.
    const monotonicNow = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => 65_500.000000001 + monotonicNow());
    const options = baseOptions();
    const sql = options.sql;
    const requests: string[] = [];
    options.fetchImpl = vi.fn(async (url: string) => {
      requests.push(url);
      await new Promise(resolve => setTimeout(resolve, 1));
      return new Response(JSON.stringify({ ok: true, data: successForUrl(url) }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    options.runAdjoin = vi.fn(async () => ({
      simulatedPurchaseRace: { attempts: 10, distinctOrders: 1, distinctRuns: 1, distinctCases: 1, realMoney: false },
      competingStock: { attempts: 2, completed: 1, stockRemaining: 0, noOversell: true },
      syntheticCampaign: { recipients: 10_000, acceptedFakeReceipts: 10_000, distinctRecipientReceipts: 10_000, queued: 0, running: 0, attention: 0, liveDelivery: false },
      databaseRestart: { safeCheckpointWorkerRestart: true, apiRecovered: true, persistedCountsPreserved: true, realMoney: false, liveDelivery: false },
    }));

    const pending = runRoadmapCapacityHttp(options);
    await vi.advanceTimersByTimeAsync(120);
    const report = await pending;

    expect(report.status).toBe('SHORT_SMOKE_ONLY');
    expect(report.claim).toBe('NOT_PRODUCTION_CAPACITY');
    expect(report.workload).toMatchObject({ customers: 10_000, representativeOrders: 10_000, representativeCases: 2_500, representativeEvents: 50_000, mixedReadOperations: ['customer_search', 'customer_detail', 'case_triage', 'run_summary', 'run_events', 'approval_read', 'promotion_preview'], concurrentStaffSessions: 50, burstConcurrentSessions: 100, burstAdditionalSessions: 50, burstRounds: 2, staffSessionsProvided: 100, staffIdentities: ['operator_demo', 'manager_demo'] });
    expect(report.requests.total).toBeGreaterThanOrEqual(150);
    expect(report.requests.successful).toBe(report.requests.total);
    expect(report.requests.byOperation).toEqual(expect.objectContaining({
      customer_search: expect.any(Object), customer_detail: expect.any(Object), case_triage: expect.any(Object),
      run_summary: expect.any(Object), run_events: expect.any(Object), approval_read: expect.any(Object), promotion_preview: expect.any(Object),
    }));
    expect(report.rawSamples).toHaveLength(5);
    expect(report.rawSamplesTruncated).toBe(true);
    expect(report.payloadBytes.count).toBe(report.requests.total);
    expect(report.latency.searchDetailMs.p50).not.toBeNull();
    expect(report.latency.searchDetailMs.p95).toBeLessThanOrEqual(500);
    expect(report.latency.searchDetailMs.p99).toBeLessThanOrEqual(1_500);
    expect(report.activeClients.peak).toBe(100);
    expect(report.burst).toMatchObject({ requestedWindowMs: 15, roundsRequested: 2, roundsCompleted: 2 });
    expect(report.burst.windows).toHaveLength(2);
    expect(report.burst.windows.every((window: { completed: boolean; observedMs: number }) => window.completed && window.observedMs >= 10)).toBe(true);
    expect(report.adjoin.status).toBe('MEASURED');
    expect(report.gates.browserUsablePage).toBe('UNMEASURED_CUA_REQUIRED');
    expect(report.gates.databaseConnections).toBe('UNMEASURED_OWNED_SQL_OBSERVER_REQUIRED');
    expect(report.gates.osResourceProfile).toBe('UNMEASURED_OS_PROFILE_REQUIRED');
    expect(report.gates.twoByHundredBurst).toBe('MEASURED_SUSTAINED_WINDOWS');
    expect(requests.length).toBe(report.requests.total);
    expect(sql).toHaveBeenCalledTimes(3);
    expect(sql.mock.calls[0][0]).toContain("current_database() = 'ambassadors_roadmap_http_1700000000000_1234_abcdef'");
    expect(sql.mock.calls[1][0]).toContain('capacity-http-v1-customer-%');
    expect(sql.mock.calls[2][0]).toContain('generate_series(1,10000)');
    expect(sql.mock.calls[2][0]).toContain("capacity-http-v1-product");
    expect(sql.mock.calls[2][0]).toContain("substr(md5('capacity-http-v1:run:'||i),1,8)");
    expect(sql.mock.calls[2][0]).toContain('action_receipts');
    expect(requests.some(url => url.includes(capacityUuid('capacity-http-v1:run:2992')))).toBe(true);
    expect(requests.some(url => url.endsWith('/api/v1/demo/skincare/promotion-overview'))).toBe(true);
  });

  it('does not mark the operations gate measured when the callback omits the required 10k campaign proof', async () => {
    const options = baseOptions();
    options.fetchImpl = vi.fn(async (url: string) => new Response(JSON.stringify({ ok: true, data: successForUrl(url) }), { status: 200 }));
    options.runAdjoin = async () => ({ simulatedPurchaseRace: { attempts: 10 }, syntheticCampaign: { recipients: 3 } });

    const report = await runRoadmapCapacityHttp(options);

    expect(report.adjoin.status).toBe('FAILED_CONTRACT');
    expect(report.status).toBe('FAILED_RUN');
    expect(report.gates.purchaseAndCampaignAdjoin).toBe('FAILED_CONTRACT');
  });

  it('retains sanitized worker counts before cleanup without claiming restart or completion', async () => {
    const options = baseOptions();
    options.durationMs = 30;
    options.fetchImpl = vi.fn(async (url: string) => new Response(JSON.stringify({ ok: true, data: successForUrl(url) }), { status: 200 }));
    options.runAdjoin = async () => {
      const failure = new Error('private batch id and raw worker stderr');
      (failure as Error & { capacityFailure?: unknown }).capacityFailure = {
        phase: 'checkpoint_worker', target: 5_000, latestWorkerProgress: 250,
        counts: { admitted: 10_000, accepted: 250, queued: 9_750, running: 0, attention: 0, distinctReceipts: 250 },
      };
      throw failure;
    };

    const report = await runRoadmapCapacityHttp(options);

    expect(report.status).toBe('FAILED_RUN');
    expect(report.failureEvidence).toEqual({ phase: 'checkpoint_worker', target: 5_000, latestWorkerProgress: 250, counts: { admitted: 10_000, accepted: 250, queued: 9_750, running: 0, attention: 0, distinctReceipts: 250 } });
    expect(report.adjoin).toMatchObject({ status: 'FAILED', failureEvidence: report.failureEvidence });
    expect(report.restart.status).toBe('FAILED');
    expect(report.adjoin).not.toHaveProperty('result');
    expect(report.restart).not.toHaveProperty('proof');
    expect(report.gates.workerDatabaseRestart).toBe('FAILED');
    expect(report.gates.purchaseAndCampaignAdjoin).toBe('FAILED');
    expect(JSON.stringify(report)).not.toContain('private batch id');
    expect(JSON.stringify(report)).not.toContain('raw worker stderr');
  });

  it('counts HTTP 200 error envelopes and malformed bounded results as failures', async () => {
    const options = baseOptions();
    options.durationMs = 30;
    options.fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED' } }), { status: 200 }));

    const report = await runRoadmapCapacityHttp(options);

    expect(report.requests.total).toBeGreaterThan(0);
    expect(report.requests.successful).toBe(0);
    expect(report.requests.errors).toBe(report.requests.total);
    expect(report.requests.errorRate).toBe(1);
    expect(report.gates.unexpectedErrorRate).toBe('FAIL');
  });

  it('requires exact customer identity for run summaries and approval reads', async () => {
    const options = baseOptions();
    options.durationMs = 30;
    options.fetchImpl = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      const data = successForUrl(url) as Record<string, unknown>;
      if (path.endsWith('/summary') || path.endsWith('/purchase-approval')) data.customerId = 'capacity-http-v1-customer-mismatch';
      return new Response(JSON.stringify({ ok: true, data }), { status: 200 });
    });

    const report = await runRoadmapCapacityHttp(options);

    expect(report.errorCodes.INVALID_RUN_SUMMARY).toBeGreaterThan(0);
    expect(report.errorCodes.INVALID_APPROVAL_READ).toBeGreaterThan(0);
    expect(report.gates.unexpectedErrorRate).toBe('FAIL');
  });

  it('rejects oversized promotion preview payloads instead of measuring an unbounded audience', async () => {
    const options = baseOptions();
    options.durationMs = 30;
    options.fetchImpl = vi.fn(async (url: string) => {
      const data = successForUrl(url) as Record<string, any>;
      if (new URL(url).pathname.endsWith('/demo/skincare/promotion-overview')) {
        data.customers = Array.from({ length: 4 }, (_, index) => ({ ...data.customers[0], customer: { ...data.customers[0].customer, id: `profile-${index}` } }));
      }
      return new Response(JSON.stringify({ ok: true, data }), { status: 200 });
    });

    const report = await runRoadmapCapacityHttp(options);

    expect(report.errorCodes.INVALID_PROMOTION_PREVIEW).toBeGreaterThan(0);
    expect(report.gates.unexpectedErrorRate).toBe('FAIL');
  });

  it('rejects capacity synthetic customer profiles in the promotion preview', async () => {
    const options = baseOptions();
    options.durationMs = 30;
    options.fetchImpl = vi.fn(async (url: string) => {
      const data = successForUrl(url) as Record<string, any>;
      if (new URL(url).pathname.endsWith('/demo/skincare/promotion-overview')) data.customers[0].customer.id = 'capacity-http-v1-customer-00001';
      return new Response(JSON.stringify({ ok: true, data }), { status: 200 });
    });

    const report = await runRoadmapCapacityHttp(options);

    expect(report.errorCodes.INVALID_PROMOTION_PREVIEW).toBeGreaterThan(0);
    expect(report.gates.unexpectedErrorRate).toBe('FAIL');
  });

  it('requires simulated purchase and non-delivery adjoin proofs', async () => {
    const options = baseOptions();
    options.durationMs = 30;
    options.fetchImpl = vi.fn(async (url: string) => new Response(JSON.stringify({ ok: true, data: successForUrl(url) }), { status: 200 }));
    options.runAdjoin = async () => ({
      simulatedPurchaseRace: { attempts: 10, distinctOrders: 1, distinctRuns: 1, distinctCases: 1, realMoney: true },
      competingStock: { attempts: 2, completed: 1, stockRemaining: 0, noOversell: true },
      syntheticCampaign: { recipients: 10_000, acceptedFakeReceipts: 10_000, distinctRecipientReceipts: 10_000, queued: 0, running: 0, attention: 0, liveDelivery: true },
      databaseRestart: { safeCheckpointWorkerRestart: true, apiRecovered: true, persistedCountsPreserved: true, realMoney: false, liveDelivery: false },
    });

    const report = await runRoadmapCapacityHttp(options);

    expect(report.adjoin.status).toBe('FAILED_CONTRACT');
    expect(report.gates.purchaseAndCampaignAdjoin).toBe('FAILED_CONTRACT');
    expect(report.status).toBe('FAILED_RUN');
  });

  it('waits for a cooperative callback to settle before returning the fixture to parent cleanup', async () => {
    const options = baseOptions();
    let callbackSettled = false;
    options.fetchImpl = vi.fn(async (url: string) => new Response(JSON.stringify({ ok: true, data: successForUrl(url) }), { status: 200 }));
    options.durationMs = 30;
    options.runAdjoin = ({ signal }: { signal: AbortSignal }) => new Promise(resolve => {
      signal.addEventListener('abort', () => setTimeout(() => {
        callbackSettled = true;
        resolve({
          simulatedPurchaseRace: { attempts: 10, distinctOrders: 1, distinctRuns: 1, distinctCases: 1, realMoney: false },
          competingStock: { attempts: 2, completed: 1, stockRemaining: 0, noOversell: true },
          syntheticCampaign: { recipients: 10_000, acceptedFakeReceipts: 10_000, distinctRecipientReceipts: 10_000, queued: 0, running: 0, attention: 0, liveDelivery: false },
          databaseRestart: { safeCheckpointWorkerRestart: true, apiRecovered: true, persistedCountsPreserved: true, realMoney: false, liveDelivery: false },
        });
      }, 5), { once: true });
    });

    const report = await runRoadmapCapacityHttp(options);

    expect(report.adjoin.status).toBe('MEASURED');
    expect(callbackSettled).toBe(true);
    expect(report.cleanupOwner).toBe('parent-http-harness');
    expect(options.sql).toHaveBeenCalledTimes(3);
  });

  it('keeps an all-observation database connection peak when raw observer samples are capped', async () => {
    const options = baseOptions();
    options.durationMs = 1_300;
    options.maxRawSamples = 1;
    let observation = 0;
    options.fetchImpl = vi.fn(async (url: string) => new Response(JSON.stringify({ ok: true, data: successForUrl(url) }), { status: 200 }));
    options.observeConnections = async () => ({ connections: ++observation });

    const report = await runRoadmapCapacityHttp(options);

    expect(report.databaseConnections.status).toBe('MEASURED');
    expect(report.databaseConnections.observationCount).toBeGreaterThanOrEqual(2);
    expect(report.databaseConnections.peakConnections).toBe(observation);
    expect(report.databaseConnections.samples).toHaveLength(1);
  });

  it('cancels pending HTTP work, awaits it, and retains a cancellation report for parent cleanup', async () => {
    const options = baseOptions();
    options.durationMs = 1_000;
    options.requestTimeoutMs = 500;
    options.maxRawSamples = 10;
    options.fetchImpl = vi.fn((_: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) { reject(new Error('aborted')); return; }
      signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const controller = new AbortController();
    options.signal = controller.signal;
    const abortTimer = setTimeout(() => controller.abort(), 10);

    const report = await runRoadmapCapacityHttp(options);
    clearTimeout(abortTimer);

    expect(report.status).toBe('CANCELLED');
    expect(report.cleanup.seeded).toBe(true);
    expect(options.sql).toHaveBeenCalledTimes(3);
    expect(report.requests.cancelled).toBeGreaterThan(0);
  });

  it('handles mixed reads after a blocked fixture and expired keep-alive connections', async () => {
    const server = await startKeepAliveServer();
    try {
      const realFetch = globalThis.fetch;
      const warm = await Promise.all(Array.from({ length: 10 }, () => realFetch(server.origin).then(response => response.text())));
      expect(warm).toHaveLength(10);
      const options = baseOptions();
      options.durationMs = 30;
      const baseSql = options.sql;
      options.sql = vi.fn((statement: string) => {
        const result = baseSql(statement);
        if (statement.startsWith('begin;')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_500);
        return result;
      });
      let firstDispatch = true;
      options.fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
        const request = new URL(url);
        const count = firstDispatch ? 10 : 1;
        firstDispatch = false;
        const responses = await Promise.all(Array.from({ length: count }, () => realFetch(server.origin + request.pathname + request.search, init)));
        await Promise.all(responses.map(response => response.arrayBuffer()));
        return new Response(JSON.stringify({ ok: true, data: successForUrl(url) }), { status: responses[0].status, headers: { 'content-type': 'application/json' } });
      });

      const report = await runRoadmapCapacityHttp(options);
      expect(report.requests.total).toBeGreaterThan(0);
      expect(report.requests.errors).toBe(0);
      expect(report.errorCodes).toEqual({});
    } finally {
      await server.close();
    }
  });
});
