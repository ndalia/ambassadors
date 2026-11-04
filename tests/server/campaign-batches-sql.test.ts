import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const enabled = process.env.AMBASSADORS_CAMPAIGN_BATCH_EVALUATION === 'true';
const root = fileURLToPath(new URL('../../', import.meta.url));
const database = `ambassadors_campaign_batches_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value: unknown) => `${q(JSON.stringify(value))}::jsonb`;
const ids = (values: string[]) => `array[${values.map(q).join(',')}]::text[]`;

function fixture() {
  const temp = mkdtempSync(join(tmpdir(), 'ambassadors-campaign-batches-'));
  const emptyPassword = join(temp, 'empty-password');
  const emptyService = join(temp, 'empty-service');
  writeFileSync(emptyPassword, '', { mode: 0o600 });
  writeFileSync(emptyService, '', { mode: 0o600 });
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', NODE_ENV: 'test', PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username, PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: emptyPassword, PGSERVICEFILE: emptyService };
  const sql = (input: string, target = database, timeout = 60_000) => execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env: { ...env, PGDATABASE: target }, input, encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024, stdio: 'pipe' }).trim();
  const value = <T>(input: string): T => JSON.parse(sql(input));
  const rpc = <T>(name: string, args: string): T => value<T>(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
  const concurrentRpc = (name: string, args: string) => new Promise<any>((resolve, reject) => {
    const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; let timer: NodeJS.Timeout | undefined;
    child.stdout.on('data', chunk => { output += chunk; if (output.length > 2 * 1024 * 1024) child.kill('SIGKILL'); });
    child.stderr.on('data', () => undefined);
    child.on('error', reject);
    timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('close', code => {
      if (timer) clearTimeout(timer);
      if (code) {
        reject(new Error('campaign batch SQL child failed'));
        return;
      }
      try { resolve(JSON.parse(output.trim())); } catch (failure) { reject(failure); }
    });
    child.stdin.end(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
  });
  return { temp, sql, value, rpc, concurrentRpc };
}

describe.skipIf(!enabled)('synthetic campaign batch SQL durability', () => {
  it('admits bounded audience chunks, enforces manager approval, recovers leases, and preserves replay identity', async () => {
    const f = fixture(); let created = false;
    try {
      expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f');
      f.sql(`create database ${database};`, 'postgres'); created = true;
      f.sql('create schema auth;create table auth.users(id uuid primary key,email text);create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);create schema extensions;create extension pgcrypto with schema extensions;grant usage on schema extensions to service_role;grant execute on all functions in schema extensions to service_role;');
      for (const name of readdirSync(join(root, 'supabase', 'migrations')).filter(value => value.endsWith('.sql')).sort()) f.sql(`begin;${readFileSync(join(root, 'supabase', 'migrations', name), 'utf8')}\ncommit;`);
      f.sql("insert into public.organizations(id,name) values('northline','Synthetic campaign test');");
      f.sql("insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) select 'synthetic-customer-'||lpad(i::text,5,'0'),'northline','Synthetic Customer '||i,'new','M',10000,true from generate_series(1,202) as g(i) union all select * from (values ('synthetic-customer-cancel-1','northline','Synthetic Cancel 1','new','M',10000,true),('synthetic-customer-cancel-2','northline','Synthetic Cancel 2','new','M',10000,true)) as cancel(id,org_id,name,segment,size,budget_cents,consented);");
      const first = Array.from({ length: 100 }, (_, index) => `synthetic-customer-${String(index + 1).padStart(5, '0')}`);
      const second = Array.from({ length: 100 }, (_, index) => `synthetic-customer-${String(index + 101).padStart(5, '0')}`);
      const createdBatch = f.rpc<any>('ambassadors_campaign_batch_create', `'northline','operator_demo','Synthetic SQL','source-v1','Content for SQL rehearsal','campaign-sql-create-001'`);
      expect(createdBatch).toMatchObject({ state: 'draft', recipientCount: 0, version: 1 });
      expect(createdBatch.contentDigest).toBe(createHash('sha256').update('source-v1\x1fContent for SQL rehearsal').digest('hex'));
      const sameKeyOtherActor = f.rpc<any>('ambassadors_campaign_batch_create', `'northline','manager_demo','Same key other actor','source-v1','Separate response','campaign-sql-create-001'`);
      expect(sameKeyOtherActor.id).not.toBe(createdBatch.id);
      const appended = f.rpc<any>('ambassadors_campaign_batch_append', `'northline','operator_demo',${q(createdBatch.id)}::uuid,1,${ids(first)},'campaign-sql-append-001'`);
      expect(appended).toMatchObject({ recipientCount: 100, version: 2, state: 'draft' });
      const appendedAgain = f.rpc<any>('ambassadors_campaign_batch_append', `'northline','operator_demo',${q(createdBatch.id)}::uuid,2,${ids(second)},'campaign-sql-append-002'`);
      expect(appendedAgain).toMatchObject({ recipientCount: 200, version: 3 });
      const sameKeyBatch = f.rpc<any>('ambassadors_campaign_batch_create', `'northline','operator_demo','Same append key','source-v1','Same key rehearsal','campaign-sql-same-key-create'`);
      expect(() => f.rpc('ambassadors_campaign_batch_append', `'northline','operator_demo',${q(sameKeyBatch.id)}::uuid,1,${ids(['synthetic-customer-00201'])},'campaign-sql-append-001'`)).toThrow(/CONFLICT/);
      expect(() => f.rpc('ambassadors_campaign_batch_append', `'northline','operator_demo',${q(createdBatch.id)}::uuid,3,${ids(Array.from({ length: 101 }, (_, index) => `synthetic-customer-extra-${index}`))},'campaign-sql-append-too-large'`)).toThrow(/INVALID_INPUT/);
      const launched = f.rpc<any>('ambassadors_campaign_batch_launch', `'northline','manager_demo',${q(createdBatch.id)}::uuid,3,${q(createdBatch.contentDigest)},200,'campaign-sql-launch-001'`);
      expect(launched).toMatchObject({ state: 'queued', affectedRecipients: 200, version: 4 });
      expect(f.rpc<any>('ambassadors_campaign_batch_list', "'northline','operator_demo',20,null,null")).toMatchObject({ total: 3, hasMore: false });
      expect(f.rpc<any>('ambassadors_campaign_batch_recipients', `'northline','operator_demo',${q(createdBatch.id)}::uuid,50,null`)).toMatchObject({ total: 200, hasMore: true });
      expect(() => f.rpc('ambassadors_campaign_batch_append', `'northline','operator_demo',${q(createdBatch.id)}::uuid,3,${ids(['missing-customer'])},'campaign-sql-append-unknown'`)).toThrow(/(NOT_FOUND|CONFLICT)/);

      const ownerA = randomUUID(); const ownerB = randomUUID();
      const [claimA, claimB] = await Promise.all([
        f.concurrentRpc('ambassadors_campaign_batch_claim', `${q(ownerA)}::uuid,${q(createdBatch.id)}::uuid,120`),
        f.concurrentRpc('ambassadors_campaign_batch_claim', `${q(ownerB)}::uuid,${q(createdBatch.id)}::uuid,120`),
      ]);
      expect(claimA.recipient.id).not.toBe(claimB.recipient.id);
      expect([claimA.recipient.sequence, claimB.recipient.sequence].sort((a, b) => a - b)).toEqual([1, 2]);
      const accepted = f.rpc<any>('ambassadors_campaign_batch_settle', `${q(claimA.recipient.id)}::uuid,${q(ownerA)}::uuid,${claimA.fence},'accepted'`);
      expect(accepted.recipient.state).toBe('accepted');
      const failed = f.rpc<any>('ambassadors_campaign_batch_settle', `${q(claimB.recipient.id)}::uuid,${q(ownerB)}::uuid,${claimB.fence},'failed'`);
      expect(failed.recipient.state).toBe('failed');
      const replayed = f.rpc<any>('ambassadors_campaign_batch_replay', `'northline','manager_demo',${q(createdBatch.id)}::uuid,${failed.version},array[${q(claimB.recipient.id)}]::uuid[],'campaign-sql-replay-001'`);
      expect(replayed.affectedRecipients).toBe(1);
      expect(f.sql(`select state from ambassadors_local_campaign_batches.recipients where id=${q(claimB.recipient.id)}::uuid;`)).toBe('queued');
      f.sql(`update ambassadors_local_campaign_batches.recipients set next_attempt_at=clock_timestamp() where id=${q(claimB.recipient.id)}::uuid;`);
      const replacementOwner = randomUUID();
      const replacement = f.rpc<any>('ambassadors_campaign_batch_claim', `${q(replacementOwner)}::uuid,${q(createdBatch.id)}::uuid,120`);
      expect(replacement.recipient.id).toBe(claimB.recipient.id);
      f.sql(`update ambassadors_local_campaign_batches.recipients set lease_until=clock_timestamp()-interval '1 minute' where id=${q(replacement.recipient.id)}::uuid;`);
      expect(() => f.rpc('ambassadors_campaign_batch_claim', `${q(randomUUID())}::uuid,${q(createdBatch.id)}::uuid,120`)).not.toThrow();
      expect(f.sql(`select state from ambassadors_local_campaign_batches.recipients where id=${q(replacement.recipient.id)}::uuid;`)).toBe('needs_attention');
      expect(() => f.rpc('ambassadors_campaign_batch_replay', `'northline','manager_demo',${q(createdBatch.id)}::uuid,${f.rpc<any>('ambassadors_campaign_batch_get', `'northline','manager_demo',${q(createdBatch.id)}::uuid`).version},array[${q(replacement.recipient.id)}]::uuid[],'campaign-sql-replay-unknown'`)).toThrow(/CONFLICT/);

      const exhaust = f.rpc<any>('ambassadors_campaign_batch_create', `'northline','operator_demo','Retry ceiling SQL','source-v1','Retry ceiling rehearsal','campaign-sql-exhaust-create'`);
      f.rpc<any>('ambassadors_campaign_batch_append', `'northline','operator_demo',${q(exhaust.id)}::uuid,1,${ids(['synthetic-customer-00202'])},'campaign-sql-exhaust-append'`);
      const exhaustLaunch = f.rpc<any>('ambassadors_campaign_batch_launch', `'northline','manager_demo',${q(exhaust.id)}::uuid,2,${q(exhaust.contentDigest)},1,'campaign-sql-exhaust-launch'`);
      const exhaustOwner1 = randomUUID();
      const exhaustClaim1 = f.rpc<any>('ambassadors_campaign_batch_claim', `${q(exhaustOwner1)}::uuid,${q(exhaust.id)}::uuid,120`);
      f.rpc<any>('ambassadors_campaign_batch_settle', `${q(exhaustClaim1.recipient.id)}::uuid,${q(exhaustOwner1)}::uuid,${exhaustClaim1.fence},'failed'`);
      const exhaustReplay1 = f.rpc<any>('ambassadors_campaign_batch_replay', `'northline','manager_demo',${q(exhaust.id)}::uuid,${f.rpc<any>('ambassadors_campaign_batch_get', `'northline','manager_demo',${q(exhaust.id)}::uuid`).version},array[${q(exhaustClaim1.recipient.id)}]::uuid[],'campaign-sql-exhaust-replay-001'`);
      expect(exhaustReplay1.affectedRecipients).toBe(1);
      f.sql(`update ambassadors_local_campaign_batches.recipients set next_attempt_at=clock_timestamp() where id=${q(exhaustClaim1.recipient.id)}::uuid;`);
      const exhaustOwner2 = randomUUID();
      const exhaustClaim2 = f.rpc<any>('ambassadors_campaign_batch_claim', `${q(exhaustOwner2)}::uuid,${q(exhaust.id)}::uuid,120`);
      f.rpc<any>('ambassadors_campaign_batch_settle', `${q(exhaustClaim2.recipient.id)}::uuid,${q(exhaustOwner2)}::uuid,${exhaustClaim2.fence},'failed'`);
      expect(() => f.rpc('ambassadors_campaign_batch_replay', `'northline','manager_demo',${q(exhaust.id)}::uuid,${f.rpc<any>('ambassadors_campaign_batch_get', `'northline','manager_demo',${q(exhaust.id)}::uuid`).version},array[${q(exhaustClaim2.recipient.id)}]::uuid[],'campaign-sql-exhaust-replay-002'`)).toThrow(/CONFLICT/);

      const orderedFirst = f.rpc<any>('ambassadors_campaign_batch_create', `'northline','operator_demo','Customer order first','source-v1','Order first','campaign-sql-order-first-create'`);
      f.rpc<any>('ambassadors_campaign_batch_append', `'northline','operator_demo',${q(orderedFirst.id)}::uuid,1,${ids(['synthetic-customer-00201'])},'campaign-sql-order-first-append'`);
      f.rpc<any>('ambassadors_campaign_batch_launch', `'northline','manager_demo',${q(orderedFirst.id)}::uuid,2,${q(orderedFirst.contentDigest)},1,'campaign-sql-order-first-launch'`);
      const orderedSecond = f.rpc<any>('ambassadors_campaign_batch_create', `'northline','operator_demo','Customer order second','source-v1','Order second','campaign-sql-order-second-create'`);
      f.rpc<any>('ambassadors_campaign_batch_append', `'northline','operator_demo',${q(orderedSecond.id)}::uuid,1,${ids(['synthetic-customer-00201'])},'campaign-sql-order-second-append'`);
      f.rpc<any>('ambassadors_campaign_batch_launch', `'northline','manager_demo',${q(orderedSecond.id)}::uuid,2,${q(orderedSecond.contentDigest)},1,'campaign-sql-order-second-launch'`);
      expect(f.rpc<any>('ambassadors_campaign_batch_claim', `${q(randomUUID())}::uuid,${q(orderedSecond.id)}::uuid,120`)).toBeNull();
      const orderedOwner = randomUUID();
      const orderedFirstClaim = f.rpc<any>('ambassadors_campaign_batch_claim', `${q(orderedOwner)}::uuid,${q(orderedFirst.id)}::uuid,120`);
      f.rpc<any>('ambassadors_campaign_batch_settle', `${q(orderedFirstClaim.recipient.id)}::uuid,${q(orderedOwner)}::uuid,${orderedFirstClaim.fence},'accepted'`);
      const orderedSecondOwner = randomUUID();
      const orderedSecondClaim = f.rpc<any>('ambassadors_campaign_batch_claim', `${q(orderedSecondOwner)}::uuid,${q(orderedSecond.id)}::uuid,120`);
      expect(orderedSecondClaim.recipient.customerId).toBe('synthetic-customer-00201');
      f.rpc<any>('ambassadors_campaign_batch_settle', `${q(orderedSecondClaim.recipient.id)}::uuid,${q(orderedSecondOwner)}::uuid,${orderedSecondClaim.fence},'accepted'`);

      const cancel = f.rpc<any>('ambassadors_campaign_batch_create', `'northline','manager_demo','Cancel SQL','source-v1','Cancel rehearsal','campaign-sql-cancel-create'`);
      const cancelAppend = f.rpc<any>('ambassadors_campaign_batch_append', `'northline','manager_demo',${q(cancel.id)}::uuid,1,${ids(['synthetic-customer-cancel-1','synthetic-customer-cancel-2'])},'campaign-sql-cancel-append'`);
      const cancelLaunch = f.rpc<any>('ambassadors_campaign_batch_launch', `'northline','manager_demo',${q(cancel.id)}::uuid,2,${q(cancel.contentDigest)},2,'campaign-sql-cancel-launch'`);
      const cancelled = f.rpc<any>('ambassadors_campaign_batch_cancel', `'northline','manager_demo',${q(cancel.id)}::uuid,${cancelLaunch.version},'campaign-sql-cancel-action'`);
      expect(cancelled).toMatchObject({ state: 'cancelled', affectedRecipients: 2 });
      expect(cancelAppend.recipientCount).toBe(2);

      const race = f.rpc<any>('ambassadors_campaign_batch_create', `'northline','manager_demo','Cancel race SQL','source-v1','Cancel race rehearsal','campaign-sql-race-create'`);
      f.rpc<any>('ambassadors_campaign_batch_append', `'northline','manager_demo',${q(race.id)}::uuid,1,${ids(['synthetic-customer-00201','synthetic-customer-00202'])},'campaign-sql-race-append'`);
      const raceLaunch = f.rpc<any>('ambassadors_campaign_batch_launch', `'northline','manager_demo',${q(race.id)}::uuid,2,${q(race.contentDigest)},2,'campaign-sql-race-launch'`);
      const raceOwner = randomUUID();
      const [raceClaim, raceCancel] = await Promise.all([
        f.concurrentRpc('ambassadors_campaign_batch_claim', `${q(raceOwner)}::uuid,${q(race.id)}::uuid,120`),
        f.concurrentRpc('ambassadors_campaign_batch_cancel', `'northline','manager_demo',${q(race.id)}::uuid,${raceLaunch.version},'campaign-sql-race-cancel'`),
      ]);
      expect(raceCancel.affectedRecipients).toBeGreaterThanOrEqual(1);
      if (raceClaim) f.rpc<any>('ambassadors_campaign_batch_settle', `${q(raceClaim.recipient.id)}::uuid,${q(raceOwner)}::uuid,${raceClaim.fence},'accepted'`);
      const raceDetail = f.rpc<any>('ambassadors_campaign_batch_get', `'northline','manager_demo',${q(race.id)}::uuid`);
      expect(['cancelled','completed']).toContain(raceDetail.state);
      expect(f.sql(`select count(*) from ambassadors_local_campaign_batches.recipients where batch_id=${q(race.id)}::uuid and state in ('queued','running');`)).toBe('0');

      const tickRace = f.rpc<any>('ambassadors_campaign_batch_create', `'northline','manager_demo','Tick race SQL','source-v1','Tick race rehearsal','campaign-sql-tick-race-create'`);
      f.rpc<any>('ambassadors_campaign_batch_append', `'northline','manager_demo',${q(tickRace.id)}::uuid,1,${ids(['synthetic-customer-00201'])},'campaign-sql-tick-race-append'`);
      const tickLaunch = f.rpc<any>('ambassadors_campaign_batch_launch', `'northline','manager_demo',${q(tickRace.id)}::uuid,2,${q(tickRace.contentDigest)},1,'campaign-sql-tick-race-launch'`);
      const tickOwner = randomUUID();
      const [workerClaim, tickResult] = await Promise.all([
        f.concurrentRpc('ambassadors_campaign_batch_claim', `${q(tickOwner)}::uuid,${q(tickRace.id)}::uuid,120`),
        f.concurrentRpc('ambassadors_campaign_batch_tick', `'northline','manager_demo',${q(tickRace.id)}::uuid,${tickLaunch.version},'campaign-sql-tick-race-action'`),
      ]);
      expect(tickResult.batchId).toBe(tickRace.id);
      if (workerClaim) f.rpc<any>('ambassadors_campaign_batch_settle', `${q(workerClaim.recipient.id)}::uuid,${q(tickOwner)}::uuid,${workerClaim.fence},'accepted'`);
      expect(f.rpc<any>('ambassadors_campaign_batch_get', `'northline','manager_demo',${q(tickRace.id)}::uuid`).state).toBe('completed');
    } finally {
      if (created) f.sql(`drop database ${database};`, 'postgres');
      rmSync(f.temp, { recursive: true, force: true });
    }
  }, 120_000);

  it('rehearses 10,000-recipient admission and fake drain without duplicate accepted receipts', async () => {
    const f = fixture(); let created = false;
    const startedAt = Date.now();
    try {
      expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f');
      f.sql(`create database ${database};`, 'postgres'); created = true;
      f.sql('create schema auth;create table auth.users(id uuid primary key,email text);create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);create schema extensions;create extension pgcrypto with schema extensions;grant usage on schema extensions to service_role;grant execute on all functions in schema extensions to service_role;');
      for (const name of readdirSync(join(root, 'supabase', 'migrations')).filter(value => value.endsWith('.sql')).sort()) f.sql(`begin;${readFileSync(join(root, 'supabase', 'migrations', name), 'utf8')}\ncommit;`);
      f.sql("insert into public.organizations(id,name) values('northline','Synthetic campaign 10k test');");
      f.sql("insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) select 'synthetic-10k-'||lpad(i::text,5,'0'),'northline','Synthetic 10k Customer '||i,'new','M',10000,true from generate_series(1,10000) as g(i);");
      expect(f.sql('select max_per_second from ambassadors_local_campaign_batches.config where id;')).toBe('1000');
      const batch = f.rpc<any>('ambassadors_campaign_batch_create', `'northline','operator_demo','Synthetic 10k','source-10k-v1','10k synthetic offer','campaign-10k-create-001'`);
      const allIds = Array.from({ length: 10000 }, (_, index) => `synthetic-10k-${String(index + 1).padStart(5, '0')}`);
      for (let chunk = 0; chunk < 100; chunk += 1) {
        const response = f.rpc<any>('ambassadors_campaign_batch_append', `'northline','operator_demo',${q(batch.id)}::uuid,${chunk + 1},${ids(allIds.slice(chunk * 100, (chunk + 1) * 100))},${q(`campaign-10k-append-${String(chunk + 1).padStart(3, '0')}`)}`);
        expect(response.recipientCount).toBe((chunk + 1) * 100);
      }
      const launch = f.rpc<any>('ambassadors_campaign_batch_launch', `'northline','manager_demo',${q(batch.id)}::uuid,101,${q(batch.contentDigest)},10000,'campaign-10k-launch-001'`);
      expect(launch).toMatchObject({ state: 'queued', affectedRecipients: 10000, version: 102 });
      f.sql(`do $$
        declare claim jsonb; worker uuid;
        begin
          loop
            worker:=gen_random_uuid();
            claim:=public.ambassadors_campaign_batch_claim(worker,${q(batch.id)}::uuid,120);
            if claim is null then
              exit when not exists(select 1 from ambassadors_local_campaign_batches.recipients where batch_id=${q(batch.id)}::uuid and state='queued');
              perform pg_sleep(0.002);
              continue;
            end if;
            perform public.ambassadors_campaign_batch_settle((claim->'recipient'->>'id')::uuid,worker,(claim->>'fence')::bigint,'accepted');
          end loop;
        end $$;`, database, 180_000);
      const detail = f.rpc<any>('ambassadors_campaign_batch_get', `'northline','manager_demo',${q(batch.id)}::uuid`);
      expect(detail).toMatchObject({ state: 'completed', recipientCount: 10000, completedCount: 10000, queuedCount: 0, runningCount: 0, failedCount: 0, attentionCount: 0 });
      expect(f.sql(`select count(*)=10000 and count(distinct customer_id)=10000 and count(distinct provider_receipt_id)=10000 from ambassadors_local_campaign_batches.recipients where batch_id=${q(batch.id)}::uuid and state='accepted';`)).toBe('t');
      const replayedLaunch = f.rpc<any>('ambassadors_campaign_batch_launch', `'northline','manager_demo',${q(batch.id)}::uuid,101,${q(batch.contentDigest)},10000,'campaign-10k-launch-001'`);
      expect(replayedLaunch).toEqual(launch);
      expect(f.sql(`select count(*) from ambassadors_local_campaign_batches.recipients where batch_id=${q(batch.id)}::uuid;`)).toBe('10000');
      const queueAgeSeconds = Number(f.sql(`select coalesce(ceil(extract(epoch from(clock_timestamp()-min(created_at)))),0)::int from ambassadors_local_campaign_batches.recipients where batch_id=${q(batch.id)}::uuid;`));
      const drainMs = Date.now() - startedAt;
      expect(Number.isFinite(queueAgeSeconds)).toBe(true);
      expect(drainMs).toBeLessThan(120_000);
      console.info(`[campaign-batch-10k] drainMs=${drainMs} maxQueueAgeSeconds=${queueAgeSeconds}`);
    } finally {
      if (created) {
        f.sql(`select pg_terminate_backend(pid) from pg_stat_activity where datname=${q(database)} and pid<>pg_backend_pid();`, 'postgres');
        f.sql(`drop database ${database};`, 'postgres');
      }
      rmSync(f.temp, { recursive: true, force: true });
    }
  }, 180_000);
});
