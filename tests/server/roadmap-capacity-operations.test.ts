import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyCapacityOperations } from '../../scripts/roadmap-capacity-operations.mjs';

function fixture({ unsafeCheckpoint = false, oversell = false } = {}) {
  let accepted = 0;
  let stockOrder = 0;
  const audiences: string[][] = [];
  const jsonRequest = vi.fn(async (url: string, options: { json?: Record<string, any> }) => {
    const path = new URL(url).pathname;
    const input = options.json;
    let data: any;
    let status = 200;
    if (path.endsWith('/demo/session')) data = { actorId: 'maya', customerId: 'maya', role: 'customer' };
    else if (path.endsWith('/consents')) data = { authorizationToken: 'fixture-consent' };
    else if (path.endsWith('/orders')) {
      if (input!.idempotencyKey.startsWith('stock-order-')) {
        stockOrder += 1;
        const completed = oversell || stockOrder === 1;
        status = completed ? 200 : 202;
        data = { orderId: `stock-order-${stockOrder}`, run: { state: completed ? 'completed' : 'needs_human' }, ...(completed ? {} : { humanCase: { id: 'stock-shortage-case' } }) };
      } else {
        status = 202;
        data = { orderId: 'saved-order', run: { id: 'saved-run', state: 'needs_human' }, humanCase: { id: 'saved-case' } };
      }
    } else if (path.endsWith('/campaign-batches')) data = { id: 'fixture-batch', version: 1, contentDigest: 'fixture-digest' };
    else if (path.endsWith('/recipients')) { audiences.push(input!.customerIds); data = { recipientCount: audiences.length * 100, version: audiences.length + 1 }; }
    else if (path.endsWith('/launch')) data = { affectedRecipients: 10000 };
    else data = { state: 'completed', completedCount: accepted };
    return { response: new Response(null, { status, headers: { 'set-cookie': 'ambassadors_demo_session=fixture; HttpOnly' } }), body: { ok: true, data } };
  });
  const sql = vi.fn((query: string) => {
    if (query.includes("'admitted'")) return JSON.stringify({ admitted: 10000, accepted, queued: 10000 - accepted, running: unsafeCheckpoint ? 1 : 0, attention: 0, receipts: accepted });
    if (query.includes('sum(qty)')) return JSON.stringify({ rows: 2, qty: 0, nonnegative: true });
    if (query.includes('sms_private.outbox')) return '0';
    return '';
  });
  const runWorker = vi.fn(async (_batch: string, maximum: number) => { accepted = Math.min(10000, accepted + maximum); });
  const restartDatabase = vi.fn(async () => ({ apiRecovered: true, mode: 'immediate' }));
  const options = { origin: 'http://127.0.0.1:5000', jsonRequest, dataOf: (result: any) => result.body.data, sql,
    quoteLiteral: (value: string) => "'" + value.replaceAll("'", "''") + "'", staffSessions: [{ actor: 'operator_demo', cookie: 'operator-fixture' }, { actor: 'manager_demo', cookie: 'manager-fixture' }], runWorker, restartDatabase, signal: new AbortController().signal };
  return { options, audiences, jsonRequest, runWorker, restartDatabase };
}

describe('HTTP capacity transactional and checkpoint proof', () => {
  it.each([
    ['--capacity-seconds=0'], ['--capacity-seconds=1801'], ['--capacity-seconds=1800'], ['--capacity-seconds=10', '--capacity-seconds=20'],
  ])('rejects unsafe capacity CLI options before starting a database: %o', (...args) => {
    const script = fileURLToPath(new URL('../../scripts/verify-roadmap-http.mjs', import.meta.url));
    expect(() => execFileSync(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, NODE_ENV: 'test' }, stdio: 'pipe', timeout: 5000 })).toThrow(/Usage:|Capacity duration|30-minute capacity/);
  });
  it('admits exactly ten thousand unique members in bounded chunks, restarts at a safe midpoint and verifies all fake receipts', async () => {
    const f = fixture();
    const result = await verifyCapacityOperations(f.options);
    expect(f.audiences).toHaveLength(100);
    expect(f.audiences.every(chunk => chunk.length === 100)).toBe(true);
    expect(new Set(f.audiences.flat()).size).toBe(10000);
    expect(f.runWorker.mock.calls.map(call => call[1])).toEqual([5000, 10000]);
    expect(f.restartDatabase).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ simulatedPurchaseRace: { attempts: 10, distinctOrders: 1, distinctRuns: 1, distinctCases: 1 }, competingStock: { noOversell: true }, syntheticCampaign: { acceptedFakeReceipts: 10000, distinctRecipientReceipts: 10000, queued: 0 }, databaseRestart: { safeCheckpointWorkerRestart: true, realMoney: false, liveDelivery: false } });
    const purchases = f.jsonRequest.mock.calls.filter(([url]) => url.endsWith('/orders')).map(([, options]) => options.json!);
    expect(purchases).toHaveLength(12);
    expect(new Set(purchases.slice(0, 10).map(item => item.idempotencyKey)).size).toBe(1);
  });
  it('does not restart the database when claimed work is still in flight', async () => {
    const f = fixture({ unsafeCheckpoint: true });
    await expect(verifyCapacityOperations(f.options)).rejects.toThrow(/safe durable midpoint/);
    expect(f.restartDatabase).not.toHaveBeenCalled();
  });
  it('retains bounded batch counts when the worker fails before cleanup', async () => {
    const f = fixture();
    f.runWorker.mockRejectedValueOnce(new Error('private batch id and raw worker stderr'));

    const error = await verifyCapacityOperations(f.options).then(() => null, value => value as Error & { capacityFailure?: any });

    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe('The capacity campaign worker failed before its target.');
    expect(error?.capacityFailure).toEqual({
      phase: 'checkpoint_worker', target: 5_000, latestWorkerProgress: null,
      counts: { admitted: 10_000, accepted: 0, queued: 10_000, running: 0, attention: 0, distinctReceipts: 0 },
    });
    expect(f.restartDatabase).not.toHaveBeenCalled();
    expect(JSON.stringify(error)).not.toContain('private batch id');
    expect(JSON.stringify(error)).not.toContain('raw worker stderr');
  });

  it('rejects oversold stock before admitting a campaign', async () => {
    const f = fixture({ oversell: true });
    await expect(verifyCapacityOperations(f.options)).rejects.toThrow(/oversold/);
    expect(f.audiences).toHaveLength(0);
    expect(f.runWorker).not.toHaveBeenCalled();
  });
  it('honors cancellation before any request or mutation', async () => {
    const f = fixture();
    await expect(verifyCapacityOperations({ ...f.options, signal: AbortSignal.abort() })).rejects.toThrow();
    expect(f.jsonRequest).not.toHaveBeenCalled();
    expect(f.runWorker).not.toHaveBeenCalled();
  });
});
