// Canonical SQL in one explicitly disposable database; no server or providers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_recommendation_preview_test';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
// Do not inherit connection credentials, service definitions or a password file.
const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329',
  PGUSER: userInfo().username, PGDATABASE: database, PGCONNECT_TIMEOUT: '3',
  PGGSSENCMODE: 'disable', PGPASSFILE: '/dev/null', PGSERVICEFILE: '/dev/null' };
const q = value => `'${String(value).replaceAll("'", "''")}'`;
function sql(input, target = database) {
  try {
    return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
      input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 30000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw new Error(`Disposable SQL failed: ${error.stderr?.toString().slice(-1800) || 'psql unavailable'}`);
  }
}

let created = false;
try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'f', 'Disposable target must not already exist.');
  assert.equal(sql("select count(*)=3 from pg_roles where rolname in('anon','authenticated','service_role');", 'postgres'), 't', 'Requires existing canonical local roles.');
  sql(`create database ${database};`, 'postgres');
  created = true;
  sql('create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));'
    + readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort()
      .map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n'));
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  const boot = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
  const installers = [...boot.matchAll(/sql\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|sql\(composeLocalCheckoutInstall\(root\)\);/g)]
    .map(match => match[1] || 'checkout-bundle');
  assert.equal(installers.filter(name => name === 'checkout-bundle').length, 1);
  assert.equal(installers.filter(name => name === 'local-recommendation-preview.sql').length, 1);
  assert.ok(installers.indexOf('local-recommendation-preview.sql') > installers.indexOf('local-customer-context.sql'));
  assert.ok(installers.indexOf('local-recommendation-preview.sql') > installers.indexOf('checkout-bundle'));
  const install = name => {
    const body = name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : readFileSync(`${root}/scripts/${name}`, 'utf8');
    try { sql(body.replaceAll("'ambassadors_demo_20261028'", q(database))); }
    catch (error) { throw new Error(`${name}: ${error.message}`); }
  };
  for (const name of installers) install(name);
  const fixture = readFileSync(`${root}/tests/server/fixtures/recommendation-preview-regression.sql`, 'utf8');
  sql(fixture);
  install('local-recommendation-preview.sql');
  sql(fixture);
  console.log(JSON.stringify({ verified: true, disposableDatabase: database, canonicalMigrations: true,
    canonicalLauncherOrder: true, rollbackRegression: true, serviceOnly: true, readOnly: true,
    unchangedStateFingerprints: true, reinstall: true, providers: 0 }));
} finally {
  if (created) sql(`drop database ${database} with(force);`, 'postgres');
}
