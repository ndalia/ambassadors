import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { composeLocalCheckoutInstall } from '../../scripts/local-checkout-install.mjs';

const script = fileURLToPath(new URL('../../scripts/start-local-demo.mjs', import.meta.url));
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function run(args: string[], snapshot: { exists: boolean; initialized: boolean; tables: number; scenario?: string } = { exists: true, initialized: false, tables: 1 }) {
  const directory = mkdtempSync(join(tmpdir(), 'ambassadors-boot-test-'));
  directories.push(directory);
  const trace = join(directory, 'trace.jsonl');
  const mock = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
if (process.argv.includes('--version')) process.exit(0);
const input=readFileSync(0,'utf8');
appendFileSync(process.env.BOOT_TRACE,JSON.stringify({input,host:process.env.PGHOST,database:process.env.PGDATABASE,hostAddress:process.env.PGHOSTADDR})+'\\n');
const state=JSON.parse(process.env.BOOT_SNAPSHOT);
if(input.includes('from pg_database')) console.log(state.exists?'t':'f');
else if(input.includes('to_regclass')) console.log(state.initialized?'t':'f');
else if(input.includes('from pg_tables')) console.log(state.tables);
else if(input.includes('select name from ambassadors_local_boot.scenario')) console.log(state.scenario || '');
else if(input.includes('select count(*) from public.organizations')) console.log('0');
`;
  for (const command of ['psql', 'postgrest']) { writeFileSync(join(directory, command), mock); chmodSync(join(directory, command), 0o755); }
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', env: { ...process.env, PATH: `${directory}${delimiter}${process.env.PATH}`, AMBASSADORS_POSTGREST_BIN: join(directory, 'postgrest'), BOOT_TRACE: trace, BOOT_SNAPSHOT: JSON.stringify(snapshot), PGHOST: 'production.invalid', PGHOSTADDR: '203.0.113.1', PGDATABASE: 'production' } });
  let calls: Array<{ input: string; host: string; database: string; hostAddress?: string }> = [];
  try { calls = readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch {}
  const diagnostics = JSON.stringify({ args, error: result.error?.message ?? null, status: result.status, signal: result.signal, mockCalls: calls.length });
  expect(result.error, diagnostics).toBeUndefined();
  expect(result.signal, diagnostics).toBeNull();
  expect(result.status, diagnostics).toBeTypeOf('number');
  return { result, calls };
}

describe('local demo boot safety', () => {
  it('rejects unknown options before connecting', () => {
    const { result, calls } = run(['--unsafe-reset']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage:');
    expect(calls).toHaveLength(0);
  });

  it('pins a loopback isolated target and refuses an unrelated existing schema', () => {
    const { result, calls } = run(['--reset-only']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Refusing to initialize an existing database');
    expect(calls.every(call => call.host === '127.0.0.1')).toBe(true);
    expect(calls.every(call => call.hostAddress === undefined)).toBe(true);
    expect(calls.every(call => ['postgres', 'ambassadors_demo_20261028'].includes(call.database))).toBe(true);
    expect(calls.some(call => /truncate|drop |create database/i.test(call.input))).toBe(false);
  });

  it('pins the skincare scenario to its separate database without touching the apparel target', () => {
    const { result, calls } = run(['--scenario=skincare', '--reset-only']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Refusing to initialize an existing database');
    expect(calls.every(call => call.host === '127.0.0.1')).toBe(true);
    expect(calls.every(call => ['postgres', 'ambassadors_skincare_demo'].includes(call.database))).toBe(true);
    expect(calls.some(call => /truncate|drop |create database/i.test(call.input))).toBe(false);
  });

  it('rejects ambiguous or unsupported scenarios before connecting', () => {
    for (const args of [['--scenario=other'], ['--scenario=skincare', '--scenario=apparel']]) {
      const { result, calls } = run(args);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Usage:');
      expect(calls).toHaveLength(0);
    }
  });

  it('resets only the selected skincare scenario and installs its guard last', () => {
    const { result, calls } = run(['--scenario=skincare', '--reset-only'], { exists: true, initialized: true, tables: 1, scenario: 'skincare' });
    expect(result.status).toBe(0);
    expect(calls.every(call => ['postgres', 'ambassadors_skincare_demo'].includes(call.database))).toBe(true);
    const healthIndex = calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_worker_health'));
    const skincareIndex = calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_skincare'));
    expect(skincareIndex).toBeGreaterThan(healthIndex);
    expect(calls[skincareIndex]!.input).toContain("'ambassadors_skincare_demo'");
    expect(calls.filter(call => call.input.includes('truncate table agent_tasks'))).toHaveLength(1);
    expect(calls.some(call => call.input.includes("current_database()<>'ambassadors_demo_20261028'"))).toBe(false);
  });

  it('installs merchant storage after reply storage and forwards the separately gated flag', () => {
    const { calls } = run(['--reset-only'], { exists: true, initialized: true, tables: 1 });
    const replyIndex = calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_replies'));
    const merchantIndex = calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_merchant'));
    const reviewIndex = calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_automation_reviews'));
    expect(replyIndex).toBeGreaterThanOrEqual(0); expect(merchantIndex).toBeGreaterThan(replyIndex);
    expect(reviewIndex).toBeGreaterThan(merchantIndex);
    const source = readFileSync(script, 'utf8');
    const expression = source.match(/const zapierOrderEventsEnabled = ([\s\S]*?);/)?.[1];
    expect(expression).toBeTruthy();
    const enabled = new Function('localEnv', `return (${expression});`) as (env: Record<string, string>) => boolean;
    expect(enabled({ AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED:'true', AMBASSADORS_ZAPIER_TOKEN:'x'.repeat(32) })).toBe(true);
    expect(enabled({ AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED:'true', AMBASSADORS_ZAPIER_TOKEN:'short' })).toBe(false);
    expect(enabled({ AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED:'false', AMBASSADORS_ZAPIER_TOKEN:'x'.repeat(32) })).toBe(false);
    expect(source).toContain('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED: String(zapierOrderEventsEnabled)');
  });

  it('installs catalog storage after context and keeps its enablement independent', () => {
    const { calls } = run(['--reset-only'], { exists: true, initialized: true, tables: 1 });
    const contextIndex = calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_context'));
    const catalogIndex = calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_catalog'));
    expect(contextIndex).toBeGreaterThanOrEqual(0);
    expect(catalogIndex).toBeGreaterThan(contextIndex);
    const source = readFileSync(script, 'utf8');
    const expression = source.match(/const zapierCatalogUpdatesEnabled = ([\s\S]*?);/)?.[1];
    expect(expression).toBeTruthy();
    const enabled = new Function('localEnv', `return (${expression});`) as (env: Record<string, string>) => boolean;
    const credential = { AMBASSADORS_ZAPIER_TOKEN: 'x'.repeat(32) };
    expect(enabled({ ...credential, AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED: 'true', AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED: 'false', AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED: 'false' })).toBe(true);
    expect(enabled({ ...credential, AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED: 'true', AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED: 'true' })).toBe(false);
    expect(enabled({ ...credential, AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED: 'false' })).toBe(false);
    expect(enabled({ AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED: 'true', AMBASSADORS_ZAPIER_TOKEN: 'short' })).toBe(false);
    expect(enabled({ AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED: 'true', AMBASSADORS_ZAPIER_TOKEN: ' ' + 'x'.repeat(32) })).toBe(false);
    expect(source).toContain('AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED: String(zapierCatalogUpdatesEnabled)');
  });

  it('installs reply context only after its canonical context and incoming reply dependencies', () => {
    const { calls } = run(['--reset-only'], { exists: true, initialized: true, tables: 1 });
    const contextIndex = calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_context'));
    const repliesIndex = calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_replies'));
    const applyIndex = calls.findIndex(call => call.input.includes('function public.ambassadors_local_reply_context_apply('));
    expect(contextIndex).toBeGreaterThanOrEqual(0);
    expect(repliesIndex).toBeGreaterThan(contextIndex);
    expect(applyIndex).toBeGreaterThan(repliesIndex);
  });

  it('installs saved checkout closure storage and its canonical fence in one transaction', () => {
    const { calls } = run(['--reset-only'], { exists: true, initialized: true, tables: 1 });
    const commerceIndex = calls.findIndex(call => call.input.includes('create or replace function public.ambassadors_order('));
    const outcomeIndex = calls.findIndex(call => call.input.includes('function public.ambassadors_local_portal_order_outcome('));
    expect(commerceIndex).toBeGreaterThanOrEqual(0);
    expect(outcomeIndex).toBeGreaterThanOrEqual(0);
    expect(commerceIndex).toBe(outcomeIndex);
    const bundle = calls[outcomeIndex]!.input;
    expect(bundle.indexOf('ambassadors_local_portal_orders.closures')).toBeLessThan(bundle.indexOf('create or replace function public.ambassadors_order('));
    expect(bundle.match(/^begin;$/gm)).toHaveLength(1);
    expect(bundle.match(/^commit;$/gm)).toHaveLength(1);
  });
});


const checkoutOwners = ['local-portal-order-outcomes.sql', 'local-shipment-recovery.sql'];
const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
describe('atomic local checkout installer composition', () => {
  it('preserves both complete owner bodies and local guards in dependency order', () => {
    const bodies = checkoutOwners.map(name => readFileSync(join(repositoryRoot, 'scripts', name), 'utf8')
      .split('\n').filter(line => line !== 'begin;' && line !== 'commit;').join('\n'));
    const bundle = composeLocalCheckoutInstall(repositoryRoot);
    expect(bundle.match(/^begin;$/gm)).toHaveLength(1);
    expect(bundle.match(/^commit;$/gm)).toHaveLength(1);
    expect(bundle.trimStart().startsWith('begin;')).toBe(true);
    expect(bundle.trimEnd().endsWith('commit;')).toBe(true);
    for (const body of bodies) expect(bundle).toContain(body);
    expect(bundle.indexOf(bodies[0]!)).toBeLessThan(bundle.indexOf(bodies[1]!));
    expect(bundle).toContain('Order outcomes require the isolated loopback database on port 54329');
    expect(bundle).toContain('Recovery storage requires the isolated loopback database');
    expect(bundle).toContain("detail='REQUEST_ABANDONED'");
  });

  it('rejects missing, duplicate or reversed wrapper lines in either owner without execution', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ambassadors-checkout-compose-'));
    directories.push(directory); mkdirSync(join(directory, 'scripts'));
    const originals = checkoutOwners.map(name => readFileSync(join(repositoryRoot, 'scripts', name), 'utf8'));
    for (const ownerIndex of [0, 1]) {
      for (const mutation of [(source: string) => source.replace('\nbegin;\n', '\n'),
        (source: string) => source.replace('\ncommit;\n', '\n'),
        (source: string) => source + '\nbegin;\n', (source: string) => source + '\ncommit;\n',
        (source: string) => source.replace('\nbegin;\n', '\ncommit;\n').replace(/commit;\n$/, 'begin;\n')]) {
        checkoutOwners.forEach((name, index) => writeFileSync(join(directory, 'scripts', name), index === ownerIndex ? mutation(originals[index]!) : originals[index]!));
        expect(() => composeLocalCheckoutInstall(directory)).toThrow(`Expected one outer begin;/commit; pair in ${checkoutOwners[ownerIndex]}.`);
      }
    }
  });
});
