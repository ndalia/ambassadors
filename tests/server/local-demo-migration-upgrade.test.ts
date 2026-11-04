import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

type FixtureState = { applied: string[]; scenario?: string };
type TraceEntry = { database: string; sql: string };
type Fixture = { root: string; state: string; trace: string; bin: string; postgrest: string };

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function executable(path: string, source: string): void {
  writeFileSync(path, source, { mode: 0o700 });
  chmodSync(path, 0o700);
}

function createFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'ambassadors-migration-upgrade-'));
  temporaryRoots.push(root);
  const scripts = join(root, 'scripts');
  const migrations = join(root, 'supabase', 'migrations');
  const bin = join(root, 'bin');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(migrations, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(root, '.env.local'), '', { mode: 0o600 });

  cpSync(join(repositoryRoot, 'scripts', 'start-local-demo.mjs'), join(scripts, 'start-local-demo.mjs'));
  cpSync(join(repositoryRoot, 'scripts', 'local-checkout-install.mjs'), join(scripts, 'local-checkout-install.mjs'));
  for (const name of readdirSync(join(repositoryRoot, 'scripts')).filter(name => name.endsWith('.sql'))) {
    cpSync(join(repositoryRoot, 'scripts', name), join(scripts, name));
  }
  writeFileSync(join(migrations, '0001_initial.sql'), 'select 1;\n', { mode: 0o600 });
  writeFileSync(join(migrations, '0002_pending.sql'), 'select \'pending_migration_marker_20261104\';\n', { mode: 0o600 });

  const state = join(root, 'psql-state.json');
  const trace = join(root, 'psql-trace.jsonl');
  writeFileSync(state, JSON.stringify({ applied: ['0001_initial.sql'] }), { mode: 0o600 });
  writeFileSync(trace, '', { mode: 0o600 });

  executable(join(bin, 'psql'), String.raw`#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const statePath = process.env.FAKE_PSQL_STATE;
const tracePath = process.env.FAKE_PSQL_TRACE;
const input = readFileSync(0, 'utf8');
const state = JSON.parse(readFileSync(statePath, 'utf8'));
appendFileSync(tracePath, JSON.stringify({ database: process.env.PGDATABASE, sql: input }) + '\n');

for (const match of input.matchAll(/insert into ambassadors_local_boot\.migrations\(name\) values\('([^']+)'\)/g)) {
  if (!state.applied.includes(match[1])) state.applied.push(match[1]);
}
if (input.includes("insert into ambassadors_local_boot.scenario(id,name) values(true,'skincare')")) state.scenario = 'skincare';
writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 });

let output = '';
if (input.includes('from pg_database')) output = 't\n';
else if (input.includes("to_regclass('ambassadors_local_boot.migrations')")) output = 't\n';
else if (input.includes('coalesce(jsonb_agg(name)')) output = JSON.stringify(state.applied) + '\n';
else if (input.includes('select name from ambassadors_local_boot.scenario')) output = (state.scenario ?? '') + '\n';
else if (input.includes('select count(*) from public.organizations')) output = '0\n';
process.stdout.write(output);
`);
  const postgrest = join(bin, 'postgrest');
  executable(postgrest, '#!/usr/bin/env node\nprocess.exit(0);\n');
  return { root, state, trace, bin, postgrest };
}

function run(fixture: Fixture) {
  const nodeBin = dirname(process.execPath);
  const env: NodeJS.ProcessEnv = {
    PATH: `${fixture.bin}:${nodeBin}`,
    NODE_ENV: 'test',
    HOME: fixture.root,
    TMPDIR: fixture.root,
    USER: 'migration-fixture',
    AMBASSADORS_LOCAL_PGPORT: '54329',
    AMBASSADORS_POSTGREST_BIN: fixture.postgrest,
    FAKE_PSQL_STATE: fixture.state,
    FAKE_PSQL_TRACE: fixture.trace,
  };
  return spawnSync(process.execPath, ['scripts/start-local-demo.mjs', '--scenario=skincare', '--reset-only'], {
    cwd: fixture.root,
    env,
    encoding: 'utf8',
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
}

function trace(fixture: Fixture): TraceEntry[] {
  return readFileSync(fixture.trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as TraceEntry);
}

function state(fixture: Fixture): FixtureState {
  return JSON.parse(readFileSync(fixture.state, 'utf8')) as FixtureState;
}

describe('local demo managed migration upgrades', () => {
  it('applies only pending migrations before the final local override, is idempotent, and fails closed on unknown records', () => {
    const fixture = createFixture();
    const first = run(fixture);
    expect(first.error?.message).toBeUndefined();
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain('Applied pending isolated local migration: 0002_pending.sql');

    const firstTrace = trace(fixture);
    const pendingIndex = firstTrace.findIndex(entry => entry.sql.includes('pending_migration_marker_20261104'));
    const markerIndex = firstTrace.findIndex(entry => entry.sql.includes('Playbook rollout override requires the isolated loopback demo database'));
    expect(pendingIndex).toBeGreaterThanOrEqual(0);
    expect(firstTrace[pendingIndex]!.sql).toMatch(/^begin;/);
    expect(firstTrace[pendingIndex]!.sql).toContain("insert into ambassadors_local_boot.migrations(name) values('0002_pending.sql')");
    expect(firstTrace[pendingIndex]!.sql).toContain('commit;');
    expect(markerIndex).toBeGreaterThan(pendingIndex);
    expect(firstTrace.some(entry => entry.sql.includes("insert into ambassadors_local_boot.migrations(name) values('0001_initial.sql')"))).toBe(false);
    expect(firstTrace.every(entry => entry.database === 'postgres' || entry.database === 'ambassadors_skincare_demo')).toBe(true);
    expect(state(fixture).applied).toEqual(['0001_initial.sql', '0002_pending.sql']);

    const beforeSecondRun = firstTrace.length;
    const second = run(fixture);
    expect(second.error?.message).toBeUndefined();
    expect(second.status, second.stderr).toBe(0);
    const secondTrace = trace(fixture).slice(beforeSecondRun);
    expect(secondTrace.some(entry => entry.sql.includes('pending_migration_marker_20261104'))).toBe(false);
    expect(secondTrace.some(entry => entry.sql.includes('Playbook rollout override requires the isolated loopback demo database'))).toBe(true);
    expect(state(fixture).applied).toEqual(['0001_initial.sql', '0002_pending.sql']);

    writeFileSync(fixture.state, JSON.stringify({ applied: [...state(fixture).applied, '9999_unknown.sql'], scenario: 'skincare' }), { mode: 0o600 });
    const beforeUnknownRun = trace(fixture).length;
    const unknown = run(fixture);
    expect(unknown.error?.message).toBeUndefined();
    expect(unknown.status).toBe(1);
    expect(`${unknown.stdout}\n${unknown.stderr}`).toContain('missing from this checkout');
    const unknownTrace = trace(fixture).slice(beforeUnknownRun);
    expect(unknownTrace.some(entry => entry.sql.includes('pending_migration_marker_20261104'))).toBe(false);
    expect(unknownTrace.some(entry => entry.sql.includes('Playbook rollout override requires the isolated loopback demo database'))).toBe(false);
  }, 90_000);
});
