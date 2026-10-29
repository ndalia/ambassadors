import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const script = fileURLToPath(new URL('../../scripts/verify-local-queued-campaigns.mjs', import.meta.url));
const directories: string[] = [];
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }); });
function run(args: string[], guard = true) {
  const directory = mkdtempSync(join(tmpdir(), 'queued-campaign-verifier-')); directories.push(directory);
  const trace = join(directory, 'calls.jsonl');
  writeFileSync(join(directory, 'psql'), `#!/usr/bin/env node
import { appendFileSync,readFileSync } from 'node:fs';
const input=readFileSync(0,'utf8');
appendFileSync(process.env.QC_TRACE,JSON.stringify({input,host:process.env.PGHOST,port:process.env.PGPORT,database:process.env.PGDATABASE,hostAddress:process.env.PGHOSTADDR})+'\\n');
console.log(input.includes('inet_server_port')?process.env.QC_GUARD:'t');
`);
  chmodSync(join(directory, 'psql'), 0o755);
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${directory}${delimiter}${process.env.PATH}`,
    QC_TRACE: trace, QC_GUARD: guard ? 't' : 'f', PGHOST: 'production.invalid', PGHOSTADDR: '203.0.113.1', PGDATABASE: 'production', PGPORT: '5432' } });
  let calls: Array<{ input: string; host: string; port: string; database: string; hostAddress?: string }> = [];
  try { calls = readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch {}
  return { result, calls };
}
describe('queued campaign disposable verifier safety', () => {
  it('rejects omitted confirmation and a primary or foreign database name before connecting', () => {
    for (const args of [[], ['--confirm-disposable-db', 'ambassadors_demo_20261028'], ['--confirm-disposable-db', 'production']]) {
      const { result, calls } = run(args); expect(result.status).not.toBe(0); expect(calls).toEqual([]);
    }
  });
  it('refuses a preexisting disposable target without create/drop and ignores ambient PG destinations', () => {
    const { result, calls } = run(['--confirm-disposable-db', 'ambassadors_queued_campaigns_test']);
    expect(result.status).not.toBe(0); expect(result.stderr).toContain('Disposable target must not already exist');
    expect(calls).toHaveLength(2);
    expect(calls.every(call => call.host === '127.0.0.1' && call.port === '54329' && call.database === 'postgres' && call.hostAddress === undefined)).toBe(true);
    expect(calls.some(call => /create database|drop database/i.test(call.input))).toBe(false);
  });
  it('fails the observed loopback guard before any creation or cleanup command', () => {
    const { result, calls } = run(['--confirm-disposable-db', 'ambassadors_queued_campaigns_test'], false);
    expect(result.status).not.toBe(0); expect(calls).toHaveLength(1);
    expect(calls.some(call => /create database|drop database/i.test(call.input))).toBe(false);
  });
});
