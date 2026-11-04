import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const workerPath = fileURLToPath(new URL('../../scripts/campaign-batch-worker.mjs', import.meta.url));
const batchId = '11111111-1111-4111-8111-111111111111';

function fakePsqlScript(pidFile: string, mode: 'ok' | 'fail'): string {
  return `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
const pidFile = ${JSON.stringify(pidFile)};
const mode = ${JSON.stringify(mode)};
if (pidFile) appendFileSync(pidFile, String(process.pid) + '\\n');
let input = '';
let queryCount = 0;
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  let match;
  while ((match = /\\\\echo ([^\\n]+)\\n/.exec(input))) {
    const before = input.slice(0, match.index);
    input = input.slice(match.index + match[0].length);
    queryCount += 1;
    if (mode === 'fail' && queryCount === 3) {
      process.stderr.write('PRIVATE SQL DETAIL\\n');
      process.exit(7);
    }
    const value = before.includes('ambassadors_campaign_batch_claim')
      ? JSON.stringify({ recipient: { id: '22222222-2222-4222-8222-222222222222' }, fence: 1 })
      : '';
    process.stdout.write(value + '\\n' + match[1] + '\\n');
  }
});
`;
}

async function runWorker(max: number, mode: 'ok' | 'fail') {
  const directory = mkdtempSync(join(tmpdir(), 'ambassadors-campaign-worker-test-'));
  const psqlPath = join(directory, 'psql');
  const pidFile = join(directory, 'pids');
  writeFileSync(psqlPath, fakePsqlScript(pidFile, mode), { mode: 0o700 });
  chmodSync(psqlPath, 0o700);
  const child = spawn(process.execPath, [workerPath, batchId], {
    env: {
      PATH: `${directory}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      NODE_ENV: 'production',
      SUPABASE_URL: 'http://127.0.0.1:54329',
      AMBASSADORS_AUTH_MODE: 'local',
      AMBASSADORS_LOCAL_DEMO: 'true',
      AMBASSADORS_CAMPAIGN_FAKE_TRANSPORT: 'true',
      AMBASSADORS_CAMPAIGN_WORKER_MAX: String(max),
      PGHOST: '127.0.0.1',
      PGPORT: '54329',
      PGDATABASE: 'fake-db',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const pids = existsSync(pidFile) ? readFileSync(pidFile, 'utf8').trim().split(/\s+/).filter(Boolean) : [];
  rmSync(directory, { recursive: true, force: true });
  return { ...result, stdout, stderr, pids };
}

describe('persistent campaign worker database session', () => {
  it('uses one psql child for serialized claim and settle queries and emits bounded progress', async () => {
    const result = await runWorker(251, 'ok');
    expect(result.code).toBe(0);
    expect(result.signal).toBeNull();
    expect(new Set(result.pids).size).toBe(1);
    const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(lines).toContainEqual({ processed: 250 });
    expect(lines.at(-1)).toEqual({ processed: 251, fakeTransport: true, batchId });
  });

  it('fails generically and closes the persistent psql child after a midstream database failure', async () => {
    const result = await runWorker(10, 'fail');
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('The local campaign worker database call failed.');
    expect(result.stderr).not.toContain('PRIVATE SQL DETAIL');
    expect(result.pids).toHaveLength(1);
    const pid = Number(result.pids[0]);
    expect(Number.isSafeInteger(pid)).toBe(true);
    expect(() => process.kill(pid, 0)).toThrow();
  });
});
