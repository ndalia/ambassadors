import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { LocalCoordinatorBackend, LocalCoordinatorGuard, LocalCoordinatorQueueReport, LocalCoordinatorSafeCode, LocalCoordinatorScope, LocalSyncWork } from '../../../src/server/protocols/a2a/local-coordinator-fixture';
import { LocalCommitUncertainError, LocalCoordinatorGuardError } from '../../../src/server/protocols/a2a/local-coordinator-fixture';
import type { A2ACheckpointClaim } from '../../../src/server/protocols/a2a/checkpoint-context';

const DATABASE_ENV = 'AMBASSADORS_A2A_SCHEDULER_TEST_DATABASE_URL';
const ALLOWED_DATABASE = 'ambassadors_a2a_scheduler_test';
const ALLOWED_CUSTOMERS = new Set(['maya', 'jordan', 'priya']);
const REQUEST = {
  intent: 'recommend_and_prepare_cart' as const,
  budgetCents: 15_000,
  preferredStyles: ['minimal'],
};

type CoordinatorJob = {
  jobId: string;
  authorityId: string;
  customerId: string;
  taskId: string;
  contextId: string;
  messageIdHash: string;
  deadlineAtMs: number;
};

type CanonicalTaskState = {
  taskId: string;
  status: number;
  version: number;
  checkpointStep: string;
};

type CoordinatorJobState = {
  jobId: string;
  state: string;
  attempt: number;
  dueAtMs: number;
  deadlineAtMs: number;
  queueRevision: number;
  leaseFence: number;
  taskStatus: number | string;
  checkpointStep: string;
  version: number;
  leaseActive: boolean;
  authorityActive: boolean;
  messageCount: number;
  a2aRequested: number;
  a2aCompleted: number;
  a2aExchanges: number;
};

type CoordinatorEvent = {
  eventType: string;
  safeCode: string | null;
  queueRevision: number;
  attempt: number;
  taskVersion: number | null;
  leaseFence: number | null;
};

type PsqlConfig = { executable: string; databaseUrl: string };

const SAFE_SQL_CODES = new Set([
  'INVALID_INPUT', 'UNAUTHORIZED', 'NOT_FOUND', 'CONFLICT', 'FENCED', 'DEADLINE_EXCEEDED',
  'UNSUPPORTED_JOB', 'PROFILE_CONSENT_REVOKED', 'AUTHORITY_REVOKED', 'GUARD_READY',
  'GUARD_NOT_DUE', 'GUARD_BUSY', 'GUARD_CANCELED', 'GUARD_TERMINAL',
  'GUARD_AUTHORITY_REVOKED', 'GUARD_PROFILE_CONSENT_REVOKED', 'GUARD_FENCED', 'GUARD_EXPIRED',
]);

function assertLocalTestGate(): PsqlConfig {
  if (process.env.NODE_ENV !== 'test'
    || process.env.AMBASSADORS_LOCAL_COORDINATOR_ENABLED !== 'true') {
    throw new Error('LOCAL_COORDINATOR_TEST_GUARD');
  }

  const databaseUrl = process.env[DATABASE_ENV];
  if (!databaseUrl) throw new Error('LOCAL_COORDINATOR_TEST_GUARD');

  let target: URL;
  try {
    target = new URL(databaseUrl);
  } catch {
    throw new Error('LOCAL_COORDINATOR_TEST_GUARD');
  }
  if (!['postgres:', 'postgresql:'].includes(target.protocol)
    || target.hostname !== '127.0.0.1'
    || target.port !== '54329'
    || target.pathname !== `/${ALLOWED_DATABASE}`
    || target.username !== 'neha'
    || target.password !== ''
    || target.search !== ''
    || target.hash !== '') {
    throw new Error('LOCAL_COORDINATOR_TEST_GUARD');
  }

  return { executable: process.env.AMBASSADORS_PSQL || 'psql', databaseUrl };
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function jsonLiteral(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  return `${sqlLiteral(json)}::jsonb`;
}

function nullableText(value: string | null): string {
  return value === null ? 'null' : sqlLiteral(value);
}

function nullableNumber(value: number | null): string {
  return value === null ? 'null' : String(value);
}

function assertCustomer(customerId: string): void {
  if (!ALLOWED_CUSTOMERS.has(customerId)) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
}

function assertTimestamp(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
}

function assertScope(scope: LocalCoordinatorScope): void {
  if (scope.orgId !== 'northline' || scope.fixtureAuthority !== 'local_test_only') {
    throw new LocalCoordinatorGuardError('fenced');
  }
  assertCustomer(scope.customerId);
}

function safeDatabaseError(stderr: string): Error {
  const match = stderr.match(/ERROR:\s+([A-Z][A-Z0-9_]*)/);
  const code = match?.[1];
  if (!code || !SAFE_SQL_CODES.has(code)) return new Error('LOCAL_COORDINATOR_DATABASE_ERROR');

  const guard = guardForCode(code);
  return guard ? new LocalCoordinatorGuardError(guard) : new Error(`LOCAL_COORDINATOR_${code}`);
}

function guardForCode(code: string): LocalCoordinatorGuard | undefined {
  switch (code) {
    case 'GUARD_NOT_DUE': return 'not_due';
    case 'GUARD_BUSY': return 'busy';
    case 'GUARD_CANCELED': return 'canceled';
    case 'GUARD_TERMINAL': return 'terminal';
    case 'GUARD_AUTHORITY_REVOKED':
    case 'AUTHORITY_REVOKED': return 'authority_revoked';
    case 'GUARD_PROFILE_CONSENT_REVOKED':
    case 'PROFILE_CONSENT_REVOKED': return 'profile_consent_revoked';
    case 'GUARD_EXPIRED':
    case 'DEADLINE_EXCEEDED': return 'expired';
    case 'UNAUTHORIZED':
    case 'NOT_FOUND':
    case 'CONFLICT':
    case 'FENCED':
    case 'UNSUPPORTED_JOB':
    case 'GUARD_FENCED': return 'fenced';
    default: return undefined;
  }
}

function parseOutput<T>(stdout: string): T {
  const output = stdout.trim();
  if (!output) return undefined as T;
  if (output === 't') return true as T;
  if (output === 'f') return false as T;
  try {
    return JSON.parse(output) as T;
  } catch {
    return output as T;
  }
}

function runPsql(config: PsqlConfig, statement: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? '',
      LANG: 'C',
      LC_ALL: 'C',
      NODE_ENV: 'test',
      PGCONNECT_TIMEOUT: '5',
      PGPASSFILE: '/dev/null',
      PGSERVICEFILE: '/dev/null',
    };
    const child = spawn(config.executable, [
      '-X', '-qAt', '-w', '-d', config.databaseUrl, '-v', 'ON_ERROR_STOP=1',
    ], {
      stdio: 'pipe',
      env,
    });
    let timeout: ReturnType<typeof setTimeout>;
    const failUnavailable = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.kill('SIGKILL');
      reject(new Error('LOCAL_COORDINATOR_DATABASE_UNAVAILABLE'));
    };
    timeout = setTimeout(failUnavailable, 30_000);
    timeout.unref();

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (stdout.length < 1_000_000) stdout += chunk.slice(0, 1_000_000 - stdout.length);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderr.length < 16_000) stderr += chunk.slice(0, 16_000 - stderr.length);
    });
    child.on('error', failUnavailable);
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (code !== 0) {
        reject(safeDatabaseError(stderr));
        return;
      }
      resolve(stdout);
    });
    child.stdin.on('error', failUnavailable);
    try {
      child.stdin.end(statement);
    } catch {
      failUnavailable();
    }
  });
}

async function runProtectedSql<T>(statement: string): Promise<T> {
  const config = assertLocalTestGate();
  const output = await runPsql(config, `set role service_role;\nselect a2a_test_support.assert_local_database();\n${statement}`);
  return parseOutput<T>(output);
}

function messageIdHash(): string {
  return randomBytes(32).toString('hex');
}

function reconcileResult(value: unknown): LocalSyncWork {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('LOCAL_COORDINATOR_DATABASE_ERROR');
  }
  const record = value as Record<string, unknown>;
  if ('guard' in record) {
    const guard = record.guard;
    const allowed: LocalCoordinatorGuard[] = [
      'ready', 'not_due', 'busy', 'canceled', 'terminal', 'authority_revoked',
      'profile_consent_revoked', 'fenced', 'expired',
    ];
    if (typeof guard !== 'string' || !allowed.includes(guard as LocalCoordinatorGuard)) {
      throw new Error('LOCAL_COORDINATOR_DATABASE_ERROR');
    }
    throw new LocalCoordinatorGuardError(guard as LocalCoordinatorGuard);
  }
  if (!record.claim || typeof record.claim !== 'object' || !('jobId' in record)) {
    throw new Error('LOCAL_COORDINATOR_DATABASE_ERROR');
  }
  return value as LocalSyncWork;
}

export async function prepareA2ALocalCoordinatorTestDatabase(): Promise<void> {
  const config = assertLocalTestGate();
  const currentDatabase = parseOutput<string>(await runPsql(config, 'select current_database();'));
  if (currentDatabase !== ALLOWED_DATABASE) throw new Error('LOCAL_COORDINATOR_TEST_GUARD');
  const fixturePath = fileURLToPath(new URL('../fixtures/a2a-local-coordinator.sql', import.meta.url));
  const fixtureSql = readFileSync(fixturePath, 'utf8');
  await runPsql(config, fixtureSql);
}

export async function clearA2ALocalCoordinatorFixtures(): Promise<void> {
  await runProtectedSql('select a2a_test_support.clear_fixtures();');
}

export async function createAuthorityFixture(customerId: string, expiresAtMs: number): Promise<string> {
  assertCustomer(customerId);
  assertTimestamp(expiresAtMs);
  const value = await runProtectedSql<string>(`select a2a_test_support.create_authority(
    ${sqlLiteral(customerId)}, to_timestamp(${expiresAtMs}::double precision / 1000)
  );`);
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(value)) {
    throw new Error('LOCAL_COORDINATOR_DATABASE_ERROR');
  }
  return value;
}

export async function enqueueFixtureJob(input: {
  authorityId: string;
  customerId: string;
  dueAtMs: number;
  deadlineAtMs: number;
  leaseDurationMs?: number;
  checkpointStep?: 'queued' | 'profile_loaded';
}): Promise<CoordinatorJob> {
  assertCustomer(input.customerId);
  assertTimestamp(input.dueAtMs);
  assertTimestamp(input.deadlineAtMs);
  if (!/^[0-9a-f-]{36}$/i.test(input.authorityId)) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  const leaseDurationMs = input.leaseDurationMs ?? 30000;
  if (!Number.isSafeInteger(leaseDurationMs) || leaseDurationMs < 10_000 || leaseDurationMs > 60_000
    || leaseDurationMs % 1000 !== 0) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  const checkpointStep = input.checkpointStep ?? 'queued';
  if (checkpointStep !== 'queued' && checkpointStep !== 'profile_loaded') {
    throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  }
  const hash = messageIdHash();
  const value = await runProtectedSql<CoordinatorJob>(`select a2a_test_support.enqueue_job(
    ${sqlLiteral(input.authorityId)}::uuid,
    ${sqlLiteral(input.customerId)},
    ${sqlLiteral(hash)},
    ${jsonLiteral(REQUEST)},
    ${input.dueAtMs}::bigint,
    ${input.deadlineAtMs}::bigint,
    ${leaseDurationMs},
    ${sqlLiteral(checkpointStep)}
  );`);
  if (!value || typeof value.jobId !== 'string' || typeof value.taskId !== 'string') {
    throw new Error('LOCAL_COORDINATOR_DATABASE_ERROR');
  }
  return value;
}

export async function createCheckpointedUnenrolledTask(customerId: string): Promise<{ taskId: string; contextId: string }> {
  assertCustomer(customerId);
  const hash = messageIdHash();
  const value = await runProtectedSql<{ taskId: string; contextId: string }>(`begin;
with claim as materialized (
  select public.ambassadors_a2a_checkpoint_claim(
    'northline', ${sqlLiteral(customerId)}, 'personal_agent_demo', ${sqlLiteral(hash)},
    'checkpointed', ${jsonLiteral(REQUEST)}, null, null, null, 30
  ) as value
), advanced as (
  select public.ambassadors_a2a_checkpoint_advance(
    'northline', ${sqlLiteral(customerId)}, 'personal_agent_demo',
    claim.value->>'messageIdHash', claim.value #>> '{task,id}',
    (claim.value->>'version')::bigint, claim.value->>'leaseToken',
    (claim.value->>'leaseFence')::bigint, 'profile_loaded', null
  ) as value
  from claim
  where claim.value->>'claimState' = 'claimed'
)
select jsonb_build_object(
  'taskId', advanced.value #>> '{task,id}',
  'contextId', advanced.value #>> '{task,contextId}'
) from advanced;
commit;`);
  if (!value || typeof value.taskId !== 'string' || typeof value.contextId !== 'string') {
    throw new Error('LOCAL_COORDINATOR_DATABASE_ERROR');
  }
  return value;
}

export async function readCanonicalTaskState(customerId: string, taskId: string): Promise<CanonicalTaskState | null> {
  assertCustomer(customerId);
  if (!taskId || taskId.length > 200) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  const state = await runProtectedSql<CanonicalTaskState | null>(`select coalesce((
    select jsonb_build_object(
      'taskId', t.task_id,
      'status', t.status_state,
      'version', t.version,
      'checkpointStep', t.checkpoint_step
    )
    from public.a2a_task_snapshots t
    where t.org_id = 'northline' and t.customer_id = ${sqlLiteral(customerId)}
      and t.task_id = ${sqlLiteral(taskId)}
  ), 'null'::jsonb);`);
  return state;
}

export async function claimCanonicalOutsideQueueForTest(jobId: string): Promise<A2ACheckpointClaim> {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  const value = await runProtectedSql<A2ACheckpointClaim>(`begin;
select pg_advisory_xact_lock(hashtextextended(
  j.org_id || ':a2a-message:' || j.customer_id || ':' || j.message_id_hash, 0
))
from a2a_test_support.coordinator_jobs j
where j.id = ${sqlLiteral(jobId)}::uuid and j.org_id = 'northline'
  and j.mode = 'sync' and j.state = 'leased';
do $local_coordinator_expire$
declare
  v_updated integer;
begin
  update public.a2a_task_snapshots t set
    lease_expires_at = clock_timestamp() - interval '1 millisecond',
    updated_at = clock_timestamp()
  from a2a_test_support.coordinator_jobs j
  join public.a2a_task_messages m on m.org_id = j.org_id
    and m.customer_agent_id = j.customer_agent_id and m.task_id = j.task_id
    and m.message_id_hash = j.message_id_hash
  where j.id = ${sqlLiteral(jobId)}::uuid and j.org_id = 'northline'
    and j.mode = 'sync' and j.state = 'leased' and j.attempt > 0
    and m.request_mode = 'sync' and not m.message_complete
    and m.request_task_id is null and m.request_context_id is null and m.expected_version is null
    and t.org_id = j.org_id and t.customer_agent_id = j.customer_agent_id and t.task_id = j.task_id
    and t.job_mode = 'sync' and t.checkpoint_step in ('queued','profile_loaded')
    and t.status_state not in (3,4,5,7,8) and t.job_input is not null
    and t.lease_message_id_hash = j.message_id_hash and t.lease_fence = j.lease_fence
    and t.lease_expires_at > clock_timestamp();
  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception using message = 'FENCED', detail = 'The local canonical lease is no longer current.';
  end if;
end
$local_coordinator_expire$;
select public.ambassadors_a2a_checkpoint_claim(
  j.org_id, j.customer_id, 'personal_agent_demo', j.message_id_hash, 'sync',
  t.job_input || jsonb_build_object('intent','recommend_and_prepare_cart'),
  null, null, null, j.lease_duration_ms / 1000
)
from a2a_test_support.coordinator_jobs j
join public.a2a_task_snapshots t on t.org_id = j.org_id
  and t.customer_agent_id = j.customer_agent_id and t.task_id = j.task_id
join public.a2a_task_messages m on m.org_id = j.org_id
  and m.customer_agent_id = j.customer_agent_id and m.task_id = j.task_id
  and m.message_id_hash = j.message_id_hash
where j.id = ${sqlLiteral(jobId)}::uuid and j.org_id = 'northline'
  and j.mode = 'sync' and j.state = 'leased'
  and m.request_mode = 'sync' and not m.message_complete
  and m.request_task_id is null and m.request_context_id is null and m.expected_version is null
  and t.job_mode = 'sync' and t.checkpoint_step in ('queued','profile_loaded')
  and t.lease_message_id_hash = j.message_id_hash and t.lease_fence = j.lease_fence
  and t.lease_expires_at <= clock_timestamp();
commit;`);
  if (!value || value.claimState !== 'claimed' || value.mode !== 'sync'
    || value.messageComplete || !value.leaseToken || !value.task?.id
    || !value.task.contextId || !value.messageIdHash) {
    throw new Error('LOCAL_COORDINATOR_DATABASE_ERROR');
  }
  return value;
}

export async function advanceCanonicalOutsideQueueForTest(
  jobId: string,
  claim: A2ACheckpointClaim,
): Promise<A2ACheckpointClaim> {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)
    || claim.mode !== 'sync'
    || claim.claimState !== 'claimed'
    || claim.messageComplete
    || claim.checkpointStep !== 'queued'
    || !Number.isSafeInteger(claim.version) || claim.version < 0
    || !Number.isSafeInteger(claim.leaseFence) || claim.leaseFence < 1
    || typeof claim.leaseToken !== 'string' || !/^[0-9a-f-]{32,64}$/i.test(claim.leaseToken)
    || !/^[0-9a-f]{64}$/.test(claim.messageIdHash)
    || !claim.task?.id || claim.task.id.length > 200
    || !claim.task.contextId || claim.task.contextId.length > 200) {
    throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  }
  const value = await runProtectedSql<A2ACheckpointClaim>(`with enrolled as materialized (
  select j.org_id, j.customer_id, j.task_id, j.message_id_hash
  from a2a_test_support.coordinator_jobs j
  join public.a2a_task_snapshots t on t.org_id = j.org_id
    and t.customer_agent_id = j.customer_agent_id and t.task_id = j.task_id
  join public.a2a_task_messages m on m.org_id = j.org_id
    and m.customer_agent_id = j.customer_agent_id and m.task_id = j.task_id
    and m.message_id_hash = j.message_id_hash
  where j.id = ${sqlLiteral(jobId)}::uuid and j.org_id = 'northline'
    and j.mode = 'sync' and j.state = 'leased'
    and j.task_id = ${sqlLiteral(claim.task.id)}
    and j.context_id = ${sqlLiteral(claim.task.contextId)}
    and j.message_id_hash = ${sqlLiteral(claim.messageIdHash)}
    and t.job_mode = 'sync' and t.checkpoint_step = 'queued' and t.status_state = 2
    and t.version = ${claim.version} and t.lease_fence = ${claim.leaseFence}
    and t.lease_message_id_hash = j.message_id_hash
    and t.lease_token_hash = encode(pg_catalog.sha256(pg_catalog.convert_to(${sqlLiteral(claim.leaseToken)},'UTF8')),'hex')
    and t.lease_expires_at > clock_timestamp()
    and m.request_mode = 'sync' and not m.message_complete
)
select public.ambassadors_a2a_checkpoint_advance(
  e.org_id, e.customer_id, 'personal_agent_demo', e.message_id_hash, e.task_id,
  ${claim.version}::bigint, ${sqlLiteral(claim.leaseToken)}, ${claim.leaseFence}::bigint,
  'profile_loaded', null
)
from enrolled e;`);
  if (!value || value.claimState !== 'claimed' || value.mode !== 'sync'
    || value.checkpointStep !== 'profile_loaded' || value.version !== claim.version + 1
    || value.leaseFence !== claim.leaseFence || value.messageIdHash !== claim.messageIdHash) {
    throw new Error('LOCAL_COORDINATOR_DATABASE_ERROR');
  }
  return value;
}

export async function revokeAuthorityFixture(authorityId: string, nowMs: number): Promise<void> {
  assertTimestamp(nowMs);
  if (!/^[0-9a-f-]{36}$/i.test(authorityId)) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  await runProtectedSql(`select a2a_test_support.revoke_authority(${sqlLiteral(authorityId)}::uuid);`);
}

export async function setCustomerProfileConsent(customerId: string, consented: boolean): Promise<void> {
  assertCustomer(customerId);
  if (typeof consented !== 'boolean') throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  await runProtectedSql(`select a2a_test_support.set_customer_consent(${sqlLiteral(customerId)}, ${consented});`);
}

export async function cancelCanonicalTask(jobId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  await runProtectedSql(`select a2a_test_support.cancel_job(${sqlLiteral(jobId)}::uuid);`);
}

export async function readCoordinatorJob(jobId: string): Promise<CoordinatorJobState | null> {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  return await runProtectedSql<CoordinatorJobState | null>(`select coalesce(
    a2a_test_support.read_job(${sqlLiteral(jobId)}::uuid), 'null'::jsonb
  );`);
}

export async function readCoordinatorEvents(jobId: string): Promise<CoordinatorEvent[]> {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  const events = await runProtectedSql<Array<Record<string, unknown>>>(
    `select a2a_test_support.read_events(${sqlLiteral(jobId)}::uuid);`,
  );
  return (events ?? []).map((event) => ({
    eventType: String(event.eventType),
    safeCode: typeof event.safeCode === 'string' ? event.safeCode : null,
    queueRevision: Number(event.queueRevision),
    attempt: Number(event.attempt),
    taskVersion: typeof event.taskVersion === 'number' ? event.taskVersion : null,
    leaseFence: typeof event.leaseFence === 'number' ? event.leaseFence : null,
  }));
}

export async function renewalCount(jobId: string): Promise<number> {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
  return await runProtectedSql<number>(`select a2a_test_support.renewal_count(${sqlLiteral(jobId)}::uuid);`);
}

export async function purchaseSideEffectCounts(): Promise<{ orders: number; receipts: number }> {
  const value = await runProtectedSql<{ orders: number; actionReceipts: number }>(
    'select a2a_test_support.purchase_side_effect_counts();',
  );
  return { orders: Number(value.orders), receipts: Number(value.actionReceipts) };
}

export class SqlA2ALocalCoordinatorBackend implements LocalCoordinatorBackend {
  private loseAdvanceResponse = false;

  loseNextAdvanceResponse(): void {
    this.loseAdvanceResponse = true;
  }

  async takeDue(scope: LocalCoordinatorScope, nowMs: number, limit: number): Promise<LocalSyncWork[]> {
    assertScope(scope);
    assertTimestamp(nowMs);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('LOCAL_COORDINATOR_INVALID_INPUT');
    return await runProtectedSql<LocalSyncWork[]>(`select a2a_test_support.take_due_jobs(
      ${sqlLiteral(scope.customerId)}, ${nowMs}::bigint, ${limit}
    );`);
  }

  async inspect(work: LocalSyncWork, nowMs: number): Promise<LocalCoordinatorGuard> {
    assertTimestamp(nowMs);
    const guard = await runProtectedSql<string>(`select a2a_test_support.inspect_job(
      ${jsonLiteral(work)}, ${nowMs}::bigint
    );`);
    const allowed: LocalCoordinatorGuard[] = [
      'ready', 'not_due', 'busy', 'canceled', 'terminal', 'authority_revoked',
      'profile_consent_revoked', 'fenced', 'expired',
    ];
    if (typeof guard !== 'string' || !allowed.includes(guard as LocalCoordinatorGuard)) {
      throw new Error('LOCAL_COORDINATOR_DATABASE_ERROR');
    }
    return guard as LocalCoordinatorGuard;
  }

  async reconcile(work: LocalSyncWork, nowMs: number): Promise<LocalSyncWork> {
    assertTimestamp(nowMs);
    const value = await runProtectedSql<unknown>(`select a2a_test_support.reconcile_job(
      ${jsonLiteral(work)}, ${nowMs}::bigint
    );`);
    return reconcileResult(value);
  }

  async renew(work: LocalSyncWork, nowMs: number): Promise<LocalSyncWork> {
    assertTimestamp(nowMs);
    return await runProtectedSql<LocalSyncWork>(`select a2a_test_support.renew_job(
      ${jsonLiteral(work)}, ${nowMs}::bigint
    );`);
  }

  async advance(
    work: LocalSyncWork,
    step: 'profile_loaded' | 'proposals_ready',
    response: unknown,
    nowMs: number,
  ): Promise<LocalSyncWork> {
    assertTimestamp(nowMs);
    const result = await runProtectedSql<LocalSyncWork>(`select a2a_test_support.advance_job(
      ${jsonLiteral(work)}, ${sqlLiteral(step)}, ${response === null ? 'null' : jsonLiteral(response)}, ${nowMs}::bigint
    );`);
    if (this.loseAdvanceResponse) {
      this.loseAdvanceResponse = false;
      throw new LocalCommitUncertainError();
    }
    return result;
  }

  async defer(
    work: LocalSyncWork,
    input: { nowMs: number; nextAttemptAtMs: number; safeCode: LocalCoordinatorSafeCode },
  ): Promise<void> {
    assertTimestamp(input.nowMs);
    assertTimestamp(input.nextAttemptAtMs);
    await runProtectedSql(`select a2a_test_support.defer_job(
      ${jsonLiteral(work)}, ${input.nowMs}::bigint, ${input.nextAttemptAtMs}::bigint, ${sqlLiteral(input.safeCode)}
    );`);
  }

  async stop(work: LocalSyncWork, input: { nowMs: number; safeCode: LocalCoordinatorSafeCode }): Promise<void> {
    assertTimestamp(input.nowMs);
    await runProtectedSql(`select a2a_test_support.stop_job(
      ${jsonLiteral(work)}, ${input.nowMs}::bigint, ${sqlLiteral(input.safeCode)}
    );`);
  }

  async report(scope: LocalCoordinatorScope, nowMs: number): Promise<LocalCoordinatorQueueReport> {
    assertScope(scope);
    assertTimestamp(nowMs);
    const value = await runProtectedSql<LocalCoordinatorQueueReport>(`select a2a_test_support.report_jobs(
      ${sqlLiteral(scope.customerId)}, ${nowMs}::bigint
    );`);
    return {
      ready: Number(value.ready),
      leased: Number(value.leased),
      retrying: Number(value.retrying),
      completed: Number(value.completed),
      stopped: Number(value.stopped),
    };
  }
}
