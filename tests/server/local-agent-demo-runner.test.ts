import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, localOrigin } from '../../scripts/verify-local-agent-demo.mjs';
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function existingSession() {
  const dir = mkdtempSync(join(tmpdir(), 'ambassadors-session-fixture-')); dirs.push(dir);
  const file = dir + '/cookie'; writeFileSync(file, 'fixture_cookie_not_a_real_session', { mode: 0o600 }); return file;
}
const task = '50000000-0000-4000-8000-000000000001';
describe('local agent demo command safety', () => {
  it('has no I/O by default and refuses a missing existing session before requests', async () => {
    const fetcher = vi.fn(); expect((await main([], fetcher)).status).toBe('PLAN_ONLY');
    await expect(main(['--existing'], fetcher)).rejects.toMatchObject({ code: 'EXISTING_CUSTOMER_SESSION_REQUIRED' }); expect(fetcher).not.toHaveBeenCalled();
  });
  it('refuses non-loopback or credential-bearing targets', () => {
    for (const origin of ['https://hosted.example', 'http://user:password@127.0.0.1:3008', 'http://127.0.0.1:3008/path']) expect(() => localOrigin(origin)).toThrow();
  });
  it('reads an existing owner task/surface twice without issuing credentials, writes or sends', async () => {
    const fetcher = vi.fn(async (input: unknown) => { const url = String(input); return Response.json({ ok: true, data: url.endsWith('/brain') ? { agent: { customerId: 'maya' } }
      : url.endsWith('/surface') ? { taskId: task, expectedVersion: 2, messages: [] } : { id: task, customerId: 'maya', kind: 'prepare_recommendations', version: 2 } }); });
    const result = await main(['--existing', '--task', task, '--session-file', existingSession()], fetcher);
    expect(result).toMatchObject({ status: 'PASSED_EXISTING_APP_SESSION_READS', writes: 'NONE', actualSms: 0 });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(fetcher.mock.calls.map(([url]) => url)).not.toEqual(expect.arrayContaining([expect.stringMatching(/login|refresh|demo\/session/)]));
    expect(JSON.stringify(result)).not.toContain('fixture_cookie');
  });
  it('fails closed on rejected existing auth without retrying or creating a session', async () => {
    const fetcher = vi.fn(async () => Response.json({ ok: false }, { status: 401 }));
    await expect(main(['--existing', '--task', task, '--session-file', existingSession()], fetcher)).rejects.toMatchObject({ code: 'EXISTING_CUSTOMER_SESSION_REJECTED' }); expect(fetcher).toHaveBeenCalledOnce();
  });
});
