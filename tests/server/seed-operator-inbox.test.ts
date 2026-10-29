import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const script = fileURLToPath(new URL('../../scripts/seed-operator-inbox.mjs', import.meta.url));
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function run(args: string[]) {
  const directory = mkdtempSync(join(tmpdir(), 'operator-inbox-test-')); directories.push(directory);
  const trace = join(directory, 'trace.json');
  const mock = join(directory, 'psql');
  writeFileSync(mock, `#!/usr/bin/env node
import { readFileSync,writeFileSync } from 'node:fs';
const input=readFileSync(0,'utf8');
writeFileSync(process.env.INBOX_TRACE,JSON.stringify({args:process.argv.slice(2),host:process.env.PGHOST,database:process.env.PGDATABASE,hostAddress:process.env.PGHOSTADDR,input}));
console.log(JSON.stringify({batch:'fixture',cases:[]}));
`); chmodSync(mock, 0o755);
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env,
    PATH: `${directory}${delimiter}${process.env.PATH}`, INBOX_TRACE: trace, PGHOST: 'production.invalid', PGHOSTADDR: '203.0.113.1', PGDATABASE: 'production' } });
  let captured: { host: string; database: string; hostAddress?: string; args: string[]; input: string } | undefined;
  try { captured = JSON.parse(readFileSync(trace, 'utf8')); } catch {}
  return { result, captured };
}
describe('additive local operator sample command', () => {
  it('rejects unsupported arguments before any database operation', () => {
    const { result, captured } = run(['--reset']);
    expect(result.status).toBe(1); expect(captured).toBeUndefined();
  });
  it('pins the exact loopback database and removes inherited connection routing', () => {
    const { result, captured } = run([]);
    expect(result.status).toBe(0);
    expect(captured).toMatchObject({ host: '127.0.0.1', database: 'ambassadors_demo_20261028' });
    expect(captured?.hostAddress).toBeUndefined();
    expect(captured?.args).toContain('--set=sample_batch=default');
    expect(captured?.input).not.toMatch(/truncate|delete from|drop table/i);
  });
  it('creates a new batch only on the explicit fresh option', () => {
    const { result, captured } = run(['--fresh']);
    expect(result.status).toBe(0);
    expect(captured?.args.some(arg => /^--set=sample_batch=fresh-\d+$/.test(arg))).toBe(true);
  });
});
