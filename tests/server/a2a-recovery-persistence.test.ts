import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TaskState } from '@a2a-js/sdk';

const database = process.env.AMBASSADORS_A2A_RECOVERY_TEST_DATABASE_URL;
const psql = process.env.AMBASSADORS_PSQL || 'psql';
const allowedDatabase = 'ambassadors_a2a_recovery_test';

const literal = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value: unknown) => `${literal(JSON.stringify(value))}::jsonb`;
const nullableText = (value: string | null) => value === null ? 'null' : literal(value);
const nullableNumber = (value: number | null) => value === null ? 'null' : String(value);
const nullableJson = (value: unknown) => value === null ? 'null' : json(value);

type Task = {
  id: string;
  contextId: string;
  status: { state: number; timestamp: string };
  metadata: Record<string, unknown>;
};

type Claim = {
  task: Task;
  version: number;
  checkpointStep: string;
  mode: 'sync' | 'checkpointed';
  claimState: 'claimed' | 'busy' | 'replay' | 'terminal';
  messageComplete: boolean;
  leaseToken: string;
  leaseFence: number;
  leaseExpiresAt?: string;
  messageIdHash: string;
};

type ClaimOptions = {
  mode?: 'sync' | 'checkpointed';
  input?: typeof request;
  taskId?: string | null;
  contextId?: string | null;
  expectedVersion?: number | null;
  leaseSeconds?: number;
  org?: string;
  customer?: string;
  principal?: string;
};

const request = {
  intent: 'recommend_and_prepare_cart' as const,
  budgetCents: 15_000,
  preferredStyles: ['minimal'],
};
const jordanSafeRequest = {
  intent: 'recommend_and_prepare_cart' as const,
  budgetCents: 1_000,
  preferredStyles: [],
};
const proposals = {
  proposals: [{ productId: 'tee-black-01', priceCents: 3200, rationale: 'Matches the current profile.' }],
  requiresCustomerApproval: true,
  simulated: true,
};

let targetVerified = false;
const heldPsqlChildren = new Set<ChildProcessWithoutNullStreams>();

function sql<T = unknown>(statement: string): T {
  try {
    const output = execFileSync(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
      input: statement,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    return (output === 't' ? true : output === 'f' ? false : output ? JSON.parse(output) : undefined) as T;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr || '';
    throw new Error(stderr.match(/ERROR:\s+([A-Z_]+)/)?.[1] || 'A2A recovery database query failed');
  }
}

function requestHash(): string {
  return createHash('sha256').update(`ambassadors-a2a-recovery-${randomUUID()}`).digest('hex');
}

function claimStatement(messageHash: string, options: ClaimOptions = {}): string {
  return `select public.ambassadors_a2a_checkpoint_claim(
    ${literal(options.org ?? 'northline')},${literal(options.customer ?? 'maya')},${literal(options.principal ?? 'personal_agent_demo')},
    ${literal(messageHash)},${literal(options.mode ?? 'checkpointed')},${json(options.input ?? request)},
    ${nullableText(options.taskId ?? null)},${nullableText(options.contextId ?? null)},
    ${nullableNumber(options.expectedVersion ?? null)},${options.leaseSeconds ?? 30}
  )`;
}

function claimSql(messageHash: string, options: ClaimOptions = {}): Claim {
  return sql<Claim>(`set role service_role; ${claimStatement(messageHash, options)};`);
}

function advanceSql(
  claim: Claim,
  step: 'profile_loaded' | 'proposals_ready' | 'failed',
  response: unknown = null,
  owner: Pick<ClaimOptions, 'org' | 'customer' | 'principal'> = {},
): Claim {
  return sql<Claim>(`set role service_role; select public.ambassadors_a2a_checkpoint_advance(
    ${literal(owner.org ?? 'northline')},${literal(owner.customer ?? 'maya')},${literal(owner.principal ?? 'personal_agent_demo')},
    ${literal(claim.messageIdHash)},${literal(claim.task.id)},${claim.version},${literal(claim.leaseToken)},
    ${claim.leaseFence},${literal(step)},${nullableJson(response)}
  );`);
}

function cancelSql(taskId: string, owner: Pick<ClaimOptions, 'org' | 'customer' | 'principal'> = {}): Task {
  return sql<Task>(`set role service_role; select public.ambassadors_a2a_checkpoint_cancel(
    ${literal(owner.org ?? 'northline')},${literal(owner.customer ?? 'maya')},
    ${literal(owner.principal ?? 'personal_agent_demo')},${literal(taskId)}
  );`);
}

function loadSql(taskId: string, org = 'northline', customer = 'maya'): Task | null {
  return sql<Task | null>(`set role service_role; select coalesce(
    public.ambassadors_a2a_task_load(${literal(org)},${literal(customer)},${literal(taskId)}), 'null'::jsonb
  );`);
}

async function stopPsql(child: ChildProcessWithoutNullStreams): Promise<void> {
  try {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, 'close');
    child.kill('SIGKILL');
    await closed;
  } finally {
    heldPsqlChildren.delete(child);
  }
}

async function crashableClaim(messageHash: string, options: ClaimOptions): Promise<{ claim: Claim; child: ChildProcessWithoutNullStreams }> {
  const marker = `CLAIM_COMMITTED_${randomUUID().replaceAll('-', '')}`;
  const child = spawn(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  heldPsqlChildren.add(child);
  let output = '';
  let settled = false;
  return new Promise((resolve, reject) => {
    const rejectAfterStop = (message: string) => {
      if (settled) return;
      settled = true;
      void stopPsql(child).finally(() => reject(new Error(message)));
    };
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
      const markerIndex = output.indexOf(marker);
      if (markerIndex < 0 || settled) return;
      settled = true;
      try {
        const precedingLines = output.slice(0, markerIndex).trim().split(/\r?\n/).filter(Boolean);
        const claim = JSON.parse(precedingLines.at(-1) ?? '') as Claim;
        resolve({ claim, child });
      } catch {
        settled = false;
        rejectAfterStop('A2A recovery worker claim returned invalid output');
      }
    });
    child.on('error', () => rejectAfterStop('A2A recovery worker process failed'));
    child.on('close', () => {
      if (!settled) rejectAfterStop('A2A recovery worker exited before its committed claim marker');
    });
    child.stdin.on('error', () => rejectAfterStop('A2A recovery worker process failed'));
    child.stdin.write(`set role service_role;\n${claimStatement(messageHash, options)};\n\\echo ${marker}\n`);
  });
}

function taskState(taskId: string): {
  state: number;
  version: number;
  checkpointStep: string;
  leaseFence: number;
  leaseActive: boolean;
  snapshotHash: string;
  inputHash: string | null;
  messageCount: number;
} {
  return sql(`set role service_role; select jsonb_build_object(
    'state',t.status_state,'version',t.version,'checkpointStep',t.checkpoint_step,
    'leaseFence',t.lease_fence,'leaseActive',t.lease_token_hash is not null,
    'snapshotHash',md5(t.snapshot::text),'inputHash',case when t.job_input is null then null else md5(t.job_input::text) end,
    'messageCount',(select count(*) from public.a2a_task_messages m where m.org_id=t.org_id
      and m.customer_agent_id=t.customer_agent_id and m.task_id=t.task_id)
  ) from public.a2a_task_snapshots t where t.org_id='northline' and t.customer_id='maya' and t.task_id=${literal(taskId)};`);
}

function telemetry(taskId: string): { messages: number; agentMessages: number; requested: number; completed: number } {
  return sql(`set role service_role; select jsonb_build_object(
    'messages',(select count(*) from public.a2a_task_messages where org_id='northline' and task_id=${literal(taskId)}),
    'agentMessages',(select count(*) from public.agent_messages where org_id='northline'
      and request_kind='a2a_recommend_and_prepare_cart' and request_redacted->>'taskId'=${literal(taskId)}),
    'requested',(select count(*) from public.agent_events where org_id='northline' and event_type='a2a_requested'
      and redacted_data->>'taskId'=${literal(taskId)}),
    'completed',(select count(*) from public.agent_events where org_id='northline' and event_type='a2a_completed'
      and redacted_data->>'taskId'=${literal(taskId)})
  );`);
}

describe.skipIf(!database)('A2A checkpoint recovery on the allowlisted local database', () => {
  beforeAll(() => {
    const target = new URL(database!);
    if (!['postgres:', 'postgresql:'].includes(target.protocol) || target.hostname !== '127.0.0.1'
      || target.port !== '54329' || target.pathname !== `/${allowedDatabase}` || target.username !== 'neha'
      || target.search !== '' || target.hash !== '' || target.password !== '') {
      throw new Error('Refusing to run A2A recovery persistence tests outside the allowlisted local database.');
    }
    const currentDatabase = sql<string>('select to_json(current_database());');
    if (currentDatabase !== allowedDatabase) throw new Error('Refusing to run outside the allowlisted A2A recovery database.');
    targetVerified = true;
  });

  beforeEach(() => {
    if (!targetVerified) throw new Error('The allowlisted A2A recovery database was not verified.');
    const currentDatabase = sql<string>('select to_json(current_database());');
    if (currentDatabase !== allowedDatabase) throw new Error('Refusing to reset outside the allowlisted A2A recovery database.');
    sql(readFileSync(new URL('../../scripts/seed.sql', import.meta.url), 'utf8'));
  });

  afterEach(async () => {
    await Promise.all([...heldPsqlChildren].map(stopPsql));
    if (!targetVerified) return;
    expect(sql(`set role service_role; select jsonb_build_object(
      'orders',(select count(*) from public.orders),
      'receipts',(select count(*) from public.action_receipts)
    );`)).toEqual({ orders: 0, receipts: 0 });
  });

  it('recovers a committed checkpoint after a lost response and reclaims work after a killed psql worker', async () => {
    const firstHash = requestHash();
    const initial = claimSql(firstHash);
    expect(initial.claimState).toBe('claimed');
    expect(initial.version).toBe(0);

    // The database commit succeeds; deliberately discard this response as if the worker died after commit.
    advanceSql(initial, 'profile_loaded');
    const replayedCheckpoint = claimSql(firstHash);
    expect(replayedCheckpoint.claimState).toBe('replay');
    expect(replayedCheckpoint.version).toBe(1);
    expect(replayedCheckpoint.checkpointStep).toBe('profile_loaded');
    expect(taskState(initial.task.id).messageCount).toBe(1);

    const continuationHash = requestHash();
    const continuationOptions: ClaimOptions = {
      taskId: initial.task.id,
      contextId: initial.task.contextId,
      expectedVersion: 1,
    };
    const worker = await crashableClaim(continuationHash, continuationOptions);
    try {
      expect(worker.claim.claimState).toBe('claimed');
      expect(worker.claim.leaseFence).toBeGreaterThan(initial.leaseFence);
      const abandonedToken = worker.claim.leaseToken;
      const abandonedFence = worker.claim.leaseFence;

      // This child psql process has committed the claim and is now idle, like a crashed worker before advance.
      await stopPsql(worker.child);
      const busy = claimSql(continuationHash, continuationOptions);
      expect(busy.claimState).toBe('busy');
      expect(busy.leaseFence).toBe(abandonedFence);
      expect(busy.task.id).toBe(initial.task.id);

      sql(`set role service_role; update public.a2a_task_snapshots set lease_expires_at=clock_timestamp()-interval '1 second'
        where org_id='northline' and customer_id='maya' and task_id=${literal(initial.task.id)}
          and job_mode='checkpointed';`);
      const reclaimed = claimSql(continuationHash, continuationOptions);
      expect(reclaimed.claimState).toBe('claimed');
      expect(reclaimed.leaseFence).toBeGreaterThan(abandonedFence);
      expect(reclaimed.leaseToken === abandonedToken).toBe(false);
      expect(() => advanceSql(worker.claim, 'proposals_ready', proposals)).toThrow('CONFLICT');

      const completed = advanceSql(reclaimed, 'proposals_ready', proposals);
      expect(completed.task.status.state).toBe(TaskState.TASK_STATE_COMPLETED);
      expect(completed.version).toBe(2);
      const beforeReplay = telemetry(initial.task.id);
      const beforeReplayTask = taskState(initial.task.id);
      expect(beforeReplay).toEqual({ messages: 2, agentMessages: 1, requested: 1, completed: 1 });

      expect(claimSql(firstHash).claimState).toBe('replay');
      expect(claimSql(continuationHash, continuationOptions).claimState).toBe('replay');
      const terminalReplay = claimSql(requestHash(), {
        taskId: initial.task.id,
        contextId: initial.task.contextId,
        expectedVersion: 2,
      });
      expect(terminalReplay.claimState).toBe('terminal');
      expect(telemetry(initial.task.id)).toEqual(beforeReplay);
      expect(taskState(initial.task.id)).toEqual(beforeReplayTask);
      expect(taskState(initial.task.id).messageCount).toBe(2);
    } finally {
      await stopPsql(worker.child);
    }
  });

  it('reclaims an expired synchronous lease and fences the process that lost ownership', () => {
    const hash = requestHash();
    const initial = claimSql(hash, { mode: 'sync' });
    expect(initial.claimState).toBe('claimed');
    const oldProfile = advanceSql(initial, 'profile_loaded');
    expect(oldProfile.version).toBe(1);
    expect(oldProfile.checkpointStep).toBe('profile_loaded');
    sql(`set role service_role; update public.a2a_task_snapshots set lease_expires_at=clock_timestamp()-interval '1 second'
      where org_id='northline' and customer_id='maya' and task_id=${literal(initial.task.id)} and job_mode='sync';`);

    const reclaimed = claimSql(hash, { mode: 'sync' });
    expect(reclaimed.claimState).toBe('claimed');
    expect(reclaimed.leaseFence).toBeGreaterThan(oldProfile.leaseFence);
    expect(reclaimed.version).toBe(1);
    expect(reclaimed.checkpointStep).toBe('profile_loaded');
    expect(() => advanceSql(oldProfile, 'proposals_ready', proposals)).toThrow('CONFLICT');

    const completed = advanceSql(reclaimed, 'proposals_ready', proposals);
    expect(completed.task.status.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(telemetry(initial.task.id)).toEqual({ messages: 1, agentMessages: 1, requested: 1, completed: 1 });
  });

  it('cancels before lease reclamation and keeps stale advance, repeat cancel, and replay stable', () => {
    const hash = requestHash();
    const worker = claimSql(hash);
    const canceled = cancelSql(worker.task.id);
    expect(canceled.status.state).toBe(TaskState.TASK_STATE_CANCELED);
    const canceledState = taskState(worker.task.id);
    expect(canceledState.leaseActive).toBe(false);
    expect(() => advanceSql(worker, 'profile_loaded')).toThrow('CONFLICT');
    expect(cancelSql(worker.task.id)).toEqual(canceled);
    expect(claimSql(hash).claimState).toBe('replay');
    expect(taskState(worker.task.id)).toEqual(canceledState);
    expect(telemetry(worker.task.id)).toEqual({ messages: 1, agentMessages: 0, requested: 0, completed: 0 });
  });

  it('cancels after lease reclamation and fences both old and reclaimed workers', () => {
    const hash = requestHash();
    const worker = claimSql(hash);
    sql(`set role service_role; update public.a2a_task_snapshots set lease_expires_at=clock_timestamp()-interval '1 second'
      where org_id='northline' and customer_id='maya' and task_id=${literal(worker.task.id)} and job_mode='checkpointed';`);
    const reclaimed = claimSql(hash);
    expect(reclaimed.leaseFence).toBeGreaterThan(worker.leaseFence);

    const canceled = cancelSql(worker.task.id);
    expect(canceled.status.state).toBe(TaskState.TASK_STATE_CANCELED);
    const canceledState = taskState(worker.task.id);
    expect(canceledState.leaseActive).toBe(false);
    expect(() => advanceSql(worker, 'profile_loaded')).toThrow('CONFLICT');
    expect(() => advanceSql(reclaimed, 'profile_loaded')).toThrow('CONFLICT');
    expect(cancelSql(worker.task.id)).toEqual(canceled);
    expect(claimSql(hash).claimState).toBe('replay');
    expect(taskState(worker.task.id)).toEqual(canceledState);
    expect(telemetry(worker.task.id)).toEqual({ messages: 1, agentMessages: 0, requested: 0, completed: 0 });
  });

  it('denies wrong-customer and wrong-organization claims, loads, advances, and cancels without changing the task', () => {
    const worker = claimSql(requestHash());
    const baseline = taskState(worker.task.id);
    const wrongOrgHash = requestHash();
    expect(() => claimSql(wrongOrgHash, { org: 'other-org' })).toThrow('UNAUTHORIZED');
    expect(taskState(worker.task.id)).toEqual(baseline);

    expect(() => claimSql(requestHash(), {
      customer: 'jordan', input: jordanSafeRequest,
      taskId: worker.task.id, contextId: worker.task.contextId, expectedVersion: 0,
    })).toThrow('NOT_FOUND');
    expect(taskState(worker.task.id)).toEqual(baseline);

    expect(loadSql(worker.task.id, 'other-org', 'maya')).toBeNull();
    expect(taskState(worker.task.id)).toEqual(baseline);
    expect(loadSql(worker.task.id, 'northline', 'jordan')).toBeNull();
    expect(taskState(worker.task.id)).toEqual(baseline);

    expect(() => advanceSql(worker, 'profile_loaded', null, { org: 'other-org' })).toThrow('INVALID_INPUT');
    expect(taskState(worker.task.id)).toEqual(baseline);
    expect(() => advanceSql(worker, 'profile_loaded', null, { customer: 'jordan' })).toThrow('NOT_FOUND');
    expect(taskState(worker.task.id)).toEqual(baseline);

    expect(() => cancelSql(worker.task.id, { org: 'other-org' })).toThrow('UNAUTHORIZED');
    expect(taskState(worker.task.id)).toEqual(baseline);
    expect(() => cancelSql(worker.task.id, { customer: 'jordan' })).toThrow('NOT_FOUND');
    expect(taskState(worker.task.id)).toEqual(baseline);
  });
});
