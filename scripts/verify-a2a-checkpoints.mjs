#!/usr/bin/env node

import { chmodSync, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, unlinkSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Role, TaskState } from '@a2a-js/sdk';
import {
  ClientFactory,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
  ServiceParameters,
  withA2AExtensions,
} from '@a2a-js/sdk/client';

const repositoryRoot = realpathSync(resolve(fileURLToPath(new URL('..', import.meta.url))));
const defaultRuntimeConfigPath = '/private/tmp/ambassadors-customer-agent-runtime.json';
const checkpointExtensionUri = 'urn:northline:a2a:checkpoint-control:v1';
const timeoutMs = 10_000;
const topStateKeys = ['schemaVersion', 'mode', 'appOrigin', 'preparedAt', 'primary', 'cancel', 'sync', 'checks'];
const taskStateKeys = ['taskId', 'contextId', 'initialMessageId', 'checkpointVersion', 'nextMessageId', 'versionConflictMessageId'];
const cancelStateKeys = ['taskId', 'contextId', 'initialMessageId', 'checkpointVersion'];
const syncStateKeys = ['taskId', 'contextId', 'messageId'];

export class HarnessError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function verify(condition, code) {
  if (!condition) throw new HarnessError(code);
}

function isInside(parent, candidate) {
  const path = relative(parent, candidate);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
}

function parseLoopbackOrigin(value, code) {
  let url;
  try { url = new URL(value); }
  catch { throw new HarnessError(code); }
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname.toLowerCase());
  verify(url.protocol === 'http:' && loopback && !url.username && !url.password
    && !url.search && !url.hash && (url.pathname === '/' || url.pathname === ''), code);
  return url.origin;
}

function privateFile(pathValue, root, codePrefix) {
  verify(typeof pathValue === 'string' && isAbsolute(pathValue), `${codePrefix}.absolute_path`);
  const path = resolve(pathValue);
  let parent;
  let stat;
  let actual;
  try {
    parent = realpathSync(dirname(path));
    stat = lstatSync(path);
    actual = realpathSync(path);
  } catch {
    throw new HarnessError(`${codePrefix}.file`);
  }
  verify(!isInside(root, parent) && !isInside(root, actual), `${codePrefix}.outside_repo`);
  verify(stat.isFile() && !stat.isSymbolicLink(), `${codePrefix}.regular_file`);
  if (process.platform !== 'win32') verify((stat.mode & 0o777) === 0o600, `${codePrefix}.mode_600`);
  return path;
}

function validateRuntimeConfig(config, appOrigin) {
  verify(config && typeof config === 'object' && !Array.isArray(config), 'configuration.runtime_json');
  verify(config.AMBASSADORS_AUTH_MODE === 'local', 'configuration.auth_mode_local');
  verify(config.AMBASSADORS_LOCAL_DEMO === true || config.AMBASSADORS_LOCAL_DEMO === 'true', 'configuration.local_demo');
  verify(typeof config.SUPABASE_SERVICE_ROLE_KEY === 'string' && config.SUPABASE_SERVICE_ROLE_KEY.length > 0,
    'configuration.service_role_present');
  verify(typeof config.AMBASSADORS_SESSION_SECRET === 'string' && config.AMBASSADORS_SESSION_SECRET.length >= 32,
    'configuration.session_secret_present');
  verify(parseLoopbackOrigin(config.SUPABASE_URL, 'configuration.supabase_loopback'), 'configuration.supabase_loopback');
  verify(config.AMBASSADORS_APP_ORIGIN === appOrigin, 'configuration.app_origin_matches_demo_url');
}

function validateStatePath(phase, value, root) {
  verify(typeof value === 'string' && isAbsolute(value), 'configuration.state_path_absolute');
  const path = resolve(value);
  let parent;
  try { parent = realpathSync(dirname(path)); }
  catch { throw new HarnessError('configuration.state_parent'); }
  verify(!isInside(root, parent), 'configuration.state_outside_repo');

  if (phase === 'prepare') {
    try {
      lstatSync(path);
      throw new HarnessError('prepare.state_must_not_exist');
    } catch (error) {
      if (error instanceof HarnessError) throw error;
      if (error?.code !== 'ENOENT') throw new HarnessError('prepare.state_access');
    }
  } else {
    let stat;
    let actual;
    try {
      stat = lstatSync(path);
      actual = realpathSync(path);
    } catch {
      throw new HarnessError('resume.state_missing');
    }
    verify(stat.isFile() && !stat.isSymbolicLink(), 'resume.state_regular_file');
    verify(!isInside(root, actual), 'resume.state_outside_repo');
    if (process.platform !== 'win32') verify((stat.mode & 0o777) === 0o600, 'resume.state_mode_600');
  }
  return path;
}

export function loadSettings(phase, env = process.env, root = repositoryRoot) {
  verify(phase === 'prepare' || phase === 'resume', 'configuration.phase');
  const realRoot = realpathSync(root);
  const appOrigin = parseLoopbackOrigin(env.AMBASSADORS_DEMO_URL, 'configuration.demo_loopback');
  const configPath = privateFile(
    env.AMBASSADORS_A2A_CHECKPOINT_RUNTIME_CONFIG || defaultRuntimeConfigPath,
    realRoot,
    'configuration.runtime',
  );
  let runtimeConfig;
  try { runtimeConfig = JSON.parse(readFileSync(configPath, 'utf8')); }
  catch { throw new HarnessError('configuration.runtime_json'); }
  validateRuntimeConfig(runtimeConfig, appOrigin);
  verify(typeof env.AMBASSADORS_AGENT_TOKEN === 'string' && env.AMBASSADORS_AGENT_TOKEN.length >= 32,
    'configuration.existing_agent_token');
  const tokenExpiresAt = Date.parse(env.AMBASSADORS_AGENT_EXPIRES_AT || '');
  verify(Number.isFinite(tokenExpiresAt) && tokenExpiresAt > Date.now(), 'configuration.existing_agent_token_unexpired');
  verify(env.AMBASSADORS_AGENT_CUSTOMER_ID === 'maya', 'configuration.customer_maya');
  return {
    phase,
    appOrigin,
    token: env.AMBASSADORS_AGENT_TOKEN,
    tokenExpiresAt,
    customerId: env.AMBASSADORS_AGENT_CUSTOMER_ID,
    statePath: validateStatePath(phase, env.AMBASSADORS_A2A_CHECKPOINT_STATE_FILE, realRoot),
  };
}

export function requireUnexpiredCredential(tokenExpiresAt, now = Date.now()) {
  verify(Number.isFinite(tokenExpiresAt) && tokenExpiresAt > now, 'configuration.existing_agent_token_unexpired');
}

function validId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200
    && /^[A-Za-z0-9._:-]+$/.test(value);
}

function validUuid(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && isDeepStrictEqual(Object.keys(value).sort(), [...keys].sort());
}

export function validateState(state, appOrigin, token = '') {
  verify(exactKeys(state, topStateKeys) && state.schemaVersion === 1
    && state.mode === 'A2A_CHECKPOINT_HARNESS' && state.appOrigin === appOrigin,
  'state.schema');
  verify(typeof state.preparedAt === 'string' && Number.isFinite(Date.parse(state.preparedAt)), 'state.timestamp');
  verify(exactKeys(state.primary, taskStateKeys) && exactKeys(state.cancel, cancelStateKeys)
    && exactKeys(state.sync, syncStateKeys), 'state.task_shapes');
  for (const task of [state.primary, state.cancel]) {
    verify(validId(task.taskId) && validId(task.contextId)
      && validUuid(task.initialMessageId) && Number.isInteger(task.checkpointVersion)
      && task.checkpointVersion >= 0, 'state.task_ids');
  }
  verify(validUuid(state.primary.nextMessageId), 'state.advance_message_id');
  verify(validUuid(state.primary.versionConflictMessageId), 'state.version_conflict_message_id');
  verify(validId(state.sync.taskId) && validId(state.sync.contextId) && validUuid(state.sync.messageId), 'state.sync_ids');
  verify(Array.isArray(state.checks) && state.checks.every(item => typeof item === 'string'), 'state.checks');

  const forbiddenKey = /token|authorization|cookie|password|secret|profile|customer|proposal|product|price|value/i;
  const containsForbidden = (value) => {
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, child]) => forbiddenKey.test(key) || containsForbidden(child));
  };
  verify(!containsForbidden(state), 'state.no_sensitive_fields');
  if (token) verify(!JSON.stringify(state).includes(token), 'state.no_bearer');
  return state;
}

export function writeStateFile(path, state, token = '') {
  const appOrigin = state?.appOrigin;
  validateState(state, appOrigin, token);
  const text = `${JSON.stringify(state, null, 2)}\n`;
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeSync(fd, text, null, 'utf8');
    chmodSync(path, 0o600);
    if (process.platform !== 'win32') verify((fstatSync(fd).mode & 0o777) === 0o600, 'prepare.state_mode_600');
  } catch (error) {
    try { unlinkSync(path); } catch {}
    if (error instanceof HarnessError) throw error;
    throw new HarnessError('prepare.state_write');
  } finally {
    closeSync(fd);
  }
}

export function readStateFile(path, appOrigin, token = '', root = repositoryRoot) {
  const realRoot = realpathSync(root);
  privateFile(path, realRoot, 'resume.state');
  let state;
  try { state = JSON.parse(readFileSync(path, 'utf8')); }
  catch { throw new HarnessError('resume.state_json'); }
  return validateState(state, appOrigin, token);
}

function assert(condition, code) {
  verify(condition, code);
}

function callOptions() {
  return {
    signal: AbortSignal.timeout(timeoutMs),
    serviceParameters: ServiceParameters.create(withA2AExtensions(checkpointExtensionUri)),
  };
}

function includesExtension(value) {
  return typeof value === 'string'
    && value.split(',').map((entry) => entry.trim()).includes(checkpointExtensionUri);
}

async function createClient(settings, observations) {
  const fetchImpl = async (input, init = {}) => {
    const inputUrl = typeof input === 'string' || input instanceof URL ? input.toString() : input.url;
    const requestUrl = new URL(inputUrl, settings.appOrigin);
    assert(requestUrl.origin === settings.appOrigin, 'network.outside_demo_origin');

    const headers = input instanceof Request ? new Headers(input.headers) : new Headers();
    for (const [name, value] of new Headers(init.headers)) headers.set(name, value);
    headers.set('Authorization', `Bearer ${settings.token}`);
    const request = {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    };
    const response = await fetch(input, request);
    const method = request.method ?? (input instanceof Request ? input.method : 'GET');
    if (requestUrl.pathname === '/api/a2a' && method.toUpperCase() === 'POST') {
      observations.push({
        requested: includesExtension(headers.get('A2A-Extensions')),
        activated: includesExtension(response.headers.get('A2A-Extensions')),
      });
    }
    return response;
  };
  const cardResolver = new DefaultAgentCardResolver({ fetchImpl });
  const factory = new ClientFactory({
    cardResolver,
    transports: [new JsonRpcTransportFactory({ fetchImpl })],
  });
  return factory.createFromUrl(settings.appOrigin);
}

async function requireCardExtension(client) {
  const card = await client.getAgentCard({ signal: AbortSignal.timeout(timeoutMs) });
  assert(card.capabilities?.extensions?.some((extension) => (
    extension.uri === checkpointExtensionUri && extension.required === false
  )), 'card.optional_checkpoint_extension');
  assert(card.skills?.some((skill) => skill.id === 'recommend_and_prepare_cart'), 'card.recommendation_skill');
}

function recommendationInput(budgetCents = 15_000) {
  return {
    customerId: 'maya',
    budgetCents,
    preferredStyles: ['wide-leg'],
    intent: 'recommend_and_prepare_cart',
    customerApprovalRequired: true,
  };
}

export function checkpointRequest({
  messageId,
  input = recommendationInput(),
  taskId = undefined,
  contextId = undefined,
  expectedVersion = undefined,
}) {
  const control = { executionMode: 'checkpointed' };
  if (expectedVersion !== undefined) control.expectedVersion = expectedVersion;
  return {
    tenant: 'northline',
    message: {
      messageId,
      ...(contextId ? { contextId } : {}),
      ...(taskId ? { taskId } : {}),
      role: Role.ROLE_USER,
      parts: [{
        content: { $case: 'data', value: input },
        mediaType: 'application/json',
        filename: '',
        metadata: undefined,
      }],
      metadata: { [checkpointExtensionUri]: control },
      extensions: [checkpointExtensionUri],
      referenceTaskIds: [],
    },
    configuration: undefined,
    metadata: undefined,
  };
}

export function synchronousRequest(messageId) {
  return {
    tenant: 'northline',
    message: {
      messageId,
      role: Role.ROLE_USER,
      parts: [{
        content: { $case: 'data', value: recommendationInput() },
        mediaType: 'application/json',
        filename: '',
        metadata: undefined,
      }],
      metadata: undefined,
      extensions: [],
      referenceTaskIds: [],
    },
    configuration: undefined,
    metadata: undefined,
  };
}

function requireTask(result, code) {
  assert(result && typeof result === 'object' && 'status' in result
    && typeof result.id === 'string' && typeof result.contextId === 'string', code);
  return result;
}

function requireCheckpoint(task, status, checkpoint, version, code) {
  const metadata = task?.metadata?.[checkpointExtensionUri];
  assert(task?.status?.state === status, `${code}.status`);
  assert(metadata?.checkpoint === checkpoint && metadata.checkpointVersion === version, `${code}.metadata`);
}

function requireProposalOutput(task) {
  const artifact = task.artifacts?.find((candidate) => candidate.artifactId === 'recommendation-proposals');
  const part = artifact?.parts?.find((candidate) => candidate.content?.$case === 'data');
  if (part?.content?.$case !== 'data') throw new HarnessError('resume.proposal_artifact');
  const output = part.content.value;
  assert(output?.requiresCustomerApproval === true && output?.simulated === true, 'resume.proposal_safety');
  assert(Array.isArray(output.proposals) && output.proposals.length > 0
    && output.proposals.length <= 3
    && output.proposals.every((proposal) => Number.isSafeInteger(proposal.priceCents)
      && proposal.priceCents > 0 && proposal.priceCents <= 15_000), 'resume.proposal_budget');
}

export function isCheckpointConflict(error, expectedVersion, currentVersion) {
  if (error?.envelopeCode !== -32010 || !Array.isArray(error.data)) return false;
  return error.data.some((detail) => {
    const metadata = detail?.metadata;
    return detail?.reason === 'INVALID_PARAMS'
      && metadata?.extensionUri === checkpointExtensionUri
      && metadata.extensionReason === 'CHECKPOINT_CONFLICT'
      && (expectedVersion === undefined || metadata.expectedVersion === String(expectedVersion))
      && (currentVersion === undefined || metadata.currentVersion === String(currentVersion));
  });
}

async function requireConflict(operation, expectedVersion, currentVersion, code) {
  let matched = false;
  try {
    await operation();
  } catch (error) {
    matched = isCheckpointConflict(error, expectedVersion, currentVersion);
  }
  assert(matched, code);
}

async function requireJsonRpcCode(operation, expectedCode, code) {
  let matched = false;
  try {
    await operation();
  } catch (error) {
    matched = error?.envelopeCode === expectedCode;
  }
  assert(matched, code);
}

function requireExtensionNegotiation(observations, start, code) {
  assert(observations.slice(start).some((observation) => observation.requested && observation.activated), code);
}

function makeState(appOrigin, primaryTask, cancelTask, syncTask, primaryMessageId, cancelMessageId, syncMessageId) {
  return {
    schemaVersion: 1,
    mode: 'A2A_CHECKPOINT_HARNESS',
    appOrigin,
    preparedAt: new Date().toISOString(),
    primary: {
      taskId: primaryTask.id,
      contextId: primaryTask.contextId,
      initialMessageId: primaryMessageId,
      checkpointVersion: 1,
      nextMessageId: randomUUID(),
      versionConflictMessageId: randomUUID(),
    },
    cancel: {
      taskId: cancelTask.id,
      contextId: cancelTask.contextId,
      initialMessageId: cancelMessageId,
      checkpointVersion: 1,
    },
    sync: {
      taskId: syncTask.id,
      contextId: syncTask.contextId,
      messageId: syncMessageId,
    },
    checks: ['prepare.optional_extension', 'prepare.profile_checkpoint', 'prepare.cancel_replay', 'prepare.sync_replay'],
  };
}

async function prepare(settings) {
  const observations = [];
  const client = await createClient(settings, observations);
  await requireCardExtension(client);

  const primaryMessageId = randomUUID();
  let start = observations.length;
  const primary = requireTask(await client.sendMessage(
    checkpointRequest({ messageId: primaryMessageId }), callOptions()), 'prepare.primary_task');
  requireExtensionNegotiation(observations, start, 'prepare.extension_negotiation');
  requireCheckpoint(primary, TaskState.TASK_STATE_INPUT_REQUIRED, 'profile_validation', 1, 'prepare.profile_checkpoint');

  const cancelMessageId = randomUUID();
  start = observations.length;
  const pendingCancel = requireTask(await client.sendMessage(
    checkpointRequest({ messageId: cancelMessageId }), callOptions()), 'prepare.cancel_task');
  requireExtensionNegotiation(observations, start, 'prepare.cancel_extension_negotiation');
  requireCheckpoint(pendingCancel, TaskState.TASK_STATE_INPUT_REQUIRED, 'profile_validation', 1, 'prepare.cancel_checkpoint');

  const firstCancel = requireTask(await client.cancelTask({ tenant: 'northline', id: pendingCancel.id }, callOptions()),
    'prepare.cancel_result');
  requireCheckpoint(firstCancel, TaskState.TASK_STATE_CANCELED, 'profile_validation', 1, 'prepare.cancel_state');
  const repeatedCancel = requireTask(await client.cancelTask({ tenant: 'northline', id: pendingCancel.id }, callOptions()),
    'prepare.cancel_replay');
  requireCheckpoint(repeatedCancel, TaskState.TASK_STATE_CANCELED, 'profile_validation', 1, 'prepare.cancel_replay_stable');

  const syncMessageId = randomUUID();
  const syncTask = requireTask(await client.sendMessage(synchronousRequest(syncMessageId), callOptions()),
    'prepare.sync_task');
  assert(syncTask.status?.state === TaskState.TASK_STATE_COMPLETED, 'prepare.sync_completed');
  assert(!Object.hasOwn(syncTask.metadata ?? {}, checkpointExtensionUri), 'prepare.sync_no_checkpoint_metadata');

  const state = makeState(settings.appOrigin, primary, pendingCancel, syncTask,
    primaryMessageId, cancelMessageId, syncMessageId);
  writeStateFile(settings.statePath, state, settings.token);
  console.log(JSON.stringify({
    ok: true,
    phase: 'prepare',
    taskId: primary.id,
    cancelTaskId: pendingCancel.id,
    checkpointVersion: 1,
    checks: {
      optionalExtension: true,
      profileCheckpoint: true,
      repeatedCancel: true,
      synchronousMessageUnmarked: true,
      privateState: true,
    },
  }));
}

async function resume(settings) {
  const state = readStateFile(settings.statePath, settings.appOrigin, settings.token);
  const observations = [];
  const client = await createClient(settings, observations);
  await requireCardExtension(client);

  const syncReplay = requireTask(await client.sendMessage(synchronousRequest(state.sync.messageId), callOptions()),
    'resume.sync_replay');
  assert(syncReplay.status?.state === TaskState.TASK_STATE_COMPLETED
    && syncReplay.id === state.sync.taskId && syncReplay.contextId === state.sync.contextId,
  'resume.sync_replay_identity');

  let start = observations.length;
  let current = requireTask(await client.getTask({
    tenant: 'northline', id: state.primary.taskId, historyLength: 0,
  }, callOptions()), 'resume.get_primary');
  requireExtensionNegotiation(observations, start, 'resume.get_extension_negotiation');
  requireCheckpoint(current, TaskState.TASK_STATE_INPUT_REQUIRED, 'profile_validation', state.primary.checkpointVersion,
    'resume.primary_before_advance');
  assert(current.contextId === state.primary.contextId, 'resume.primary_context');

  const listed = await client.listTasks({
    tenant: 'northline', contextId: state.primary.contextId, pageSize: 20, includeArtifacts: true,
  }, callOptions());
  assert(listed.tasks.some((task) => task.id === state.primary.taskId), 'resume.list_primary');

  start = observations.length;
  const initialReplay = requireTask(await client.sendMessage(
    checkpointRequest({ messageId: state.primary.initialMessageId }), callOptions()), 'resume.initial_replay');
  requireExtensionNegotiation(observations, start, 'resume.initial_replay_negotiation');
  requireCheckpoint(initialReplay, TaskState.TASK_STATE_INPUT_REQUIRED, 'profile_validation', 1, 'resume.initial_replay_stable');
  assert(initialReplay.id === state.primary.taskId && initialReplay.contextId === state.primary.contextId,
    'resume.initial_replay_identity');

  await requireConflict(() => client.sendMessage(checkpointRequest({
    messageId: state.primary.initialMessageId,
    input: recommendationInput(14_999),
  }), callOptions()), undefined, undefined, 'resume.changed_initial_replay_conflict');

  await requireConflict(() => client.sendMessage(checkpointRequest({
    messageId: state.primary.versionConflictMessageId,
    taskId: state.primary.taskId,
    contextId: state.primary.contextId,
    expectedVersion: 2,
  }), callOptions()), 2, 1, 'resume.nonterminal_version_conflict');
  current = requireTask(await client.getTask({
    tenant: 'northline', id: state.primary.taskId, historyLength: 0,
  }, callOptions()), 'resume.get_after_version_conflict');
  requireCheckpoint(current, TaskState.TASK_STATE_INPUT_REQUIRED, 'profile_validation', 1,
    'resume.version_conflict_no_advance');

  const resumeRequest = checkpointRequest({
    messageId: state.primary.nextMessageId,
    taskId: state.primary.taskId,
    contextId: state.primary.contextId,
    expectedVersion: state.primary.checkpointVersion,
  });
  start = observations.length;
  current = requireTask(await client.sendMessage(resumeRequest, callOptions()), 'resume.advance');
  requireExtensionNegotiation(observations, start, 'resume.advance_negotiation');
  requireCheckpoint(current, TaskState.TASK_STATE_COMPLETED, 'proposals', 2, 'resume.proposals_checkpoint');
  requireProposalOutput(current);

  start = observations.length;
  const terminalReplay = requireTask(await client.sendMessage(resumeRequest, callOptions()), 'resume.terminal_replay');
  requireExtensionNegotiation(observations, start, 'resume.terminal_replay_negotiation');
  requireCheckpoint(terminalReplay, TaskState.TASK_STATE_COMPLETED, 'proposals', 2, 'resume.terminal_replay_stable');
  assert(terminalReplay.id === current.id, 'resume.terminal_replay_identity');

  const newTerminalRequest = checkpointRequest({
    messageId: randomUUID(),
    taskId: state.primary.taskId,
    contextId: state.primary.contextId,
    expectedVersion: 2,
  });
  await requireJsonRpcCode(() => client.sendMessage(newTerminalRequest, callOptions()), -32004,
    'resume.new_terminal_message_unsupported');
  await requireJsonRpcCode(() => client.sendMessage(newTerminalRequest, callOptions()), -32004,
    'resume.repeated_terminal_message_unsupported');
  const afterTerminalAttempts = requireTask(await client.getTask({
    tenant: 'northline', id: state.primary.taskId, historyLength: 0,
  }, callOptions()), 'resume.get_after_terminal_attempts');
  requireCheckpoint(afterTerminalAttempts, TaskState.TASK_STATE_COMPLETED, 'proposals', 2,
    'resume.terminal_attempts_no_change');

  const canceled = requireTask(await client.getTask({
    tenant: 'northline', id: state.cancel.taskId, historyLength: 0,
  }, callOptions()), 'resume.get_canceled');
  requireCheckpoint(canceled, TaskState.TASK_STATE_CANCELED, 'profile_validation', state.cancel.checkpointVersion,
    'resume.cancel_survives_restart');
  assert(canceled.contextId === state.cancel.contextId, 'resume.cancel_context');
  const repeatedCancel = requireTask(await client.cancelTask({ tenant: 'northline', id: state.cancel.taskId }, callOptions()),
    'resume.cancel_replay');
  requireCheckpoint(repeatedCancel, TaskState.TASK_STATE_CANCELED, 'profile_validation', state.cancel.checkpointVersion,
    'resume.cancel_replay_stable');

  console.log(JSON.stringify({
    ok: true,
    phase: 'resume',
    taskId: state.primary.taskId,
    cancelTaskId: state.cancel.taskId,
    checkpointVersion: 2,
    checks: {
      taskRetrieval: true,
      taskListing: true,
      synchronousReplay: true,
      initialReplay: true,
      changedPayloadConflict: true,
      explicitCheckpointAdvance: true,
      terminalReplay: true,
      nonterminalVersionConflict: true,
      cancelSurvivesRestart: true,
      repeatedCancel: true,
      newTerminalMessageUnsupported: true,
    },
  }));
}

async function main() {
  const phase = process.argv[2];
  const settings = loadSettings(phase);
  requireUnexpiredCredential(settings.tokenExpiresAt);
  if (phase === 'prepare') await prepare(settings);
  else await resume(settings);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    const code = error instanceof HarnessError ? error.code : 'A2A_HARNESS_FAILED';
    console.error(JSON.stringify({ ok: false, code }));
    process.exitCode = 1;
  });
}
