// Real PostgreSQL lock ordering with canonical checkout. All mutations roll back;
// only exact nonce catalog/customer fixtures commit, then are removed.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
assert.deepEqual(process.argv.slice(2), ['--confirm-temporary-fixture']);
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'ambassadors_demo_20261028', PGUSER: userInfo().username, PGGSSENCMODE: 'disable', PGCONNECT_TIMEOUT: '3' });
const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const sql = input => execFileSync('psql', args, { input, env, encoding: 'utf8', timeout: 5000 }).trim();
assert.equal(sql("select current_database()='ambassadors_demo_20261028' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;"), 't');
const customer = `stock-lock-${randomUUID()}`, product = `stock-lock-${randomUUID()}`, inventory = `${product}-online`;
const sessions = [];
function session() {
  const child = spawn('psql', args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const item = { child, output: '', exited: false };
  item.done = new Promise(resolve => { child.once('error', () => { item.exited = true; resolve(-1); }); child.once('exit', code => { item.exited = true; resolve(code); }); });
  child.stdout.on('data', chunk => { item.output += chunk; }); child.stderr.resume(); sessions.push(item); return item;
}
async function until(check, label) {
  const deadline = Date.now() + 7000;
  while (!check()) { if (Date.now() > deadline) throw new Error(label); await new Promise(resolve => setTimeout(resolve, 15)); }
}
const begin = "begin;set local statement_timeout='10s';set local lock_timeout='8s';select 'PID:'||pg_backend_pid();\n";
const pid = item => Number(item.output.match(/PID:(\d+)/)?.[1]);
const snapshot = `select public.ambassadors_local_zapier_stock_revision('northline','${product}','ONLINE');\n`;
const movement = key => `select public.ambassadors_local_zapier_stock_adjustment('northline','${key}','${product}','ONLINE','2026-10-29T18:00:00.000Z',0,5);\n`;
const checkout = key => `do $$ declare c jsonb;begin
 c:=public.ambassadors_consent('northline','${customer}',jsonb_build_object('customerId','${customer}','productId','${product}','maxPriceCents',5000,'idempotencyKey','consent-${key}'));
 perform public.ambassadors_order('northline','${customer}',jsonb_build_object('customerId','${customer}','productId','${product}','qty',1,'authorizationToken',c->>'authorizationToken','idempotencyKey','order-${key}'),false);end $$;\n`;
const current = () => JSON.parse(sql(snapshot));
async function race(firstKind) {
  const initial = current(); assert.equal(initial.revision, 0); assert.equal(initial.quantity, 10);
  const event = `stock-lock-event-${randomUUID()}`;
  const firstQuery = firstKind === 'checkout' ? checkout(randomUUID()) : movement(event);
  const secondQuery = firstKind === 'adjustment' ? checkout(randomUUID()) : movement(firstKind === 'duplicate' ? event : `stock-lock-event-${randomUUID()}`);
  const first = session(); first.child.stdin.write(begin + firstQuery + snapshot + "select 'HELD';\n");
  await until(() => first.output.includes('HELD') || first.exited, 'First transaction did not reach barrier.');
  assert.ok(first.output.includes('HELD') && !first.exited);
  const second = session(); second.child.stdin.end(begin + secondQuery + snapshot + 'rollback;\n');
  await until(() => Number.isInteger(pid(second)) || second.exited, 'Second transaction did not start.');
  await until(() => {
    if (second.exited) throw new Error('Second writer did not wait for first.');
    return sql(`select coalesce((select wait_event_type='Lock' and ${pid(first)}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${pid(second)}),false);`) === 't';
  }, 'Expected actual database lock wait.');
  first.child.stdin.end('rollback;\n');
  assert.equal(await first.done, 0); assert.equal(await second.done, 0);
  const rows = second.output.split('\n').filter(line => line.startsWith('{')).map(JSON.parse);
  const after = rows.findLast(row => Object.hasOwn(row, 'quantity'));
  assert.equal(after.quantity, firstKind === 'adjustment' ? 9 : 15); assert.equal(after.revision, 1);
  assert.deepEqual(current(), initial);
}
async function contextUpgrade() {
  const first = session();
  first.child.stdin.write(begin + `select id from public.customers where id='${customer}' for update;select 'CONTEXT_HELD';\n`);
  await until(() => first.output.includes('CONTEXT_HELD') || first.exited, 'Context row lock barrier failed.');
  const second = session(); second.child.stdin.end(begin + movement(`stock-context-${randomUUID()}`) + 'rollback;\n');
  await until(() => Number.isInteger(pid(second)) || second.exited, 'Stock transaction did not start.');
  await until(() => sql(`select coalesce((select wait_event_type='Lock' and ${pid(first)}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${pid(second)}),false);`) === 't', 'Stock did not wait for context owner.');
  // A context save upgrades its customer table lock when it reaches UPDATE.
  // SHARE would allow stock to hold the table while waiting on this row: a cycle.
  first.child.stdin.write(`update public.customers set size=size where id='${customer}';select 'CONTEXT_UPDATED';\n`);
  await until(() => first.output.includes('CONTEXT_UPDATED') || first.exited || second.exited, 'Context lock upgrade deadlocked.');
  assert.ok(first.output.includes('CONTEXT_UPDATED') && !first.exited && !second.exited, 'Context row owner must upgrade without a stock table-lock deadlock.');
  first.child.stdin.end('rollback;\n');assert.equal(await first.done, 0);assert.equal(await second.done, 0);
  assert.equal(current().quantity, 10);assert.equal(current().revision, 0);
}
try {
  sql(`begin;
   insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values('${customer}','northline','Temporary stock lock fixture','new','M',10000,true);
   insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) values('${product}','northline','Temporary stock lock fixture','shirts','olive',array['technical'],5000,false);
   insert into public.inventory(id,org_id,product_id,location_id,qty) values('${inventory}','northline','${product}','ONLINE',10);commit;`);
  await race('checkout'); await race('adjustment'); await race('duplicate'); await contextUpgrade();
  assert.equal(sql(`select (select count(*) from ambassadors_local_stock.receipts where product_id='${product}')+(select count(*) from public.orders where customer_id='${customer}')+(select count(*) from public.demo_consents where customer_id='${customer}')+(select count(*) from public.agent_events where redacted_data->>'productId'='${product}' or redacted_data->>'customerId'='${customer}');`), '0');
  console.log('Verified checkout -> adjustment, adjustment -> checkout, and duplicate-event locking plus context row-lock upgrade, in eight actual rollback transactions.');
} finally {
  for (const item of sessions) if (!item.exited) { item.child.kill('SIGKILL'); await item.done; }
  sql(`begin;delete from public.inventory where id='${inventory}' and product_id='${product}';delete from public.products where id='${product}' and name='Temporary stock lock fixture';delete from public.customers where id='${customer}' and name='Temporary stock lock fixture';commit;`);
  assert.equal(sql(`select (select count(*) from ambassadors_local_stock.inventory where inventory_id='${inventory}')+(select count(*) from ambassadors_local_catalog.products where product_id='${product}')+(select count(*) from public.customers where id='${customer}');`), '0');
  console.log('Exact temporary fixture removed. No provider calls, committed purchase, or committed adjustment.');
}
