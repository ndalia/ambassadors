import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkpointRequest,
  isCheckpointConflict,
  loadSettings,
  readStateFile,
  synchronousRequest,
  validateState,
  writeStateFile,
} from '../../scripts/verify-a2a-checkpoints.mjs';

const agentToken = 'fixture-agent-token-never-used-for-network-000000';
const uuid1 = 'aa000001-0000-4000-8000-000000000001';
const uuid2 = 'aa000002-0000-4000-8000-000000000002';
const uuid3 = 'aa000003-0000-4000-8000-000000000003';
const uuid4 = 'aa000004-0000-4000-8000-000000000004';
const uuid5 = 'aa000005-0000-4000-8000-000000000005';

let directory: string;
let network: ReturnType<typeof vi.fn>;

function config(overrides: Record<string, unknown> = {}) {
  return {
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role-key-only',
    AMBASSADORS_LOCAL_DEMO: true,
    AMBASSADORS_SESSION_SECRET: 'fixture-session-secret-000000000000000000',
    AMBASSADORS_AUTH_MODE: 'local',
    AMBASSADORS_APP_ORIGIN: 'http://127.0.0.1:3008',
    ...overrides,
  };
}

function fixtureEnv(runtimeOverrides: Record<string, unknown> = {}) {
  const runtimePath = join(directory, 'runtime.json');
  const statePath = join(directory, 'state.json');
  writeFileSync(runtimePath, JSON.stringify(config(runtimeOverrides)), { mode: 0o600 });
  chmodSync(runtimePath, 0o600);
  return {
    env: {
      NODE_ENV: 'test' as const,
      AMBASSADORS_A2A_CHECKPOINT_RUNTIME_CONFIG: runtimePath,
      AMBASSADORS_A2A_CHECKPOINT_STATE_FILE: statePath,
      AMBASSADORS_DEMO_URL: 'http://127.0.0.1:3008',
      AMBASSADORS_AGENT_TOKEN: agentToken,
      AMBASSADORS_AGENT_EXPIRES_AT: new Date(Date.now() + 120_000).toISOString(),
      AMBASSADORS_AGENT_CUSTOMER_ID: 'maya',
    },
    runtimePath,
    statePath,
  };
}

function state(appOrigin = 'http://127.0.0.1:3008') {
  return {
    schemaVersion: 1,
    mode: 'A2A_CHECKPOINT_HARNESS',
    appOrigin,
    preparedAt: '2026-10-26T12:00:00.000Z',
    primary: {
      taskId: 'primary-task-001',
      contextId: 'primary-context-001',
      initialMessageId: uuid1,
      checkpointVersion: 1,
      nextMessageId: uuid2,
      versionConflictMessageId: uuid3,
    },
    cancel: {
      taskId: 'cancel-task-001',
      contextId: 'cancel-context-001',
      initialMessageId: uuid4,
      checkpointVersion: 1,
    },
    sync: {
      taskId: 'sync-task-001',
      contextId: 'sync-context-001',
      messageId: uuid5,
    },
    checks: ['prepare.primary_checkpoint', 'prepare.cancel_checkpoint'],
  };
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'ambassadors-a2a-checkpoint-'));
  network = vi.fn();
  vi.stubGlobal('fetch', network);
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});

describe('A2A checkpoint harness guards', () => {
  it('puts checkpoint opt-in on Message and leaves the synchronous Message unmarked', () => {
    const checkpointed = checkpointRequest({ messageId: uuid1 });
    expect(checkpointed.message.extensions).toEqual(['urn:northline:a2a:checkpoint-control:v1']);
    expect(checkpointed.message.metadata?.['urn:northline:a2a:checkpoint-control:v1'])
      .toEqual({ executionMode: 'checkpointed' });
    expect(checkpointed.metadata).toBeUndefined();

    const synchronous = synchronousRequest(uuid4);
    expect(synchronous.message.extensions).toEqual([]);
    expect(synchronous.message.metadata).toBeUndefined();
    expect(synchronous.metadata).toBeUndefined();
  });

  it('counts only the SDK checkpoint conflict envelope as a stale or changed request', () => {
    const conflict = {
      envelopeCode: -32010,
      data: [{
        reason: 'INVALID_PARAMS',
        metadata: {
          extensionUri: 'urn:northline:a2a:checkpoint-control:v1',
          extensionReason: 'CHECKPOINT_CONFLICT',
          expectedVersion: '1',
          currentVersion: '2',
        },
      }],
    };

    expect(isCheckpointConflict(conflict, 1, 2)).toBe(true);
    expect(isCheckpointConflict(conflict, 1, 3)).toBe(false);
    expect(isCheckpointConflict(new Error('network timeout'), 1, 2)).toBe(false);
  });

  it('accepts only the private local runtime configuration and never contacts the API during validation', () => {
    const { env, statePath } = fixtureEnv();
    const settings = loadSettings('prepare', env);

    expect(settings.appOrigin).toBe('http://127.0.0.1:3008');
    expect(settings.statePath).toBe(statePath);
    expect(settings.token).toBe(agentToken);
    expect(network).not.toHaveBeenCalled();
  });

  it.each([
    ['hosted application URL', { AMBASSADORS_DEMO_URL: 'https://example.com' }, {}],
    ['missing application URL', { AMBASSADORS_DEMO_URL: undefined }, {}],
    ['non-local auth mode', {}, { AMBASSADORS_AUTH_MODE: 'supabase' }],
    ['remote Supabase URL', {}, { SUPABASE_URL: 'https://project.supabase.co' }],
    ['app-origin mismatch', { AMBASSADORS_DEMO_URL: 'http://127.0.0.1:3009' }, {}],
  ])('rejects %s before any API request', (_label, envOverrides, runtimeOverrides) => {
    const { env } = fixtureEnv(runtimeOverrides);
    expect(() => loadSettings('prepare', { ...env, ...envOverrides })).toThrow();
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects an expired agent credential before state creation', () => {
    const { env, statePath } = fixtureEnv();
    expect(() => loadSettings('prepare', {
      ...env,
      AMBASSADORS_AGENT_EXPIRES_AT: new Date(Date.now() - 1_000).toISOString(),
    })).toThrow('configuration.existing_agent_token_unexpired');
    expect(() => readFileSync(statePath, 'utf8')).toThrow();
    expect(network).not.toHaveBeenCalled();
  });

  it('refuses to overwrite a pre-existing state file', () => {
    const { env, statePath } = fixtureEnv();
    writeFileSync(statePath, 'preserve-existing-state', { mode: 0o600 });
    chmodSync(statePath, 0o600);

    expect(() => loadSettings('prepare', env)).toThrow('prepare.state_must_not_exist');
    expect(readFileSync(statePath, 'utf8')).toBe('preserve-existing-state');
    expect(network).not.toHaveBeenCalled();
  });

  it('writes and reads only the fixed id state with mode 600 and no bearer value', () => {
    const { env, statePath } = fixtureEnv();
    const settings = loadSettings('prepare', env);
    const document = state(settings.appOrigin);
    writeStateFile(statePath, document, agentToken);

    const savedText = readFileSync(statePath, 'utf8');
    expect(savedText.includes(agentToken)).toBe(false);
    expect(readStateFile(statePath, settings.appOrigin, agentToken)).toEqual(document);
    expect(loadSettings('resume', env).statePath).toBe(statePath);
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects state files with profile fields, credential fields, or unsafe permissions', () => {
    const safe = state();
    expect(() => validateState({ ...safe, profile: { preferredStyles: ['wide-leg'] } }, safe.appOrigin)).toThrow();
    expect(() => validateState({ ...safe, token: agentToken }, safe.appOrigin, agentToken)).toThrow();
    expect(() => validateState({
      ...safe,
      cancel: { ...safe.cancel, idempotencyKey: 'not-a-cancel-field' },
    }, safe.appOrigin)).toThrow('state.task_shapes');

    const { env, statePath } = fixtureEnv();
    writeFileSync(statePath, JSON.stringify(safe), { mode: 0o644 });
    chmodSync(statePath, 0o644);
    expect(() => loadSettings('resume', env)).toThrow('resume.state_mode_600');
    expect(network).not.toHaveBeenCalled();
  });
});
