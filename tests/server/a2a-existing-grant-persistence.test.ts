import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const database = process.env.AMBASSADORS_A2A_GRANT_TEST_DATABASE_URL;
const psql = process.env.AMBASSADORS_PSQL || 'psql';
const allowedDatabase = 'ambassadors_a2a_grant_binding_test';
const candidateHash = 'bd238a1c42d9a4b6ee21e0b9e7806c6094f93e85c79705cead88b4826a630df0';
const literal = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value: unknown) => `${literal(JSON.stringify(value))}::jsonb`;
const nullable = (value: string | undefined) => value === undefined ? 'null' : literal(value);
const owner = "'northline','maya','personal_agent_demo'";
const input = { intent: 'recommend_and_prepare_cart', budgetCents: 15000, preferredStyles: ['minimal'] };
const proposals = { proposals: [{ productId: 'tee-black-01', priceCents: 3200, rationale: 'Matches the current profile.' }], requiresCustomerApproval: true, simulated: true };

type Claim = {
  task: { id: string; contextId: string; status: { state: number } };
  version: number; checkpointStep: string; mode: 'sync' | 'checkpointed';
  claimState: string; leaseToken: string; leaseFence: number; leaseExpiresAt: string;
};
type Operation = { grant: string; hash: string; claim: Claim };
type Reply = { value?: unknown; error?: string };
const users = [randomUUID(), randomUUID()];
const grants = new Set<string>();
const hashes = new Set<string>();
const receiptKeys = new Set<string>();
const sessions = new Set<Session>();
const agentIds = new Set<string>();
let verified = false;
let fixturesCreated = false;
let inventoryBefore: unknown;
let eventsBefore = 0;
let expectedEvents = 0;
let profileBefore: { consented: boolean; budget: number };

function dbError(stderr: string): string {
  const message = stderr.match(/ERROR:\s+([^\r\n]+)/)?.[1] || '';
  return /^[A-Z_]+$/.test(message) ? message : message.includes('permission denied') ? 'PERMISSION_DENIED' : 'DATABASE_ERROR';
}
function sql<T = unknown>(statement: string): T {
  if (!verified) throw new Error('Database target is not verified.');
  try {
    const output = execFileSync(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], { input: statement, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 12000 }).trim();
    return (output ? JSON.parse(output.split(/\r?\n/).at(-1)!) : undefined) as T;
  } catch (error) { throw new Error(dbError(String((error as { stderr?: string }).stderr || ''))); }
}
function service<T = unknown>(statement: string): T { return sql<T>(`set role service_role; ${statement}`); }
function state() {
  return sql<{ users: number; bindings: number; grants: number; tasks: number; journal: number; agents: number; orders: number; events: number; exchanges: number; receipts: number }>(`select jsonb_build_object(
    'users',(select count(*) from auth.users),'bindings',(select count(*) from public.auth_bindings),
    'grants',(select count(*) from public.agent_delegations),'tasks',(select count(*) from public.a2a_task_snapshots),
    'journal',(select count(*) from public.a2a_task_messages),'agents',(select count(*) from public.customer_agents),
    'orders',(select count(*) from public.orders),'events',(select count(*) from public.agent_events),
    'exchanges',(select count(*) from public.agent_messages),'receipts',(select count(*) from public.mutation_receipts));`);
}
function metadataGrant(seconds = 60) {
  const id = randomUUID();
  grants.add(id);
  // The hash preimage is deliberately not a valid amb_ bearer; no credential is issued.
  const hash = createHash('sha256').update(`unusable-sql-fixture:${id}`).digest('hex');
  sql(`insert into public.agent_delegations(id,org_id,customer_id,issuer_auth_user_id,token_hash,expires_at)
    values(${literal(id)},'northline','maya',${literal(users[0])},${literal(hash)},clock_timestamp()+make_interval(secs=>${seconds}));`);
  return id;
}
function messageHash() {
  const hash = createHash('sha256').update(`grant-binding-message:${randomUUID()}`).digest('hex');
  hashes.add(hash);
  return hash;
}
function claimStatement(grant: string, hash: string, mode: 'sync' | 'checkpointed' = 'checkpointed', previous?: Claim) {
  return `select public.ambassadors_a2a_claim_with_delegation(${owner},${literal(grant)},${literal(hash)},${literal(mode)},${json(input)},
    ${nullable(previous?.task.id)},${nullable(previous?.task.contextId)},${previous && mode === 'checkpointed' ? previous.version : 'null'},30);`;
}
function operation(grant = metadataGrant(), mode: 'sync' | 'checkpointed' = 'checkpointed'): Operation {
  const hash = messageHash();
  return { grant, hash, claim: service<Claim>(claimStatement(grant, hash, mode)) };
}
function advanceStatement(op: Operation, step: 'profile_loaded' | 'proposals_ready', claim = op.claim) {
  return `select public.ambassadors_a2a_advance_with_delegation(${owner},${literal(op.grant)},${literal(op.hash)},${literal(claim.task.id)},
    ${claim.version},${literal(claim.leaseToken)},${claim.leaseFence},${literal(step)},${step === 'proposals_ready' ? json(proposals) : 'null'});`;
}
function cancelStatement(op: Operation) { return `select public.ambassadors_a2a_cancel_with_delegation(${owner},${literal(op.grant)},${literal(op.claim.task.id)});`; }
function loadStatement(op: Operation) { return `select public.ambassadors_a2a_load_with_delegation(${owner},${literal(op.grant)},${literal(op.claim.task.id)});`; }
function taskState(op: Operation) {
  return sql<{ state: number; version: number; fence: number; snapshot: string; input: unknown; artifacts: unknown[]; lease: boolean; step: string }>(`select jsonb_build_object('state',status_state,'version',version,'fence',lease_fence,
    'snapshot',md5(snapshot::text),'input',job_input,'artifacts',snapshot->'artifacts','lease',lease_token_hash is not null,'step',checkpoint_step)
    from public.a2a_task_snapshots where task_id=${literal(op.claim.task.id)} and org_id='northline' and customer_id='maya';`);
}
function telemetry(op: Operation) {
  return sql(`select jsonb_build_object(
    'journal',(select count(*) from public.a2a_task_messages where task_id=${literal(op.claim.task.id)}),
    'exchanges',(select count(*) from public.agent_messages where request_redacted->>'taskId'=${literal(op.claim.task.id)}),
    'requested',(select count(*) from public.agent_events where event_type='a2a_requested' and redacted_data->>'taskId'=${literal(op.claim.task.id)}),
    'completed',(select count(*) from public.agent_events where event_type='a2a_completed' and redacted_data->>'taskId'=${literal(op.claim.task.id)}));`);
}

// Explicit interactive transactions form the barriers. Each pending statement has
// a bounded timeout and is observed through pg_blocking_pids before release.
class Session {
  child: ChildProcessWithoutNullStreams;
  output = '';
  stderr = '';
  pending?: { marker: string; resolve: (reply: Reply) => void; timer: ReturnType<typeof setTimeout> };
  pid = 0;
  closed = false;
  constructor() {
    if (!verified) throw new Error('Database target is not verified.');
    this.child = spawn(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
      stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, NODE_ENV: 'test', LANG: 'C', PGAPPNAME: `amb-grant-${randomUUID()}` },
    });
    sessions.add(this);
    this.child.stdout.setEncoding('utf8').on('data', (chunk: string) => { this.output += chunk; this.flush(); });
    this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => { this.stderr += chunk; });
    this.child.on('close', () => { this.closed = true; this.finish({ error: dbError(this.stderr) }); });
    this.child.on('error', () => this.finish({ error: 'DATABASE_ERROR' }));
    this.child.stdin.on('error', () => this.finish({ error: 'DATABASE_ERROR' }));
  }
  flush() {
    if (!this.pending) return;
    const end = this.output.indexOf(this.pending.marker);
    if (end < 0) return;
    const lines = this.output.slice(0, end).trim().split(/\r?\n/).filter(Boolean);
    this.output = this.output.slice(end + this.pending.marker.length).replace(/^\r?\n/, '');
    try { this.finish({ value: lines.length ? JSON.parse(lines.at(-1)!) : undefined }); }
    catch { this.finish({ error: 'INVALID_WORKER_OUTPUT' }); }
  }
  finish(reply: Reply) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.resolve(reply);
  }
  query(statement: string): Promise<Reply> {
    if (this.pending || this.closed) throw new Error('Unavailable test session.');
    return new Promise((resolve) => {
      const marker = `DONE_${randomUUID().replaceAll('-', '')}`;
      this.pending = { marker, resolve, timer: setTimeout(() => { this.finish({ error: 'WORKER_TIMEOUT' }); this.child.kill('SIGKILL'); }, 12000) };
      this.child.stdin.write(`${statement}\n\\echo ${marker}\n`);
    });
  }
  async run<T = unknown>(statement: string): Promise<T> {
    const reply = await this.query(statement);
    if (reply.error) throw new Error(reply.error);
    return reply.value as T;
  }
  async stop() {
    if (!this.closed) {
      const closed = new Promise<void>((resolve) => this.child.once('close', () => resolve()));
      this.child.kill('SIGKILL');
      await closed;
    }
    sessions.delete(this);
  }
}
async function session() {
  const active = new Session();
  active.pid = await active.run<number>("set statement_timeout='10s'; set lock_timeout='8s'; select pg_backend_pid();");
  return active;
}
async function waitBlocked(waiter: Session, blocker: Session) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const blocked = sql<boolean>(`select to_jsonb(coalesce((select wait_event_type='Lock' and ${blocker.pid}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${waiter.pid}),false));`);
    if (blocked) return;
    if (waiter.closed) throw new Error('Worker exited before the lock barrier.');
    await delay(20);
  }
  throw new Error('Expected lock barrier was not observed.');
}
async function waitExpired(grant: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (sql<boolean>(`select to_jsonb(expires_at<=clock_timestamp()) from public.agent_delegations where id=${literal(grant)};`)) return;
    await delay(20);
  }
  throw new Error('Actual grant expiry was not observed.');
}
function revokeStatement(grant: string) {
  const key = `grant-revoke-${randomUUID()}`;
  receiptKeys.add(key);
  return `select public.ambassadors_revoke_agent_delegation('northline','maya',${literal(grant)},${literal(key)});`;
}

// Only rows identified by this process's random message/grant/user IDs are cleaned
// up. No reset, TRUNCATE, schema apply, role creation or credential RPC is used.
function cleanup() {
  if (!verified || !fixturesCreated) return;
  const messageIds = [...hashes].map(literal).join(',') || 'null';
  for (const id of sql<string[]>(`select coalesce(json_agg(distinct customer_agent_id),'[]'::json) from public.a2a_task_messages where message_id_hash in (${messageIds});`)) agentIds.add(id);
  const taskIds = sql<string[]>(`select coalesce(json_agg(distinct task_id),'[]'::json) from public.a2a_task_messages where message_id_hash in (${messageIds});`);
  const taskList = taskIds.map(literal).join(',') || 'null';
  const keys = [...receiptKeys, ...taskIds].map(literal).join(',') || 'null';
  sql(`begin;
    update public.customers set consented=${profileBefore.consented},budget_cents=${profileBefore.budget} where org_id='northline' and id='maya';
    delete from public.agent_messages where org_id='northline' and request_redacted->>'taskId' in (${taskList});
    delete from public.mutation_receipts where org_id='northline' and action in ('a2a_exchange','agent_delegation_revoke') and idempotency_key in (${keys});
    delete from public.a2a_task_snapshots where org_id='northline' and customer_id='maya' and task_id in (${taskList});
    delete from public.agent_delegations where id in (${[...grants].map(literal).join(',') || 'null'});
    update public.auth_bindings set enabled=true where auth_user_id=${literal(users[0])};
    commit;`);
  hashes.clear(); grants.clear(); receiptKeys.clear();
}

describe.skipIf(!database)('existing-grant binding on the exact isolated local database', () => {
  beforeAll(() => {
    const target = new URL(database!);
    if (target.protocol !== 'postgresql:' || target.hostname !== '127.0.0.1' || target.port !== '54329'
      || target.pathname !== `/${allowedDatabase}` || target.username !== 'neha' || target.password || target.search || target.hash) {
      throw new Error('Refusing an unexpected grant-binding database target.');
    }
    if (createHash('sha256').update(readFileSync('supabase/proposed_migrations/hosted_a2a_existing_grant_binding.sql')).digest('hex') !== candidateHash) {
      throw new Error('Reviewed candidate hash mismatch.');
    }
    const identity = JSON.parse(execFileSync(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1', '-c',
      "select json_build_object('database',current_database(),'address',host(inet_server_addr()),'port',inet_server_port());"], { encoding: 'utf8', stdio: ['pipe','pipe','pipe'] }));
    if (identity.database !== allowedDatabase || identity.address !== '127.0.0.1' || identity.port !== 54329) throw new Error('Connected database mismatch.');
    verified = true;
    const initial = state();
    if (Object.entries(initial).some(([key,count]) => key !== 'events' && count !== 0)) { verified = false; throw new Error('Expected no mutable fixture state; stopping without writes.'); }
    inventoryBefore = sql("select jsonb_agg(jsonb_build_array(id,qty) order by id) from public.inventory;");
    profileBefore = sql("select jsonb_build_object('consented',consented,'budget',budget_cents) from public.customers where org_id='northline' and id='maya';");
    sql(`insert into auth.users(id) values(${literal(users[0])}),(${literal(users[1])});`);
    fixturesCreated = true;
  });
  beforeEach(() => {
    if (!verified || !fixturesCreated) throw new Error('Database fixtures are not initialized.');
    eventsBefore = state().events; expectedEvents = 0;
    sql(`insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id) values
      (${literal(users[0])},'northline','maya','customer','maya'),(${literal(users[1])},'northline','jordan','customer','jordan') on conflict(auth_user_id) do nothing;`);
  });
  afterEach(async () => {
    await Promise.all([...sessions].map((active) => active.stop()));
    cleanup();
    if (verified && fixturesCreated) {
      expect(sql("select jsonb_agg(jsonb_build_array(id,qty) order by id) from public.inventory;")).toEqual(inventoryBefore);
      expect(state()).toMatchObject({ grants: 0, tasks: 0, journal: 0, orders: 0, events: eventsBefore + expectedEvents, exchanges: 0, receipts: 0 });
    }
  });
  afterAll(() => {
    if (!verified || !fixturesCreated) return;
    sql(`delete from public.customer_agents where id in (${[...agentIds].map(literal).join(',') || 'null'}) and not exists(select 1 from public.a2a_task_snapshots t where t.customer_agent_id=customer_agents.id);
      delete from auth.users where id in (${users.map(literal).join(',')});`);
    expect(Object.entries(state()).every(([key,count]) => key === 'events' || count === 0)).toBe(true);
  });

  it('denies a new claim whose grant expires while waiting for the customer lock', async () => {
    const grant = metadataGrant(2);
    const a = await session(); const b = await session();
    await a.run("begin; select pg_advisory_xact_lock(hashtextextended('northline:a2a-authority:maya',0));");
    const before = state();
    const pending = b.query(`set role service_role; ${claimStatement(grant, messageHash())}`);
    await waitBlocked(b, a); await waitExpired(grant); await a.run('commit;');
    expect(await pending).toEqual({ error: 'UNAUTHORIZED' });
    expect(state()).toEqual(before);
  });

  it('rechecks expiry after a task-row wait before a checkpoint transition', async () => {
    const op = operation(metadataGrant(2));
    const before = taskState(op); const counts = state();
    const a = await session(); const b = await session();
    await a.run(`begin; select to_jsonb(task_id) from public.a2a_task_snapshots where task_id=${literal(op.claim.task.id)} for update;`);
    const pending = b.query(`set role service_role; ${advanceStatement(op,'profile_loaded')}`);
    await waitBlocked(b, a); await waitExpired(op.grant); await a.run('commit;');
    expect(await pending).toEqual({ error: 'UNAUTHORIZED' });
    expect(taskState(op)).toEqual(before); expect(state()).toEqual(counts);
  });

  it('denies a call waiting behind a revocation without creating a journal or task', async () => {
    expectedEvents = 1;
    const grant = metadataGrant();
    const a = await session(); const b = await session();
    await a.run(`begin; set local role service_role; ${revokeStatement(grant)}`);
    const before = state();
    const pending = b.query(`set role service_role; ${claimStatement(grant,messageHash())}`);
    await waitBlocked(b,a); await a.run('commit;');
    expect(await pending).toEqual({ error: 'UNAUTHORIZED' });
    expect(state()).toMatchObject({ ...before, events: before.events + 1, receipts: before.receipts + 1 });
  });

  it('commits one authorized completion before a waiting revocation, then denies replay', async () => {
    expectedEvents = 3;
    const grant = metadataGrant(); const hash = messageHash();
    const a = await session(); const b = await session();
    const claimed = await a.run<Claim>(`begin; set local role service_role; ${claimStatement(grant,hash,'sync')}`);
    const op = { grant,hash,claim:claimed };
    const revoking = b.query(`set role service_role; ${revokeStatement(grant)}`);
    await waitBlocked(b,a);
    const profile = await a.run<Claim>(advanceStatement(op,'profile_loaded'));
    const completed = await a.run<Claim>(advanceStatement(op,'proposals_ready',profile));
    await a.run('commit;');
    expect((await revoking).error).toBeUndefined();
    expect(completed.task.status.state).toBe(3); expect(completed.version).toBe(2);
    const before = taskState(op);
    expect(() => service(claimStatement(grant,hash,'sync'))).toThrow('UNAUTHORIZED');
    expect(taskState(op)).toEqual(before);
    expect(telemetry(op)).toEqual({ journal:1,exchanges:1,requested:1,completed:1 });
    expect(state().orders).toBe(0);
  });

  it.each(['disable','delete'] as const)('denies after waiting for issuer %s and retains the immutable journal tombstone', async (action) => {
    const op = operation(); const before = taskState(op);
    const journal = () => sql(`select jsonb_build_object('grant',delegation_id,'fingerprint',request_fingerprint) from public.a2a_task_messages where message_id_hash=${literal(op.hash)};`);
    const provenance = journal();
    const a = await session(); const b = await session();
    await a.run(`begin; ${action === 'disable' ? 'update public.auth_bindings set enabled=false' : 'delete from public.auth_bindings'} where auth_user_id=${literal(users[0])};`);
    const pending = b.query(`set role service_role; ${loadStatement(op)}`);
    await waitBlocked(b,a); await a.run('commit;');
    expect(await pending).toEqual({ error:'UNAUTHORIZED' });
    expect(journal()).toEqual(provenance); expect(taskState(op)).toEqual(before);
    if (action === 'delete') expect(sql(`select to_jsonb(count(*)) from public.agent_delegations where id=${literal(op.grant)};`)).toBe(0);
  });

  it('fences a stale advance behind a winning cancel and keeps repeat cancel idempotent', async () => {
    const op = operation(); const a = await session(); const b = await session();
    const canceled = await a.run<{ status: { state:number } }>(`begin; set local role service_role; ${cancelStatement(op)}`);
    const advancing = b.query(`set role service_role; ${advanceStatement(op,'profile_loaded')}`);
    await waitBlocked(b,a); await a.run('commit;');
    expect(await advancing).toEqual({ error:'CONFLICT' }); expect(canceled.status.state).toBe(5);
    const before = taskState(op); expect(before).toMatchObject({ state:5,version:0,fence:op.claim.leaseFence+1,lease:false });
    expect(service(cancelStatement(op))).toEqual(canceled); expect(taskState(op)).toEqual(before);
    expect(telemetry(op)).toEqual({ journal:1,exchanges:0,requested:0,completed:0 });
  });

  it('rejects a waiting cancel after completion wins and records one exchange on replay', async () => {
    expectedEvents = 2;
    const op = operation(undefined,'sync');
    const profile = service<Claim>(advanceStatement(op,'profile_loaded'));
    const a = await session(); const b = await session();
    const completed = await a.run<Claim>(`begin; set local role service_role; ${advanceStatement(op,'proposals_ready',profile)}`);
    const canceling = b.query(`set role service_role; ${cancelStatement(op)}`);
    await waitBlocked(b,a); await a.run('commit;');
    expect(await canceling).toEqual({ error:'CONFLICT' }); expect(completed.task.status.state).toBe(3);
    const before = taskState(op);
    expect(service<Claim>(claimStatement(op.grant,op.hash,'sync')).claimState).toBe('replay');
    expect(taskState(op)).toEqual(before); expect(telemetry(op)).toEqual({ journal:1,exchanges:1,requested:1,completed:1 });
  });

  it.each(['sync','checkpointed'] as const)('rejects a new message taking over expired queued %s work', async (mode) => {
    const op = operation(metadataGrant(2),mode);
    const otherGrant = metadataGrant();
    await waitExpired(op.grant);
    const before = taskState(op); const counts = state();
    expect(sql(`select to_jsonb(lease_expires_at<=clock_timestamp()) from public.a2a_task_snapshots where task_id=${literal(op.claim.task.id)};`)).toBe(true);
    expect(() => service(claimStatement(otherGrant,messageHash(),mode,op.claim))).toThrow('CONFLICT');
    expect(taskState(op)).toEqual(before); expect(state()).toEqual(counts);
    expect(telemetry(op)).toEqual({ journal:1,exchanges:0,requested:0,completed:0 });
  });

  it('returns a stable terminal refusal for a new message without inserting another journal row', () => {
    const op = operation();
    const paused = service<Claim>(advanceStatement(op,'profile_loaded'));
    service(cancelStatement(op));
    const before = taskState(op); const counts = state();
    const terminal = service<Claim>(claimStatement(metadataGrant(),messageHash(),'checkpointed',paused));
    expect(terminal.claimState).toBe('terminal');
    expect(terminal.task.status.state).toBe(5);
    expect(taskState(op)).toEqual(before);
    expect(state()).toEqual({ ...counts,grants:counts.grants+1 });
  });

  it('scrubs completed and active tasks and fences execution after base consent withdrawal', () => {
    expectedEvents = 2;
    const completed = operation(undefined,'sync');
    const profile = service<Claim>(advanceStatement(completed,'profile_loaded'));
    service(advanceStatement(completed,'proposals_ready',profile));
    const active = operation();
    const originalFence = taskState(active).fence;
    sql("update public.customers set consented=false where org_id='northline' and id='maya';");
    expect(taskState(active)).toMatchObject({ state:5,step:'scrubbed',version:0,input:null,artifacts:[],lease:false,fence:originalFence+1 });
    expect(taskState(completed)).toMatchObject({ state:3,step:'scrubbed',version:2,input:null,artifacts:[],lease:false });
    for (const op of [active,completed]) {
      expect(() => service(loadStatement(op))).toThrow('UNAUTHORIZED');
      expect(() => service(claimStatement(op.grant,op.hash,op.claim.mode))).toThrow('UNAUTHORIZED');
      expect(sql(`select to_jsonb(bool_and(message_complete)) from public.a2a_task_messages where task_id=${literal(op.claim.task.id)};`)).toBe(true);
    }
    expect(telemetry(completed)).toEqual({ journal:1,exchanges:1,requested:1,completed:1 });
    expect(state().orders).toBe(0);
  });

  it('keeps all eight invoker functions service-only and rejects direct browser-role calls', () => {
    const permissions = sql<Array<{ invoker:boolean; anon:boolean; authenticated:boolean; service:boolean; public:boolean }>>(`select jsonb_agg(jsonb_build_object(
      'invoker',not p.prosecdef,'anon',has_function_privilege('anon',p.oid,'EXECUTE'),
      'authenticated',has_function_privilege('authenticated',p.oid,'EXECUTE'),'service',has_function_privilege('service_role',p.oid,'EXECUTE'),
      'public',exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')))
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in (
        'ambassadors_a2a_immutable_delegation','ambassadors_assert_a2a_delegation','ambassadors_a2a_check_with_delegation',
        'ambassadors_a2a_claim_with_delegation','ambassadors_a2a_advance_with_delegation','ambassadors_a2a_cancel_with_delegation',
        'ambassadors_a2a_load_with_delegation','ambassadors_a2a_list_with_delegation');`);
    expect(permissions).toHaveLength(8);
    for (const permission of permissions) expect(permission).toEqual({ invoker:true,anon:false,authenticated:false,service:true,public:false });
    for (const role of ['anon','authenticated']) {
      expect(() => sql(`set role ${role}; select public.ambassadors_a2a_load_with_delegation(${owner},null,'unknown-task');`)).toThrow('PERMISSION_DENIED');
    }
  });

});
