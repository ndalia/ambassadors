import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { composeLocalCheckoutInstall } from '../../scripts/local-checkout-install.mjs';

const script = fileURLToPath(new URL('../../scripts/start-local-demo.mjs', import.meta.url));
const migrationNames = readdirSync(fileURLToPath(new URL('../../supabase/migrations', import.meta.url)))
  .filter(name => name.endsWith('.sql')).sort();
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function run(args: string[], snapshot: { exists: boolean; initialized: boolean; tables: number; scenario?: string; productionBuild?: boolean; captureLaunch?: boolean; relationshipEnabled?: boolean; plannerEnabled?: boolean; plannerConfigured?: boolean; appliedMigrations?: string[] } = { exists: true, initialized: false, tables: 1 }) {
  const directory = mkdtempSync(join(tmpdir(), 'ambassadors-boot-test-'));
  directories.push(directory);
  const trace = join(directory, 'trace.jsonl');
  const launchTrace = join(directory, 'launches.jsonl');
  const preload = join(directory, 'preload.mjs');
  // Keep the real launcher process, but avoid a Node fake-psql child consuming
  // large SQL through a synchronous stdin pipe: that fixture boundary can stall.
  writeFileSync(preload, `
import fs from 'node:fs';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
const state=JSON.parse(process.env.BOOT_SNAPSHOT);
const exists=fs.existsSync;
const originalSpawnSync=childProcess.spawnSync;
fs.existsSync=path=>String(path).endsWith('/BUILD_ID') && state.productionBuild!==undefined ? state.productionBuild : exists(path);
childProcess.spawnSync=(command,args,options={})=>{
 if(command===process.env.AMBASSADORS_POSTGREST_BIN && args.includes('--version')) return {status:0,signal:null,stdout:'fixture-postgrest',stderr:''};
 if(command===process.execPath && args[0]==='scripts/reset-demo.mjs') return originalSpawnSync(command,['--import',import.meta.url,...args],options);
 if(command!=='psql') throw new Error('Unexpected subprocess in boot test: '+command);
 const input=String(options.input??'');const env=options.env??process.env;
 fs.appendFileSync(process.env.BOOT_TRACE,JSON.stringify({input,host:env.PGHOST,database:env.PGDATABASE,hostAddress:env.PGHOSTADDR})+'\\n');
 let stdout='';
 if(input.includes('from pg_database')) stdout=state.exists?'t':'f';
 else if(input.includes('to_regclass')) stdout=state.initialized?'t':'f';
 else if(input.includes('from pg_tables')) stdout=String(state.tables);
 else if(input.includes('from ambassadors_local_boot.migrations')) stdout=JSON.stringify(state.appliedMigrations ?? []);
 else if(input.includes('select name from ambassadors_local_boot.scenario')) stdout=state.scenario||'';
 else if(input.includes('select count(*) from public.organizations')) stdout='0';
 return {status:0,signal:null,stdout,stderr:''};
};
childProcess.spawn=(command,args,options)=>{
 if(!state.captureLaunch) throw new Error('Unexpected service launch in boot test: '+command);
 fs.appendFileSync(process.env.BOOT_LAUNCH_TRACE,JSON.stringify({command,args,distDir:options.env.AMBASSADORS_NEXT_DIST_DIR,scenario:options.env.AMBASSADORS_DEMO_SCENARIO,relationshipEnabled:options.env.AMBASSADORS_RELATIONSHIP_AGENT_ENABLED,plannerEnabled:options.env.AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED,durableEnabled:options.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED,hasRelationshipToken:options.env.AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN?.length>=32})+'\\n');
 const child=new EventEmitter();child.kill=()=>true;return child;
};
syncBuiltinESMExports();
globalThis.fetch=async()=>new Response('{}',{status:200});
`);
  const bootSnapshot = { ...snapshot, appliedMigrations: snapshot.appliedMigrations ?? migrationNames };
  const result = spawnSync(process.execPath, ['--import', preload, script, ...args], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', env: { ...process.env, AMBASSADORS_POSTGREST_BIN: join(directory, 'postgrest'), BOOT_TRACE: trace, BOOT_LAUNCH_TRACE: launchTrace, BOOT_SNAPSHOT: JSON.stringify(bootSnapshot), TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '', OPENAI_API_KEY: snapshot.plannerConfigured ? 'fixture-planner-key-never-sent' : '', AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED: String(snapshot.plannerEnabled ?? false), AMBASSADORS_LOCAL_TELEGRAM_ENABLED: 'false', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED: 'false', AMBASSADORS_RELATIONSHIP_AGENT_ENABLED: String(snapshot.relationshipEnabled ?? false), PGHOST: 'production.invalid', PGHOSTADDR: '203.0.113.1', PGDATABASE: 'production' } });
  let calls: Array<{ input: string; host: string; database: string; hostAddress?: string }> = [];
  try { calls = readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch {}
  const diagnostics = JSON.stringify({ args, error: result.error?.message ?? null, status: result.status, signal: result.signal, mockCalls: calls.length });
  expect(result.error, diagnostics).toBeUndefined();
  expect(result.signal, diagnostics).toBeNull();
  expect(result.status, diagnostics).toBeTypeOf('number');
  let launches: Array<{ command: string; args: string[]; distDir: string; scenario: string; relationshipEnabled: string; plannerEnabled: string; durableEnabled: string; hasRelationshipToken: boolean }> = [];
  try { launches = readFileSync(launchTrace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch {}
  return { result, calls, launches };
}

describe('local demo boot safety', () => {
  it('rejects unknown options before connecting', () => {
    const { result, calls } = run(['--unsafe-reset']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage:');
    expect(calls).toHaveLength(0);
  });

  it.each(['apparel', 'skincare'])('requires the %s production build before any database connection', scenario => {
    const { result, calls, launches } = run(['--production', `--scenario=${scenario}`], { exists: true, initialized: true, tables: 1, scenario, productionBuild: false, captureLaunch: true });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`AMBASSADORS_NEXT_DIST_DIR=${scenario === 'skincare' ? '.next-skincare-build' : '.next'} npm run build`);
    expect(calls).toHaveLength(0); expect(launches).toHaveLength(0);
  });

  it.each(['apparel', 'skincare'])('starts the prebuilt %s application with its matching output directory', scenario => {
    const { result, calls, launches } = run(['--production', `--scenario=${scenario}`], { exists: true, initialized: true, tables: 1, scenario, productionBuild: true, captureLaunch: true });
    expect(result.status).toBe(0);
    const next = launches.find(call => call.args[0] === 'node_modules/next/dist/bin/next');
    expect(next?.args).toEqual(['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', scenario === 'skincare' ? '3016' : '3000']);
    expect(next?.distDir).toBe(scenario === 'skincare' ? '.next-skincare-build' : '.next');
    expect(next?.scenario).toBe(scenario);
    expect(calls.every(call => ['postgres', scenario === 'skincare' ? 'ambassadors_skincare_demo' : 'ambassadors_demo_20261028'].includes(call.database))).toBe(true);
  });

  it('starts only the separately enabled relationship worker with provider workflows off', () => {
    const snapshot = { exists: true, initialized: true, tables: 1, scenario: 'skincare', productionBuild: true, captureLaunch: true };
    const disabled = run(['--production', '--scenario=skincare'], snapshot);
    expect(disabled.launches.some(call => call.args[0] === 'scripts/relationship-agent-worker.mjs')).toBe(false);
    const enabled = run(['--production', '--scenario=skincare'], { ...snapshot, relationshipEnabled: true });
    expect(enabled.result.status).toBe(0);
    const workers = enabled.launches.filter(call => call.args[0]?.endsWith('worker.mjs'));
    expect(workers.map(call => call.args[0])).toEqual(['scripts/relationship-agent-worker.mjs']);
    expect(workers[0]).toMatchObject({ relationshipEnabled: 'true', durableEnabled: 'false', hasRelationshipToken: true });
    const install = enabled.calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_relationship_objectives'));
    const merchant = enabled.calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_merchant'));
    expect(install).toBeGreaterThan(merchant);
    expect(enabled.calls.some(call => /truncate table|delete from public.orders/i.test(call.input))).toBe(false);
  });

  it('keeps model planning disabled unless its separate flag and configured key are both present', () => {
    const snapshot = { exists: true, initialized: true, tables: 1, scenario: 'skincare', productionBuild: true, captureLaunch: true, relationshipEnabled: true };
    for (const settings of [{}, { plannerEnabled: true }, { plannerConfigured: true }, { plannerEnabled: true, plannerConfigured: true }]) {
      const result = run(['--production', '--scenario=skincare'], { ...snapshot, ...settings });
      expect(result.result.status).toBe(0);
      const enabled = Boolean(settings.plannerEnabled && settings.plannerConfigured);
      expect(result.calls.find(call => call.input.includes('select public.ambassadors_relationship_planner_configure('))?.input)
        .toContain(`configure(${enabled})`);
      expect(result.launches.find(call => call.args[0] === 'scripts/relationship-agent-worker.mjs')?.plannerEnabled).toBe(String(enabled));
      const observerInstall = result.calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_relationship_objectives'));
      const plannerInstall = result.calls.findIndex(call => call.input.includes('create schema if not exists ambassadors_local_relationship_planning'));
      expect(plannerInstall).toBeGreaterThan(observerInstall);
      expect(result.calls.some(call => /truncate table|delete from public.orders/i.test(call.input))).toBe(false);
    }
  });

  it('preserves the default development command and permits reset-only without a production build', () => {
    const development = run([], { exists: true, initialized: true, tables: 1, productionBuild: false, captureLaunch: true });
    expect(development.result.status).toBe(0);
    expect(development.launches.find(call => call.args[0] === 'node_modules/next/dist/bin/next')?.args).toEqual(['node_modules/next/dist/bin/next', 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', '3000']);
    const reset = run(['--production', '--scenario=skincare', '--reset-only'], { exists: true, initialized: true, tables: 1, scenario: 'skincare', productionBuild: false, captureLaunch: true });
    expect(reset.result.status).toBe(0); expect(reset.launches).toHaveLength(0);
    expect(reset.calls.some(call => call.input.includes('truncate table agent_tasks'))).toBe(true);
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
