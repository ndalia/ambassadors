// Disposable canonical SQL verification. Never installs into the running demo database.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-database']);
const database = `ambassadors_c29_feedback_${process.pid}_${randomBytes(4).toString('hex')}`;
assert.match(database, /^ambassadors_c29_feedback_[0-9]+_[a-f0-9]{8}$/);
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username, PGDATABASE: database, PGCONNECT_TIMEOUT: '3' });
const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
function sql(input, target = database) {
  try { return execFileSync('psql', args, { input: `set statement_timeout='15s';\n${input}`, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 20000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch (error) { throw new Error(error.stderr?.toString().trim() || 'Disposable SQL verification failed.'); }
}
const sessions = [];
function session(isolation = '') {
  const child = spawn('psql', args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const item = { child, output: '', errors: '', exited: false };
  item.done = new Promise(resolve => { child.once('error', () => { item.exited = true; resolve(-1); }); child.once('exit', code => { item.exited = true; resolve(code); }); });
  child.stdout.on('data', chunk => { item.output += chunk; }); child.stderr.on('data', chunk => { item.errors += chunk; }); sessions.push(item);
  child.stdin.write(`begin ${isolation};set local statement_timeout='12s';set local lock_timeout='10s';set local idle_in_transaction_session_timeout='15s';select 'PID:'||pg_backend_pid();\n`);
  return item;
}
async function until(test, message) { const end = Date.now() + 7000; while (!test()) { if (Date.now() > end) throw new Error(message); await new Promise(resolve => setTimeout(resolve, 15)); } }
const pid = item => Number(item.output.match(/PID:(\d+)/)?.[1]);
async function barrier(item, label) { await until(() => item.output.includes(label) || item.exited, label); assert.ok(item.output.includes(label) && !item.exited, item.errors); }
async function blocked(waiter, holder) {
  await until(() => Number.isInteger(pid(waiter)) || waiter.exited, 'Waiter did not start');
  await until(() => { assert.ok(!waiter.exited, waiter.errors); return sql(`select coalesce((select wait_event_type='Lock' and ${pid(holder)}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${pid(waiter)}),false);`) === 't'; }, 'Expected canonical customer-lock serialization');
}
const response = { proposals: [{ productId: 'tee-black-01', priceCents: 3200, rationale: 'Fits the requested style and budget.' }], requiresCustomerApproval: true, simulated: true };
const j = value => `${quote(JSON.stringify(value))}::jsonb`;
let sequence = 0;
function vote(value, customer = 'maya') { return `select public.ambassadors_local_recommendation_feedback_set('northline',${quote(customer)},'tee-black-01',${quote(value)},coalesce((select revision from ambassadors_local_feedback.revisions where customer_id=${quote(customer)}),0),${quote('c29-vote-' + ++sequence)});`; }
function claim() { return JSON.parse(sql(`select c29_test.claim(${quote('c29-task-' + ++sequence)});`)); }
function finish(claimed, wanted = response) { return `public.ambassadors_a2a_checkpoint_advance('northline','maya','personal_agent_demo',${quote(claimed.messageIdHash)},${quote(claimed.task.id)},${claimed.version},${quote(claimed.leaseToken)},${claimed.leaseFence},'proposals_ready',${j(wanted)})`; }
function expectRejected(claimed) { return `do $$ begin begin perform ${finish(claimed)};raise exception 'UNEXPECTED_SETTLEMENT';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;end $$;`; }
let owned = false;
try {
  assert.equal(sql("select inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${quote(database)});`, 'postgres'), 'f');
  sql(`create database "${database}";`, 'postgres'); owned = true;
  const migrations = readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort();
  sql(`create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));\n${migrations.map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n')}`);
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  // The exact guarded script is installed only in this newly created owned DB.
  const feedback = readFileSync(`${root}/scripts/local-recommendation-feedback.sql`, 'utf8').replace("current_database()<>'ambassadors_demo_20261028'", `current_database()<>${quote(database)}`);
  sql(readFileSync(`${root}/tests/server/fixtures/local-a2a-feedback.sql`, 'utf8'));
  sql(feedback);
  sql(vote('not_for_me'));
  const rejected = claim();
  sql(expectRejected(rejected));
  assert.equal(sql(`select not exists(select 1 from public.agent_messages where request_redacted->>'taskId'=${quote(rejected.task.id)}) and not exists(select 1 from public.agent_events where event_type='a2a_completed' and redacted_data->>'taskId'=${quote(rejected.task.id)});`), 't');
  console.log('PASS exact negative vote rejects canonical settlement without completion side effects');
  sql(vote('clear'));
  sql(readFileSync(`${root}/tests/server/fixtures/local-a2a-feedback-regression.sql`, 'utf8'));
  console.log('PASS canonical validator invariants, scoped reads, ACLs and replay');
  sql(feedback);
  sql("select c29_test.assert_acl();");
  console.log('PASS idempotent local extension reinstall and ACLs');
  for (const initial of ['clear', 'more_like_this']) {
    sql(vote(initial)); const work = claim();
    const writer = session(); writer.child.stdin.write(vote('not_for_me') + "select 'WRITER_HELD';\n"); await barrier(writer, 'WRITER_HELD');
    const finalizer = session(); finalizer.child.stdin.end(expectRejected(work) + "select 'REJECTED';commit;\n"); await blocked(finalizer, writer);
    writer.child.stdin.end('commit;\n'); assert.equal(await writer.done, 0, writer.errors); assert.equal(await finalizer.done, 0, finalizer.errors); assert.match(finalizer.output, /REJECTED/);
    assert.equal(sql(`select status_state=2 and checkpoint_step='profile_loaded' from public.a2a_task_snapshots where task_id=${quote(work.task.id)};`), 't');
    console.log(`PASS writer-first ${initial} -> not_for_me blocks and rejects canonical settlement`);
  }
  // First-ever vote: no revision/vote row exists before the writer acquires the customer lock.
  sql("delete from ambassadors_local_feedback.commands;delete from ambassadors_local_feedback.votes;delete from ambassadors_local_feedback.revisions;");
  {
    const work = claim(); const writer = session(); writer.child.stdin.write(vote('not_for_me') + "select 'FIRST_VOTE_HELD';\n"); await barrier(writer, 'FIRST_VOTE_HELD');
    const finalizer = session(); finalizer.child.stdin.end(expectRejected(work) + 'commit;\n'); await blocked(finalizer, writer);
    writer.child.stdin.end('commit;\n'); assert.equal(await writer.done, 0, writer.errors); assert.equal(await finalizer.done, 0, finalizer.errors);
    console.log('PASS writer-first first-ever vote rejects canonical settlement');
  }
  sql(vote('clear'));
  {
    const work = claim(); const finalizer = session(); finalizer.child.stdin.write(`select ${finish(work)};select 'FINALIZER_HELD';\n`); await barrier(finalizer, 'FINALIZER_HELD');
    const writer = session(); writer.child.stdin.end(vote('not_for_me') + 'commit;\n'); await blocked(writer, finalizer);
    finalizer.child.stdin.end('commit;\n'); assert.equal(await finalizer.done, 0, finalizer.errors); assert.equal(await writer.done, 0, writer.errors);
    assert.equal(sql(`select status_state=3 from public.a2a_task_snapshots where task_id=${quote(work.task.id)};`), 't');
    console.log('PASS finalizer-first commits before the later vote; writer waits');
  }
  const validator = feedback.slice(feedback.indexOf('create or replace function public.ambassadors_a2a_proposals_valid('), feedback.indexOf('revoke all on function public.ambassadors_local_a2a_feedback_get('));
  for (const guarded of [false, true]) {
    // Counterexample exists only in the disposable DB, then the exact guarded owner is restored.
    sql(guarded ? validator : validator.replace("  if current_setting('transaction_isolation') <> 'read committed' then return false; end if;\n", ''));
    sql(vote('clear'));
    const work = claim(); const old = session('isolation level repeatable read'); old.child.stdin.write("select count(*) from ambassadors_local_feedback.votes;select 'OLD_SNAPSHOT';\n"); await barrier(old, 'OLD_SNAPSHOT');
    sql(vote('not_for_me'));
    old.child.stdin.end(`do $$ begin if exists(select 1 from ambassadors_local_feedback.votes where customer_id='maya' and value='not_for_me') then raise exception 'SNAPSHOT_NOT_OLD';end if;${guarded ? `begin perform ${finish(work)};raise exception 'UNEXPECTED_SETTLEMENT';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;` : `perform ${finish(work)};`}end $$;commit;\n`);
    assert.equal(await old.done, 0, old.errors);
    assert.equal(sql(`select status_state=${guarded ? 2 : 3} from public.a2a_task_snapshots where task_id=${quote(work.task.id)};`), 't');
    console.log(guarded ? 'PASS old repeatable-read snapshot misses committed vote but guarded canonical settlement fails closed' : 'PASS counterexample: removing isolation guard lets old repeatable-read canonical settlement commit the disliked product');
  }
  assert.equal(sql('select count(*) from public.orders;'), '0');
  console.log(JSON.stringify({ verified: true, disposableDatabase: database, canonicalTwoConnectionRaces: 6, providerCalls: 0, primaryDatabaseTouched: false }));
} finally {
  for (const item of sessions) if (!item.exited) { item.child.kill('SIGKILL'); await item.done; }
  if (owned) { sql(`drop database "${database}";`, 'postgres'); console.log('Dropped owned disposable database.'); }
}
