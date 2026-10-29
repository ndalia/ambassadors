// Explicit local database-only verification. Never invokes a provider or worker endpoint.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import assert from 'node:assert/strict';
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^PG/.test(key)) delete env[key];
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'ambassadors_demo_20261028', PGUSER: userInfo().username, PGCONNECT_TIMEOUT: '3' });
const psqlArgs = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const sql = input => execFileSync('psql', psqlArgs, { input, env, encoding: 'utf8', timeout: 5000 }).trim();
const daemon = spawnSync('pgrep', ['-f', 'workflow-worker[.]mjs'], { encoding: 'utf8' });
assert.equal(daemon.status, 1, 'Stop the workflow daemon before this test.');
assert.equal(sql("select current_database()='ambassadors_demo_20261028' and inet_server_addr()='127.0.0.1'::inet and not enabled from ambassadors_local_workflow_jobs.config;"), 't', 'Requires disabled exact local database.');
assert.equal(sql('select count(*) from ambassadors_local_workflow_jobs.jobs;'), '0', 'Use an empty queue so verification never claims customer work.');
assert.equal(sql("select count(*) from ambassadors_local_workflows.rules where enabled and id in ('purchase_confirmation','personalized_followup');"), '2', 'Both fixture workflows must be enabled.');
const ids = Array.from({ length: 2 }, () => ({ run: randomUUID(), order: randomUUID(), receipt: randomUUID() }));
let child;
const started = Date.now();
try {
  sql(`begin; update ambassadors_local_workflow_jobs.config set enabled=true; ${ids.map(x => `
    insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values('${x.run}','northline','maya','workflow-concurrency-${x.run}','customer','running');
    insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key)
      values('${x.order}','northline','maya','tee-black-01','${x.run}',1,3200,3200,'simulated_completed','workflow-concurrency-${x.order}');
    insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto) values('${x.receipt}','northline','${x.run}','${x.order}','simulated_order',
      jsonb_build_object('id','${x.receipt}','runId','${x.run}','productId','tee-black-01','totalCents',3200));`).join('')} commit;`);
  const firstOwner = randomUUID();
  child = spawn('psql', psqlArgs, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  // The first committed claim is deliberately held uncommitted while the second session claims.
  const first = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Claim barrier timed out')); }, 3000);
    let output = '';
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.stdout.on('data', chunk => {
      output += chunk;
      if (!output.includes('\n')) return;
      clearTimeout(timer);
      try { resolve(JSON.parse(output.trim())); } catch { reject(new Error(`Invalid first claim: ${stderr}`)); }
    });
    child.stdin.write(`begin; select public.ambassadors_local_workflow_jobs_claim('${firstOwner}');\n`);
  });
  const second = JSON.parse(sql(`select public.ambassadors_local_workflow_jobs_claim('${randomUUID()}');`));
  assert.ok(first?.job?.id && second?.job?.id, 'Both workers claim actual jobs.');
  assert.notEqual(first.job.id, second.job.id, 'SKIP LOCKED gives distinct claims.');
  assert.ok(ids.some(x => x.receipt === first.job.sourceReceiptId));
  assert.ok(ids.some(x => x.receipt === second.job.sourceReceiptId));
  assert.equal(first.job.workflowId, 'purchase_confirmation');
  assert.equal(second.job.workflowId, 'purchase_confirmation');
  await new Promise((resolve, reject) => { child.once('exit', code => code === 0 ? resolve() : reject(new Error(stderr))); child.stdin.end('commit;\n'); });
  assert.ok(Date.now() - started < 10000, 'Bounded configuration window');
  console.log('Two concurrent claim RPCs returned distinct confirmation jobs; no worker/provider invoked.');
} finally {
  if (child && child.exitCode === null) { child.kill('SIGKILL'); await new Promise(resolve => child.once('exit', resolve)); }
  const receipts = ids.map(x => `'${x.receipt}'`).join(',');
  sql(`begin; update ambassadors_local_workflow_jobs.config set enabled=false;
    delete from public.action_receipts where id in (${receipts});
    delete from public.orders where id in (${ids.map(x => `'${x.order}'`).join(',')});
    delete from public.agent_runs where id in (${ids.map(x => `'${x.run}'`).join(',')}); commit;`);
  assert.equal(sql(`select count(*) from ambassadors_local_workflow_jobs.jobs where source_receipt_id in (${receipts});`), '0');
  assert.equal(sql('select enabled from ambassadors_local_workflow_jobs.config;'), 'f');
  console.log('Exact fixtures removed; durable configuration restored disabled.');
}
