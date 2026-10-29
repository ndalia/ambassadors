// Two actual sessions per round; approvals and attempted resolution always roll back.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';

const args = process.argv.slice(2);
assert.equal(args.length, 3, 'Use --case-id UUID --confirm-rollback-check.');
assert.equal(args[0], '--case-id');
assert.equal(args[2], '--confirm-rollback-check');
const caseId = args[1];
assert.match(caseId ?? '', /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^PG/.test(key)) delete env[key];
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'ambassadors_demo_20261028', PGUSER: userInfo().username, PGCONNECT_TIMEOUT: '3' });
const psqlArgs = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const sql = input => {
  try { return execFileSync('psql', psqlArgs, { input: `set statement_timeout='5s';\n${input}`, env, encoding: 'utf8', timeout: 7000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch { throw new Error('Isolated fulfillment approval verification failed.'); }
};
assert.equal(sql("select current_database()='ambassadors_demo_20261028' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;"), 't');
const snapshot = () => JSON.parse(sql(`select jsonb_build_object('caseId',c.id,'customerId',c.customer_id,'caseState',c.state,
  'orderId',o.id,'orderState',o.status,'consentReference',o.consent_id,'expiresAt',dc.expires_at,'expired',dc.expires_at<clock_timestamp(),
  'runState',r.state,'stock',i.qty,'consentCount',(select count(*) from public.demo_consents d where d.org_id=o.org_id and d.customer_id=o.customer_id and d.product_id=o.product_id),
  'receipts',(select count(*) from public.action_receipts a where a.order_id=o.id),
  'events',(select count(*) from public.agent_events e where e.run_id=o.run_id))
  from public.human_cases c join public.orders o on o.org_id=c.org_id and o.run_id=c.run_id
  join public.agent_runs r on r.id=o.run_id join public.demo_consents dc on dc.id=o.consent_id
  join public.inventory i on i.org_id=o.org_id and i.product_id=o.product_id and i.location_id='SF-STORE'
  where c.id=${quote(caseId)}::uuid and c.org_id='northline';`) || 'null');
const before = snapshot();
assert.equal(before?.caseState, 'pending');assert.equal(before.orderState, 'needs_human');assert.equal(before.expired, true);
const sessions = [];
function session() {
  const child = spawn('psql', psqlArgs, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const item = { child, output: '', exited: false };
  item.done = new Promise(resolve => { child.once('error', () => { item.exited = true; resolve(-1); }); child.once('exit', code => { item.exited = true; resolve(code); }); });
  child.stdout.on('data', chunk => { item.output += chunk; });child.stderr.resume();sessions.push(item);return item;
}
async function until(test, message) { const deadline = Date.now()+7000;while(!test()){if(Date.now()>deadline)throw new Error(message);await new Promise(resolve=>setTimeout(resolve,15));} }
const begin = "begin;set local statement_timeout='12s';set local lock_timeout='10s';set local idle_in_transaction_session_timeout='15s';select 'PID:'||pg_backend_pid();\n";
const pid = item => Number(item.output.match(/PID:(\d+)/)?.[1]);
const reapprove = () => `select public.ambassadors_local_fulfillment_reapprove('northline',${quote(before.customerId)},${quote(caseId)}::uuid,${quote(before.consentReference)}::uuid,${quote('approval-lock-proof-'+randomUUID())});\n`;
const resolution = `do $$ begin
  perform public.ambassadors_resolve('northline','operator_demo',${quote(caseId)}::uuid,
    jsonb_build_object('operatorId','operator_demo','storeId','SF-STORE','resolution','Rollback-only operator resolution verification.','evidence','Expired consent must remain denied after the competing approval rolls back.','idempotencyKey',${quote('resolve-lock-proof-'+randomUUID())}));
  raise exception 'Expired approval unexpectedly resolved';
  exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;
end $$;select 'CONSENT_DENIED';\n`;
try {
  for (const kind of ['reapproval', 'resolution']) {
    const first = session();first.child.stdin.write(begin+reapprove()+"select 'APPROVAL_HELD';\n");
    await until(()=>first.output.includes('APPROVAL_HELD')||first.exited,'Approval did not reach its uncommitted barrier.');
    assert.ok(first.output.includes('APPROVAL_HELD')&&!first.exited);
    const second = session();second.child.stdin.end(begin+(kind==='reapproval'?reapprove():resolution)+'rollback;\n');
    await until(()=>Number.isInteger(pid(second))||second.exited,'Competing session did not start.');
    await until(()=>{
      if(second.exited)throw new Error('Competing action failed to wait for the existing-case lock.');
      return sql(`select coalesce((select wait_event_type='Lock' and ${pid(first)}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${pid(second)}),false);`)==='t';
    },'Competing action was not blocked by the approval.');
    first.child.stdin.end('rollback;\n');assert.equal(await first.done,0);assert.equal(await second.done,0);
    if(kind==='resolution')assert.ok(second.output.includes('CONSENT_DENIED'));
    else assert.equal(JSON.parse(second.output.split('\n').find(line=>line.startsWith('{'))).caseId,caseId);
    assert.deepEqual(snapshot(),before,'Every scope field must be unchanged after rollback.');
  }
} finally {
  for(const item of sessions)if(!item.exited){item.child.kill('SIGKILL');await item.done;}
}
console.log(JSON.stringify({verified:true,actualSessionsPerRound:2,blockingOrdersChecked:['reapproval/reapproval','reapproval/resolution'],transactionsRolledBack:4,providerCalls:0,committedRaceClaimed:false}));
