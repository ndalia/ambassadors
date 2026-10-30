// Canonical SQL in one explicitly disposable database; no server or providers.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { userInfo, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_telegram_pause_test';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const privateDir = mkdtempSync(`${tmpdir()}/ambassadors-pause-verifier-`);
const emptyConfig = `${privateDir}/empty`;
writeFileSync(emptyConfig, '', { mode: 0o600 });
// Do not inherit connection credentials, service definitions or a password file.
const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329',
  PGUSER: userInfo().username, PGDATABASE: database, PGCONNECT_TIMEOUT: '3',
  PGGSSENCMODE: 'disable', PGPASSFILE: emptyConfig, PGSERVICEFILE: emptyConfig };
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

async function concurrent(first, second, expectedError) {
  const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = ''; let errors = '';
  const locked = new Promise((resolve, reject) => {
    child.stdout.on('data', data => { output += data; if (output.includes('LOCKED')) resolve(); });
    child.stderr.on('data', data => { errors += data; });
    child.on('error', reject);
    child.on('exit', code => { if (!output.includes('LOCKED')) reject(new Error(`No barrier: ${code} ${errors}`)); });
  });
  const done = new Promise((resolve, reject) => child.on('exit', code => code === 0 ? resolve() : reject(new Error(errors))));
  child.stdin.end(first);
  await locked;
  const started = Date.now();
  let failure;
  try { sql(second); } catch (error) { failure = error; }
  if (expectedError) assert.ok(failure?.message.includes(expectedError), `Expected ${expectedError}; got ${failure?.message || 'success'}`);
  else if (failure) throw failure;
  assert.ok(Date.now() - started >= 150, 'Second connection must wait for the held transaction.');
  await done;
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
  assert.equal(installers.filter(name => name === 'local-telegram-preferences.sql').length, 1);
  assert.ok(installers.indexOf('local-recommendation-preview.sql') > installers.indexOf('local-customer-context.sql'));
  assert.ok(installers.indexOf('local-recommendation-preview.sql') > installers.indexOf('checkout-bundle'));
  const install = name => {
    const body = name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : readFileSync(`${root}/scripts/${name}`, 'utf8');
    try { sql(body.replaceAll("'ambassadors_demo_20261028'", q(database))); }
    catch (error) { throw new Error(`${name}: ${error.message}`); }
  };
  for (const name of installers) install(name);
  let socketGuard = false;
  try {
    execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
      input: readFileSync(`${root}/scripts/local-telegram-preferences.sql`, 'utf8').replaceAll("'ambassadors_demo_20261028'", q(database)),
      env: { ...env, PGHOST: '/tmp' }, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    const detail = error.stderr?.toString() || '';
    if (detail.includes('Telegram preferences require the isolated loopback database')) socketGuard = true;
    else if (!detail.includes('No such file or directory')) throw error;
  }
  assert.ok(socketGuard, 'Local Unix-socket installation must be rejected.');
  const fixture = readFileSync(`${root}/tests/server/fixtures/telegram-pause-regression.sql`, 'utf8');
  sql(fixture);
  install('local-telegram-preferences.sql');
  sql(fixture);
  for (const label of ['race', 'storefront-first', 'pause-first', 'contact-race', 'old-snapshot', 'read-only', 'service-apply']) sql(`select public.pause_test_seed(${q(label)});`);
  const apply = label => `select public.pause_test_apply(${q(label)});`;
  await concurrent(`begin;${apply('race')}select 'LOCKED';select pg_sleep(0.3);commit;`, apply('race'));
  assert.equal(sql("select count(*) from ambassadors_local_telegram_preferences.pauses where customer_id='tp-race';"), '1');
  assert.equal(sql("select revision from ambassadors_local_context.profiles where customer_id='tp-race';"), '8');
  assert.equal(sql("select count(*) from public.agent_events where event_type='messaging_preference_changed' and redacted_data->>'customerId'='tp-race';"), '1');
  await concurrent("begin;select public.ambassadors_local_context_preference('northline','tp-storefront-first','none','storefront-first-key');select 'LOCKED';select pg_sleep(0.3);commit;", apply('storefront-first'));
  assert.equal(sql("select preference||':'||changed from ambassadors_local_telegram_preferences.pauses where customer_id='tp-storefront-first';"), 'none:false');
  await concurrent(`begin;${apply('pause-first')}select 'LOCKED';select pg_sleep(0.3);commit;`, "select public.ambassadors_local_context_preference('northline','tp-pause-first','proactive','storefront-later-key');");
  assert.equal(sql("select message_preference from ambassadors_local_context.profiles where customer_id='tp-pause-first';"), 'proactive');
  await concurrent("begin;update ambassadors_local_contacts.contacts set revision=2 where customer_id='tp-contact-race';select 'LOCKED';select pg_sleep(0.3);commit;", apply('contact-race'), 'NOT_FOUND');
  assert.equal(sql("select count(*) from ambassadors_local_telegram_preferences.pauses where customer_id='tp-contact-race';"), '0');
  assert.match(sql("begin isolation level repeatable read;select public.pause_test_denied('select public.pause_test_apply(''old-snapshot'')','CONFLICT');rollback;"), /^$/);
  sql("set role service_role;select public.pause_test_apply('service-apply');");
  assert.equal(sql("select preference from ambassadors_local_telegram_preferences.pauses where customer_id='tp-service-apply';"), 'transactional');
  const before = sql("select md5(coalesce(jsonb_agg(to_jsonb(p) order by id)::text,'')) from ambassadors_local_telegram_preferences.pauses p;");
  sql("begin read only;set local role service_role;select public.ambassadors_local_telegram_pause_resolve('northline',repeat('b',64),c.chat_hash,cb.handle_hash) from ambassadors_local_telegram.product_callbacks cb join ambassadors_local_telegram.children c on c.id=cb.child_id where c.customer_id='tp-read-only';commit;");
  assert.equal(sql("select md5(coalesce(jsonb_agg(to_jsonb(p) order by id)::text,'')) from ambassadors_local_telegram_preferences.pauses p;"), before);
  sql('begin;' + readFileSync(`${root}/scripts/seed.sql`, 'utf8').replace(/^begin;$/m, '').replace(/^commit;$/m, '') + "select public.pause_test_assert(not exists(select 1 from ambassadors_local_telegram_preferences.pauses),'canonical reset clears private receipts');rollback;");
  assert.equal(sql("select count(*) from ambassadors_local_telegram_preferences.pauses where customer_id='tp-service-apply';"), '1', 'Reset proof rolls back.');
  console.log(JSON.stringify({ verified: true, disposableDatabase: database, canonicalMigrations: true,
    canonicalLauncherOrder: true, rollbackRegression: true, serviceOnly: true, readOnlyResolver: true,
    twoConnectionRaces: 4, oldSnapshotRejected: true, unixSocketInstallerRejected: true, canonicalResetClearsPrivateReceipts: true, reinstall: true, providers: 0 }));
} finally {
  if (created) sql(`drop database ${database} with(force);`, 'postgres');
  rmSync(privateDir, { recursive: true, force: true });
}
