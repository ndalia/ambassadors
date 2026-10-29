// Real two-session row-lock proof. Both preference transactions roll back.
// Only one nonce customer fixture is committed, then removed; no audit rows commit.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';

assert.deepEqual(process.argv.slice(2), ['--confirm-temporary-fixture'], 'Pass --confirm-temporary-fixture for this isolated rollback check.');
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^PG/.test(key)) delete env[key];
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'ambassadors_demo_20261028', PGUSER: userInfo().username, PGCONNECT_TIMEOUT: '3' });
const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const sql = input => {
  try { return execFileSync('psql', args, { input: `set statement_timeout='5s';\n${input}`, env, encoding: 'utf8', timeout: 7000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch { throw new Error('Isolated local concurrency query failed.'); }
};
assert.equal(sql("select current_database()='ambassadors_demo_20261028' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;"), 't', 'Exact loopback demo database required.');
const customer = `zapier-lock-proof-${randomUUID()}`;
const sessions = [];
let fixtureCreated = false;
function session() {
  const child = spawn('psql', args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const item = { child, output: '', exited: false };
  item.done = new Promise(resolve => { child.once('error', () => { item.exited = true; resolve(-1); }); child.once('exit', code => { item.exited = true; resolve(code); }); });
  child.stdout.on('data', chunk => { item.output += chunk; });
  child.stderr.resume();
  sessions.push(item);
  return item;
}
async function until(test, label) {
  const deadline = Date.now() + 7000;
  while (!test()) { if (Date.now() > deadline) throw new Error(label); await new Promise(resolve => setTimeout(resolve, 15)); }
}
const begin = "begin;set local statement_timeout='10s';set local lock_timeout='8s';select 'PID:'||pg_backend_pid();\n";
const pid = item => Number(item.output.match(/PID:(\d+)/)?.[1]);
const preference = suffix => `select public.ambassadors_local_context_preference('northline',${quote(customer)},'none',${quote(`optout-${suffix}-${randomUUID()}`)});\n`;
const integration = suffix => `select public.ambassadors_local_zapier_customer_update('northline',${quote(`event-${suffix}-${randomUUID()}`)},${quote(customer)},date_trunc('milliseconds',clock_timestamp()-interval '1 minute'),0,'{"size":"L"}');\n`;
const profile = `select jsonb_build_object('messagePreference',p.message_preference,'revision',p.revision,'size',c.size,'consented',c.consented) from public.customers c join ambassadors_local_context.profiles p on p.customer_id=c.id where c.id=${quote(customer)};\n`;
async function race(firstKind) {
  assert.equal(sql(`select count(*) from ambassadors_local_context.profiles where customer_id=${quote(customer)};`), '0', 'Every round must begin without a profile.');
  const first = session();
  first.child.stdin.write(begin + (firstKind === 'optout' ? preference('first') : integration('first')) + profile + "select 'FIRST_HELD';\n");
  await until(() => first.output.includes('FIRST_HELD') || first.exited, 'First writer did not reach its transaction barrier.');
  assert.ok(first.output.includes('FIRST_HELD') && !first.exited, 'First writer must remain uncommitted.');
  const firstProfile = first.output.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line)).find(row => Object.hasOwn(row, 'messagePreference'));
  assert.equal(firstProfile?.messagePreference, firstKind === 'optout' ? 'none' : 'proactive');
  assert.equal(firstProfile?.revision, 1);
  const second = session();
  second.child.stdin.end(begin + (firstKind === 'optout' ? integration('second') : preference('second')) + profile + 'rollback;\n');
  await until(() => Number.isInteger(pid(second)) || second.exited, 'Second writer did not start.');
  assert.ok(!second.exited && pid(first) > 0 && pid(second) > 0, 'Both database sessions must be active.');
  await until(() => {
    if (second.exited) throw new Error('Competing writer completed without waiting for the customer row lock.');
    return sql(`select coalesce((select wait_event_type='Lock' and ${pid(first)}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${pid(second)}),false);`) === 't';
  }, 'Competing writer was not blocked by the first customer writer.');
  first.child.stdin.end('rollback;\n');
  assert.equal(await first.done, 0, 'First transaction must roll back normally.');
  assert.equal(await second.done, 0, 'Second writer must complete after rollback, then roll back itself.');
  const outputs = second.output.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  const finalProfile = outputs.find(row => Object.hasOwn(row, 'messagePreference'));
  assert.equal(finalProfile?.messagePreference, firstKind === 'optout' ? 'proactive' : 'none');
  assert.equal(finalProfile?.revision, 1);
  assert.equal(finalProfile?.consented, false);
  assert.equal(finalProfile?.size, firstKind === 'optout' ? 'L' : 'M');
  if (firstKind === 'optout') assert.equal(outputs.find(row => row.status)?.status, 'applied');
  assert.equal(sql(`select (select count(*) from ambassadors_local_context.profiles where customer_id=${quote(customer)})+(select count(*) from ambassadors_local_context.mutations where customer_id=${quote(customer)})+(select count(*) from ambassadors_local_zapier.receipts where customer_id=${quote(customer)})+(select count(*) from public.agent_events where redacted_data->>'customerId'=${quote(customer)});`), '0', 'No profile, mutation, receipt, or audit may remain after rollback.');
}
try {
  sql(`insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented) values(${quote(customer)},'northline','Temporary Zapier lock proof','new','{}','{}','M',10000,false);`);
  fixtureCreated = true;
  await race('optout');
  await race('integration');
} finally {
  for (const item of sessions) if (!item.exited) { item.child.kill('SIGKILL'); await item.done; }
  if (fixtureCreated) {
    assert.equal(sql(`delete from public.customers where id=${quote(customer)} and org_id='northline' and name='Temporary Zapier lock proof' returning id;`), customer, 'Only the owned fixture must be removed.');
  }
}
console.log(JSON.stringify({ verified: true, actualSessionsPerRound: 2, firstProfileBlockingOrders: 2, preferenceTransactionsRolledBack: 4, committedAuditRows: 0, fixtureRemoved: true, committedRaceClaimed: false }));
