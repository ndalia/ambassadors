import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const resetScript = fileURLToPath(new URL('../../scripts/reset-demo.mjs', import.meta.url));
const canonicalRelations = [
  'action_receipts',
  'a2a_task_messages',
  'a2a_task_snapshots',
  'agent_events',
  'agent_delegations',
  'auth_bindings',
  'agent_memories',
  'agent_memory_consents',
  'customer_agent_receipts',
  'agent_messages',
  'agent_runs',
  'agent_tasks',
  'campaigns',
  'customers',
  'customer_agents',
  'demo_consents',
  'human_cases',
  'human_interventions',
  'inventory',
  'mutation_receipts',
  'organizations',
  'orders',
  'playbooks',
  'playbook_evaluations',
  'playbook_rollout_audit',
  'playbook_rollouts',
  'products',
  'recommendation_sets',
];
const fixtures: string[] = [];

function mockPsql(snapshot: object) {
  const directory = mkdtempSync(join(tmpdir(), 'ambassadors-reset-'));
  fixtures.push(directory);
  const binDirectory = join(directory, 'bin');
  mkdirSync(binDirectory);
  const tracePath = join(directory, 'psql-trace.jsonl');
  const seedPath = join(directory, 'seed-input.sql');
  const executable = join(binDirectory, 'psql');
  const source = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const input = readFileSync(0, 'utf8');
appendFileSync(process.env.PSQL_TRACE_PATH, JSON.stringify({
  args: process.argv.slice(2),
  host: process.env.PGHOST,
  port: process.env.PGPORT,
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
  sslmode: process.env.PGSSLMODE,
  demoUrl: process.env.AMBASSADORS_DEMO_DATABASE_URL,
  input,
}) + '\\n');
if (input.includes("'publicRelations'")) {
  process.stdout.write(process.env.PSQL_PREFLIGHT_JSON + '\\n');
} else {
  writeFileSync(process.env.PSQL_SEED_CAPTURE, input);
}
`;
  writeFileSync(executable, source);
  chmodSync(executable, 0o755);
  return { directory, binDirectory, tracePath, seedPath, preflightJson: JSON.stringify(snapshot) };
}

function targetSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    databaseName: 'postgres',
    organizationRows: [{ id: 'northline', name: 'Northline Apparel (Demo)' }],
    organizationComment: null,
    publicRelations: canonicalRelations,
    ...overrides,
  };
}

function runReset(fixture: ReturnType<typeof mockPsql>, args: string[], demoUrl?: string) {
  const env = { ...process.env };
  delete env.AMBASSADORS_DEMO_DATABASE_URL;
  env.PATH = [fixture.binDirectory, process.env.PATH || ''].filter(Boolean).join(delimiter);
  env.PSQL_TRACE_PATH = fixture.tracePath;
  env.PSQL_SEED_CAPTURE = fixture.seedPath;
  env.PSQL_PREFLIGHT_JSON = fixture.preflightJson;
  if (demoUrl) env.AMBASSADORS_DEMO_DATABASE_URL = demoUrl;
  return spawnSync(process.execPath, [resetScript, ...args], { env, encoding: 'utf8' });
}

function readTrace(path: string) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

afterEach(() => {
  while (fixtures.length) rmSync(fixtures.pop()!, { recursive: true, force: true });
});

describe('reset-demo safety', () => {
  it('requires the explicit confirmation flag before opening a connection', () => {
    const fixture = mockPsql(targetSnapshot());
    const result = runReset(fixture, [], 'postgresql://demo:secret@127.0.0.1:5432/demo');

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('--confirm-demo-reset');
    expect(readTrace(fixture.tracePath)).toHaveLength(0);
  });

  it('requires the server-only database URL before opening a connection', () => {
    const fixture = mockPsql(targetSnapshot());
    const result = runReset(fixture, ['--confirm-demo-reset']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('AMBASSADORS_DEMO_DATABASE_URL');
    expect(readTrace(fixture.tracePath)).toHaveLength(0);
  });

  it('refuses a different tenant before applying the seed', () => {
    const fixture = mockPsql(targetSnapshot({
      organizationRows: [{ id: 'other', name: 'Unrelated Tenant' }],
    }));
    const result = runReset(fixture, ['--confirm-demo-reset'], 'postgresql://demo:secret@127.0.0.1:5432/demo');

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Northline Apparel (Demo)');
    expect(readTrace(fixture.tracePath)).toHaveLength(1);
    expect(existsSync(fixture.seedPath)).toBe(false);
  });

  it('refuses a database with more than one organization', () => {
    const fixture = mockPsql(targetSnapshot({
      organizationRows: [
        { id: 'northline', name: 'Northline Apparel (Demo)' },
        { id: 'other', name: 'Unrelated Tenant' },
      ],
    }));
    const result = runReset(fixture, ['--confirm-demo-reset'], 'postgresql://demo:secret@127.0.0.1:5432/demo');

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('exact Ambassadors demo schema');
    expect(readTrace(fixture.tracePath)).toHaveLength(1);
    expect(existsSync(fixture.seedPath)).toBe(false);
  });

  it('refuses any public relation outside the canonical schema before applying the seed', () => {
    const fixture = mockPsql(targetSnapshot({ publicRelations: [...canonicalRelations, 'unrelated_data'] }));
    const result = runReset(fixture, ['--confirm-demo-reset'], 'postgresql://demo:secret@127.0.0.1:5432/demo');

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('exact Ambassadors demo schema');
    expect(readTrace(fixture.tracePath)).toHaveLength(1);
    expect(existsSync(fixture.seedPath)).toBe(false);
  });

  it('uses parsed libpq parameters without a shell or logging the URL, then applies seed.sql', () => {
    const fixture = mockPsql(targetSnapshot({ organizationRows: [] }));
    const url = 'postgresql://demo_user:private%24password@db.example.invalid:6543/demo_db?sslmode=require';
    const result = runReset(fixture, ['--confirm-demo-reset'], url);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Northline Apparel demo data was reset successfully.');
    expect(`${result.stdout}${result.stderr}`).not.toContain(url);
    expect(`${result.stdout}${result.stderr}`).not.toContain('private$password');
    const calls = readTrace(fixture.tracePath);
    expect(calls).toHaveLength(2);
    expect(calls.every(call => call.args.join(' ').includes(url))).toBe(false);
    expect(calls[0].host === 'db.example.invalid').toBe(true);
    expect(calls[0].port === '6543').toBe(true);
    expect(calls[0].database === 'demo_db').toBe(true);
    expect(calls[0].user === 'demo_user').toBe(true);
    expect(calls[0].password === 'private$password').toBe(true);
    expect(calls[0].sslmode === 'require').toBe(true);
    expect(calls[0].demoUrl === undefined).toBe(true);
    expect(readFileSync(fixture.seedPath, 'utf8')).toBe(readFileSync(new URL('../../scripts/seed.sql', import.meta.url), 'utf8'));
  });
});
