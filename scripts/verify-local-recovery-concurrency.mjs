// Explicit simulated redemption of an intended demo offer. Resulting activity is retained.
// Never invokes providers, reads API keys, or prints purchase credentials.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import assert from 'node:assert/strict';

const args = process.argv.slice(2);
const value = name => { const index = args.indexOf(name); return index < 0 ? null : args[index + 1]; };
const offerId = value('--offer-id');
const versionText = value('--expected-version');
assert.match(offerId ?? '', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'An explicit offer UUID is required.');
assert.match(versionText ?? '', /^[1-9][0-9]{0,8}$/, 'An explicit positive offer version is required.');
assert.ok(args.includes('--confirm-simulated-redemption'), 'Pass --confirm-simulated-redemption to retain one intended demo purchase.');
assert.equal(args.length, 5, 'Only --offer-id, --expected-version and --confirm-simulated-redemption are accepted.');
const version = Number(versionText);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^PG/.test(key)) delete env[key];
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'ambassadors_demo_20261028', PGUSER: userInfo().username, PGCONNECT_TIMEOUT: '3' });
const psqlArgs = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const sql = input => {
  try { return execFileSync('psql', psqlArgs, { input: `set statement_timeout='10s';\n${input}`, env, encoding: 'utf8', timeout: 12000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch { throw new Error('Local database verification failed; no credentials are included in this error.'); }
};
const processes = execFileSync('ps', ['-ax', '-o', 'stat=', '-o', 'command='], { encoding: 'utf8' }).split('\n')
  .filter(line => /(?:^|\s)(?:\S*\/)?workflow-worker\.mjs(?:\s|$)/.test(line));
assert.ok(processes.every(line => line.trim().split(/\s+/)[0].includes('T')), 'Pause or stop every workflow worker before the concurrency check.');
assert.equal(sql("select current_database()='ambassadors_demo_20261028' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;"), 't', 'Only the exact loopback demo database is allowed.');
const baseline = JSON.parse(sql(`select jsonb_build_object('customerId',o.customer_id,'productId',o.product_id,'priceCents',o.price_cents,
  'catalogPriceCents',p.price_cents,'product',ambassadors_local_recovery.product_json(p),'stock',i.qty,'eligible',ambassadors_local_recovery.offer_eligible(o.id,o.version))
  from ambassadors_local_recovery.offers o join public.products p on p.id=o.product_id and p.org_id=o.org_id
  join public.inventory i on i.product_id=p.id and i.org_id=p.org_id and i.location_id='ONLINE'
  where o.id=${quote(offerId)}::uuid and o.org_id='northline' and o.status='approved' and o.version=${version};`) || 'null');
assert.ok(baseline?.eligible && baseline.stock >= 1, 'The exact approved offer must currently be eligible and stocked.');
const consents = [0, 1].map(() => {
  const raw = sql(`select public.ambassadors_local_recovery_offer_consent('northline',${quote(baseline.customerId)},${quote(offerId)}::uuid,${version},${quote(`recovery-race-consent-${randomUUID()}`)});`);
  try { return JSON.parse(raw); } catch { throw new Error('Invalid private consent response.'); }
});
for (const consent of consents) {
  assert.ok(/^[a-f0-9]{64}$/.test(consent.authorizationToken ?? ''), 'Expected one-time consent shape.');
  assert.equal(consent.productId, baseline.productId);
  assert.equal(consent.maxPriceCents, baseline.priceCents);
}
const payloads = consents.map(consent => ({ customerId: baseline.customerId, productId: baseline.productId, qty: 1,
  authorizationToken: consent.authorizationToken, idempotencyKey: `recovery-race-order-${randomUUID()}` }));
const purchaseSql = payload => `select public.ambassadors_order('northline',${quote(baseline.customerId)},${quote(JSON.stringify(payload))}::jsonb,false);\n`;
const sessions = [];
function session() {
  const child = spawn('psql', psqlArgs, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const result = { child, output: '', errors: '', code: null, exited: false };
  result.done = new Promise(resolve => { child.once('error', () => { result.exited = true; resolve(-1); }); child.once('exit', code => { result.code = code; result.exited = true; resolve(code); }); });
  child.stdout.on('data', chunk => { result.output += chunk; });
  child.stderr.on('data', chunk => { result.errors += chunk; });
  sessions.push(result);
  return result;
}
async function until(test, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (!test()) { if (Date.now() >= deadline) throw new Error(label); await new Promise(resolve => setTimeout(resolve, 10)); }
}
let first;
let second;
try {
  first = session();
  first.child.stdin.write(`begin;set local statement_timeout='10s';set local lock_timeout='5s';\n${purchaseSql(payloads[0])}select 'FIRST_PURCHASE_HELD';\n`);
  await until(() => first.output.includes('FIRST_PURCHASE_HELD') || first.exited, 11000, 'First checkout did not reach its transaction barrier.');
  assert.ok(first.output.includes('FIRST_PURCHASE_HELD') && !first.exited, 'First canonical checkout must remain uncommitted at the barrier.');
  const committed = JSON.parse(first.output.split('\n').find(line => line.startsWith('{')));
  assert.equal(committed.receipt?.totalCents, baseline.priceCents);
  second = session();
  second.child.stdin.end(`begin;set local statement_timeout='10s';set local lock_timeout='5s';\n${purchaseSql(payloads[1])}commit;\n`);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.ok(!second.exited, 'The competing checkout must wait for the first transaction.');
  first.child.stdin.end('commit;\n');
  assert.equal(await first.done, 0, 'The first simulated checkout must commit.');
  assert.notEqual(await second.done, 0, 'The competing checkout must be denied after the first commits.');
  assert.ok(second.errors.includes('CONSENT_REQUIRED'), 'The competing request must fail because the offer was consumed.');
  const final = JSON.parse(sql(`select jsonb_build_object('status',o.status,'version',o.version,'orderId',o.redemption_order_id,'receiptId',o.redemption_receipt_id,
    'product',ambassadors_local_recovery.product_json(p),'stock',i.qty,'orderCount',(select count(*) from public.orders ord join public.demo_consents c on c.id=ord.consent_id
      where c.recovery_offer_id=o.id),'receiptCount',(select count(*) from public.action_receipts a where a.order_id=o.redemption_order_id),
    'totalCents',(select total_cents from public.orders where id=o.redemption_order_id))
    from ambassadors_local_recovery.offers o join public.products p on p.id=o.product_id and p.org_id=o.org_id
    join public.inventory i on i.product_id=p.id and i.org_id=p.org_id and i.location_id='ONLINE' where o.id=${quote(offerId)}::uuid;`));
  assert.equal(final.status, 'redeemed');
  assert.equal(final.version, version + 1);
  assert.equal(final.orderCount, 1);
  assert.equal(final.receiptCount, 1);
  assert.equal(final.orderId, committed.orderId);
  assert.equal(final.receiptId, committed.receipt.id);
  assert.equal(final.totalCents, baseline.priceCents);
  assert.equal(final.stock, baseline.stock - 1);
  assert.deepEqual(final.product, baseline.product);
  const replay = JSON.parse(sql(purchaseSql(payloads[0])));
  assert.deepEqual(replay, committed, 'The winning request replays its saved receipt without another purchase.');
  console.log(JSON.stringify({ verified: true, offerId, orderId: final.orderId, receiptId: final.receiptId, totalCents: final.totalCents,
    committedCheckouts: 1, deniedCheckouts: 1, stockDecrement: 1, simulated: true, retainedDemoActivity: true }));
} finally {
  for (const item of sessions) {
    if (!item.exited) { item.child.kill('SIGKILL'); await item.done; }
  }
  for (const consent of consents) delete consent.authorizationToken;
  for (const payload of payloads) delete payload.authorizationToken;
}
