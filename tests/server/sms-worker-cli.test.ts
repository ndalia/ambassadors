import { describe, expect, it } from 'vitest';
import { localWorkerOrigin, parseArgs, pollSmsWorker } from '../../scripts/sms-worker.mjs';

describe('local SMS worker CLI', () => {
  it('restricts targets to loopback and parses only bounded polling options', () => {
    expect(localWorkerOrigin('http://127.0.0.1:3008')).toBe('http://127.0.0.1:3008');
    expect(() => localWorkerOrigin('https://example.com')).toThrow();
    expect(() => parseArgs(['--unknown'])).toThrow();
    expect(() => parseArgs(['--origin'])).toThrow();
    expect(parseArgs(['--origin', 'http://localhost:3008', '--interval-ms', '200'])).toEqual({ help: false, origin: 'http://localhost:3008', pollIntervalMs: 200 });
  });

  it('uses one strict key-only POST at a time and stops cleanly without logging credentials', async () => {
    const controller = new AbortController();
    const calls: { url: string; init?: RequestInit }[] = [];
    const result = await pollSmsWorker({
      origin: 'http://127.0.0.1:3008', token: 'cli-worker-private-token', intervalMs: 50, signal: controller.signal,
      keyFactory: () => 'sms-worker-cli-key',
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), init }); controller.abort();
        return new Response(JSON.stringify({ ok: true, data: { idle: false, processed: true, receipt: { id: 'id', taskId: 'task', channel: 'sms', state: 'accepted' } } }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    expect(result).toEqual({ status: 'STOPPED', ticks: 1, processed: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://127.0.0.1:3008/api/internal/sms/run');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.body).toBe(JSON.stringify({ key: 'sms-worker-cli-key' }));
    expect((calls[0].init?.headers as Record<string, string>).authorization).toBe('Bearer cli-worker-private-token');
  });

  it('replays a lost HTTP acknowledgement with the same global key', async () => {
    const controller = new AbortController();
    const bodies: string[] = [];
    let calls = 0;
    const result = await pollSmsWorker({
      origin: 'http://127.0.0.1:3008', token: 'cli-worker-private-token', intervalMs: 50, signal: controller.signal,
      keyFactory: () => 'sms-worker-replay-key',
      fetchImpl: async (_url, init) => {
        bodies.push(String(init?.body)); calls += 1;
        if (calls === 1) throw new TypeError('socket reset');
        controller.abort();
        return new Response(JSON.stringify({ ok: true, data: { idle: true, processed: false, receipt: null } }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    expect(result.ticks).toBe(1); expect(calls).toBe(2); expect(bodies[0]).toBe(bodies[1]);
  });
});
