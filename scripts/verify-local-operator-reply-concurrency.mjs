// Two real claimers against one explicitly selected queued response; all lease/reservation changes roll back.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
const args = process.argv.slice(2);
assert.equal(args.length, 3, 'Use --response-id UUID --confirm-rollback-check.');
assert.equal(args[0], '--response-id');
assert.equal(args[2], '--confirm-rollback-check');
const responseId = args[1];
assert.match(responseId ?? '', /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^PG/.test(key)) delete env[key];
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'ambassadors_demo_20261028', PGUSER: userInfo().username, PGCONNECT_TIMEOUT: '3' });
const psqlArgs = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const sql = input => {
  try { return execFileSync('psql', psqlArgs, { input: `set statement_timeout='5s';\n${input}`, env, encoding: 'utf8', timeout: 7000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch { throw new Error('Local response verification failed; no private payload is printed.'); }
};
assert.equal(sql("select current_database()='ambassadors_demo_20261028' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;"), 't');
const workers = execFileSync('ps', ['-ax', '-o', 'stat=', '-o', 'command='], { encoding: 'utf8' }).split('\n').filter(line => /(?:^|\s)(?:\S*\/)?workflow-worker\.mjs(?:\s|$)/.test(line));
assert.ok(workers.every(line => line.trim().split(/\s+/)[0].includes('T')), 'Pause or stop every workflow worker before this check.');
assert.equal(sql(`select count(*)=1 and bool_and(id=${quote(responseId)}::uuid) from ambassadors_local_replies.responses where status in ('queued','running','needs_attention');`), 't', 'The selected response must be the only active support turn.');
const snapshot = () => JSON.parse(sql(`select jsonb_build_object('id',r.id,'status',r.status,'fence',r.fence,'attempt',r.attempt,'leaseOwner',r.lease_owner,'leaseUntil',r.lease_until,'updatedAt',r.updated_at,
  'reservations',(select count(*) from ambassadors_local_replies.response_reservations where response_id=r.id),'evidence',(select count(*) from ambassadors_local_replies.response_evidence where response_id=r.id),
  'audit',(select count(*) from ambassadors_local_replies.response_audit where response_id=r.id)) from ambassadors_local_replies.responses r where r.id=${quote(responseId)}::uuid;`) || 'null');
const before = snapshot();
assert.equal(before?.status, 'queued');assert.equal(before.reservations, 0);assert.equal(before.evidence, 0);
const sessions = [];
function session() {
  const child = spawn('psql', psqlArgs, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const item = { child, output: '', exited: false };
  item.done = new Promise(resolve => { child.once('error', () => { item.exited = true; resolve(-1); }); child.once('exit', code => { item.exited = true; resolve(code); }); });
  child.stdout.on('data', chunk => { item.output += chunk; });child.stderr.resume();sessions.push(item);return item;
}
async function until(test, message) { const deadline = Date.now()+7000;while(!test()){if(Date.now()>deadline)throw new Error(message);await new Promise(resolve=>setTimeout(resolve,15));} }
try {
  const first = session();const owner = randomUUID();
  first.child.stdin.write(`begin;set local statement_timeout='8s';do $$ declare c jsonb;r jsonb;begin
    c:=public.ambassadors_local_customer_reply_response_claim(${quote(owner)}::uuid,120);
    if c->'response'->>'id' is distinct from ${quote(responseId)} then raise exception 'Wrong response claimed';end if;
    r:=public.ambassadors_local_customer_reply_response_reserve(${quote(responseId)}::uuid,${quote(owner)}::uuid,(c->>'fence')::bigint);
    if r->>'newlyReserved' is distinct from 'true' then raise exception 'Reservation not created';end if;
  end $$;select 'FIRST_RESERVED';\n`);
  await until(()=>first.output.includes('FIRST_RESERVED')||first.exited,'First worker did not reach its reservation barrier.');
  assert.ok(first.output.includes('FIRST_RESERVED')&&!first.exited, 'First reservation must remain uncommitted.');
  const second = session();
  second.child.stdin.end(`begin;set local statement_timeout='3s';select public.ambassadors_local_customer_reply_response_claim(${quote(randomUUID())}::uuid,120) is null;rollback;\n`);
  assert.equal(await second.done,0,'Second claimant must finish without waiting for the reserved row.');
  assert.equal(second.output.trim(),'t','SKIP LOCKED must return no competing claim.');
  first.child.stdin.end('rollback;\n');assert.equal(await first.done,0,'First lease/reservation must roll back.');
  assert.deepEqual(snapshot(),before,'Queued response, lease fields and private evidence/audit must be unchanged.');
} finally {for(const item of sessions)if(!item.exited){item.child.kill('SIGKILL');await item.done;} }
console.log(JSON.stringify({verified:true,responseId,concurrentClaimers:2,uncommittedReservations:1,competingClaims:0,transactionsRolledBack:2,queueUnchanged:true,providerCalls:0}));
