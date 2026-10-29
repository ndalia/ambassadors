// Exact local database fixtures only; never invokes a worker endpoint or provider.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import assert from 'node:assert/strict';
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'ambassadors_demo_20261028', PGUSER: userInfo().username, PGGSSENCMODE: 'disable', PGCONNECT_TIMEOUT: '3' });
const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const sql = input => execFileSync('psql', args, { input, env, encoding: 'utf8', timeout: 5000 }).trim();
assert.equal(sql("select current_database()='ambassadors_demo_20261028' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;"), 't');
const workers = spawnSync('pgrep', ['-f', 'workflow-worker[.]mjs'], { encoding: 'utf8' });
assert.ok(workers.status === 0 || workers.status === 1, 'Could not inspect the local workflow worker.');
for (const pid of workers.stdout.trim().split(/\s+/).filter(Boolean)) {
  assert.match(execFileSync('ps', ['-p', pid, '-o', 'stat='], { encoding: 'utf8' }).trim(), /^T/, 'Stop or suspend the supervised workflow worker before this test.');
}
assert.equal(sql("select count(*) from ambassadors_local_customer_experiences.commands where state in ('queued','running','needs_attention');"), '0', 'Requires no live manual work.');
const customer = `c15-lock-${randomUUID()}`;
const command = randomUUID(), task = randomUUID(), model = randomUUID(), parent = randomUUID(), contact = randomUUID();
const children = [];
function session() {
  const child = spawn('psql', args, { env, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child);
  let errors = ''; child.stderr.on('data', chunk => { errors += chunk; });
  return { child, run(input) { return new Promise((resolve, reject) => {
    const marker = `barrier-${randomUUID()}`; let output = '';
    const timer = setTimeout(() => { cleanup(); reject(new Error(`Database barrier timed out: ${errors}`)); }, 5000);
    const onData = chunk => { output += chunk; if (output.includes(marker)) { cleanup(); resolve(output.slice(0, output.indexOf(marker)).trim()); } };
    const onExit = () => { cleanup(); reject(new Error(`Database session exited: ${errors}`)); };
    const cleanup = () => { clearTimeout(timer); child.stdout.off('data', onData); child.off('exit', onExit); };
    child.stdout.on('data', onData); child.once('exit', onExit); child.stdin.write(`${input}\nselect '${marker}';\n`);
  }); } };
}
try {
  // Committed visibility is necessary for two real backends. Consent=false and a
  // nonexistent contact make this fixture ineligible even if a worker races it.
  sql(`begin;
    insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values('${customer}','northline','Concurrency fixture','new','M',10000,false);
    insert into ambassadors_local_customer_experiences.commands(id,org_id,actor_id,customer_id,idempotency_key,brain_revision,feedback_revision,bot_digest,contact_id,contact_revision,contact_purpose)
      values('${command}','northline','manager_demo','${customer}','${command}',1,0,repeat('0',64),'${contact}',1,'transactional_and_proactive'); commit;`);
  const a = session(), b = session();
  const first = JSON.parse(await a.run(`begin; select public.ambassadors_local_customer_experience_claim('${randomUUID()}',120);`));
  assert.equal(first.command.id, command);
  const second = await b.run(`begin; select public.ambassadors_local_customer_experience_claim('${randomUUID()}',120);`);
  assert.equal(second, '', 'A competing worker must skip the locked command.');
  await a.run('rollback;'); await b.run('rollback;');
  const resumed = JSON.parse(await b.run(`begin; select public.ambassadors_local_customer_experience_claim('${randomUUID()}',120);`));
  assert.equal(resumed.command.id, command); assert.equal(resumed.command.attempt, 1);
  await b.run('rollback;');
  console.log('Concurrent claim: one owner; rolled-back interrupted claim resumes the same command.');
  sql(`begin;
    update ambassadors_local_customer_experiences.commands set state='needs_attention',step='done',task_id='${task}',task_version=2,reasoning_receipt_id='${model}',checkpoint='{"modelStarted":true,"deliveryStarted":true}',reason_code='PROVIDER_OUTCOME_UNKNOWN' where id='${command}';
    insert into ambassadors_local_reasoning.receipts(id,org_id,customer_id,task_id,task_version,brain_revision,idempotency_key,fingerprint,status)
      values('${model}','northline','${customer}','${task}',2,1,'customer-experience-model-${command}',repeat('0',64),'generating');
    insert into ambassadors_local_telegram.receipts(id,org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,contact_id,contact_revision,contact_purpose,status)
      values('${parent}','northline','${customer}','${task}',2,'customer-experience-send-${command}',repeat('0',64),repeat('0',64),'${contact}',1,'transactional_and_proactive','sending'); commit;`);
  const acknowledge = `select public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','manual_experience','${command}',1,0,'Synthetic concurrency investigation only.','${randomUUID()}');`;
  await a.run('begin; ' + acknowledge);
  assert.equal(await b.run(`begin; select public.ambassadors_local_customer_experience_claim('${randomUUID()}',120);`), '', 'Recovery skips a source locked by its investigation.');
  await a.run('rollback;'); await b.run('rollback;');
  await a.run(`begin; update ambassadors_local_telegram.receipts set updated_at=updated_at where id='${parent}';`);
  const pending = b.run('begin; ' + acknowledge);
  // pg_locks observes the actual wait instead of assuming a timing window.
  let waiting = false;
  for (let n = 0; n < 40; n++) {
    if (sql(`select exists(select 1 from pg_stat_activity where datname=current_database() and query like 'select public.ambassadors_local_automation_reviews_acknowledge%' and wait_event_type='Lock');`) === 't') { waiting = true; break; }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(waiting, 'Investigation waits for current provider evidence.');
  await a.run('rollback;'); await pending; await b.run('rollback;');
  console.log('Investigation/recovery and evidence/acknowledgment locks serialize without deadlock; all effect/review changes rolled back.');
} finally {
  for (const child of children) if (child.exitCode === null) { child.stdin.end('rollback;\n'); await new Promise(resolve => child.once('exit', resolve)); }
  sql(`begin; delete from ambassadors_local_telegram.receipts where id='${parent}' and customer_id='${customer}';
    delete from ambassadors_local_reasoning.receipts where id='${model}' and customer_id='${customer}';
    delete from public.customers where id='${customer}' and name='Concurrency fixture'; commit;`);
  assert.equal(sql(`select count(*) from ambassadors_local_customer_experiences.commands where id='${command}';`), '0');
  console.log('Exact disposable fixture removed; no provider or canonical commerce action occurred.');
}
