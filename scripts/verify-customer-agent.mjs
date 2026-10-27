#!/usr/bin/env node

import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const scriptDirectory = fileURLToPath(new URL('.', import.meta.url));
const repositoryRoot = realpathSync(resolve(scriptDirectory, '..'));
const stateFileValue = process.env.AMBASSADORS_CUSTOMER_AGENT_STATE_FILE;
const demoUrlValue = process.env.AMBASSADORS_DEMO_URL;
const checks = [];
const httpStatuses = {};
const mutationPaths = [];
const cookieName = 'ambassadors_demo_session';
let settings;
let mutationsAttempted = false;

class VerificationError extends Error {
  constructor(step, code = 'VERIFICATION_FAILED') {
    super(code);
    this.step = step;
    this.code = code;
  }
}

function verify(condition, step) {
  if (!condition) throw new VerificationError(step);
  checks.push(step);
}

function isInside(parent, candidate) {
  const path = relative(parent, candidate);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
}

function safeOrigin(value) {
  if (!value) throw new VerificationError('configuration.demo_url');
  let url;
  try { url = new URL(value); }
  catch { throw new VerificationError('configuration.demo_url'); }
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname.toLowerCase());
  verify(url.protocol === 'http:' && loopback && !url.username && !url.password
    && !url.search && !url.hash && (url.pathname === '/' || url.pathname === ''), 'configuration.loopback_http_only');
  return url.origin;
}

function safeStatePath(phase) {
  if (!stateFileValue || !isAbsolute(stateFileValue)) {
    throw new VerificationError('configuration.state_file_absolute');
  }
  const path = resolve(stateFileValue);
  const parent = dirname(path);
  let actualParent;
  try { actualParent = realpathSync(parent); }
  catch { throw new VerificationError('configuration.state_file_parent'); }
  if (isInside(repositoryRoot, actualParent)) throw new VerificationError('configuration.state_file_outside_repo');
  if (phase === 'prepare') {
    try {
      lstatSync(path);
      throw new VerificationError('prepare.state_file_must_not_exist');
    } catch (error) {
      if (error instanceof VerificationError) throw error;
      if (error?.code !== 'ENOENT') throw new VerificationError('prepare.state_file_access');
    }
  } else {
    let stat;
    try { stat = lstatSync(path); }
    catch { throw new VerificationError('resume.state_file_missing'); }
    if (!stat.isFile() || stat.isSymbolicLink()) throw new VerificationError('resume.state_file_regular');
    if (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600) {
      throw new VerificationError('resume.state_file_mode_600');
    }
    let actualFile;
    try { actualFile = realpathSync(path); }
    catch { throw new VerificationError('resume.state_file_read'); }
    if (isInside(repositoryRoot, actualFile)) throw new VerificationError('resume.state_file_outside_repo');
  }
  return path;
}

function loadSettings(phase) {
  if (!['prepare', 'resume'].includes(phase)) throw new VerificationError('configuration.phase');
  settings = {
    phase,
    appOrigin: safeOrigin(demoUrlValue),
    statePath: safeStatePath(phase),
  };
  verify(settings.appOrigin.startsWith('http://'), 'configuration.local_http');
  return settings;
}

function getSetCookies(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const value = headers.get('set-cookie');
  return value ? [value] : [];
}

function cookieHeader(jar) {
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}

function updateCookieJar(jar, headers) {
  for (const raw of getSetCookies(headers)) {
    const pair = raw.split(';', 1)[0].trim();
    const separator = pair.indexOf('=');
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1);
    const maxAge = raw.match(/(?:^|;)\s*max-age\s*=\s*(-?\d+)/i)?.[1];
    const expires = raw.match(/(?:^|;)\s*expires\s*=\s*([^;]+)/i)?.[1];
    const expired = (maxAge !== undefined && Number(maxAge) <= 0)
      || (expires !== undefined && Number.isFinite(Date.parse(expires)) && Date.parse(expires) <= Date.now());
    if (expired) jar.delete(name);
    else jar.set(name, value);
  }
}

async function request(label, method, path, { jar, body } = {}) {
  const target = new URL(path, settings.appOrigin);
  verify(target.origin === settings.appOrigin, `${label}.same_origin_request`);
  if (!['GET', 'HEAD'].includes(method)) {
    const allowedMutationPath = target.pathname === '/api/v1/demo/session'
      || target.pathname.startsWith('/api/v1/customer-agent/');
    verify(allowedMutationPath, `${label}.mutation_path_allowlist`);
    mutationPaths.push(target.pathname);
  }
  const headers = { accept: 'application/json', origin: settings.appOrigin };
  const cookie = jar ? cookieHeader(jar) : '';
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(target, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new VerificationError(`${label}.http`, 'LOCAL_SERVER_UNAVAILABLE');
  }
  httpStatuses[label] = response.status;
  if (jar) updateCookieJar(jar, response.headers);
  let envelope;
  try { envelope = await response.json(); }
  catch { throw new VerificationError(`${label}.json`); }
  const serialized = JSON.stringify(envelope);
  if (cookie && serialized.includes(cookie)) throw new VerificationError(`${label}.cookie_redaction`);
  return { response, envelope };
}

async function success(label, method, path, options = {}) {
  const { response, envelope } = await request(label, method, path, options);
  verify(response.status === 200 && envelope?.ok === true && envelope?.data !== undefined, `${label}.success`);
  return envelope.data;
}

async function expectedError(label, method, path, { expectedStatus, expectedCode, accepted = [], ...options } = {}) {
  const { response, envelope } = await request(label, method, path, options);
  const statusAndCodeAllowed = (response.status === expectedStatus
      && (expectedCode === undefined || envelope?.error?.code === expectedCode))
    || accepted.some(item => item.status === response.status && item.code === envelope?.error?.code);
  verify(statusAndCodeAllowed && envelope?.ok === false && envelope?.error?.code
    && !('data' in envelope), `${label}.expected_error`);
  return envelope.error.code;
}

async function localPersona(persona) {
  const jar = new Map();
  const { response, envelope } = await request(`demo_session_${persona}`, 'POST', '/api/v1/demo/session', {
    jar,
    body: { persona },
  });
  const expected = { maya: ['maya', 'customer', 'maya'], jordan: ['jordan', 'customer', 'jordan'] }[persona];
  verify(response.status === 200 && envelope?.ok === true
    && envelope?.data?.simulated === true
    && envelope.data.actorId === expected[0]
    && envelope.data.role === expected[1]
    && envelope.data.customerId === expected[2]
    && jar.has(cookieName), `demo_session_${persona}.local_fixture_proof`);
  return jar;
}

function key(label) {
  return `${label}-${randomUUID()}`;
}

function uuid(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function taskAction(surface, taskId, name, idempotencyKey) {
  const messages = surface.messages;
  const create = messages.find(message => message?.createSurface)?.createSurface;
  const update = messages.find(message => message?.updateComponents)?.updateComponents;
  const button = update?.components?.find(item => item.component === 'Button' && item.action?.event?.name === name);
  if (!create?.surfaceId || !button?.id || surface.taskId !== taskId
      || !Number.isInteger(surface.expectedVersion)) {
    throw new VerificationError('a2ui.surface_action_binding');
  }
  return {
    idempotencyKey,
    message: {
      version: 'v0.9.1',
      action: {
        name,
        surfaceId: create.surfaceId,
        sourceComponentId: button.id,
        timestamp: new Date().toISOString(),
        context: { taskId, expectedVersion: surface.expectedVersion },
      },
    },
  };
}

function taskActionFromMessage(surface, taskId, name, idempotencyKey, overrides = {}) {
  const input = taskAction(surface, taskId, name, idempotencyKey);
  return {
    ...input,
    message: { ...input.message, action: { ...input.message.action, ...overrides } },
  };
}

async function createTaskSurface(taskId, jar, label) {
  const surface = await success(`${label}.surface`, 'GET', `/api/v1/customer-agent/tasks/${taskId}/surface`, { jar });
  verify(surface.taskId === taskId && Number.isInteger(surface.expectedVersion)
    && surface.messages?.[0]?.version === 'v0.9.1'
    && surface.messages?.[1]?.version === 'v0.9.1', `${label}.surface_shape`);
  return surface;
}

async function bootstrap(jar, persona) {
  const idempotencyKey = key(`customer-agent-bootstrap-${persona}`);
  mutationsAttempted = true;
  const first = await success(`bootstrap_${persona}`, 'POST', '/api/v1/customer-agent/bootstrap', {
    jar, body: { idempotencyKey },
  });
  const replay = await success(`bootstrap_${persona}_replay`, 'POST', '/api/v1/customer-agent/bootstrap', {
    jar, body: { idempotencyKey },
  });
  verify(uuid(first.id) && first.customerId === persona && first.status === 'active'
    && isDeepStrictEqual(first, replay), `bootstrap_${persona}.idempotent_stable_identity`);
  return first;
}

async function prepare() {
  const mayaJar = await localPersona('maya');
  const jordanJar = await localPersona('jordan');
  const mayaAgent = await bootstrap(mayaJar, 'maya');
  const jordanAgent = await bootstrap(jordanJar, 'jordan');
  verify(mayaAgent.id !== jordanAgent.id, 'customer_agents.distinct_customers');

  mutationsAttempted = true;
  const consent = await success('memory_consent_grant', 'POST', '/api/v1/customer-agent/memory-consents', {
    jar: mayaJar,
    body: { purpose: 'recommendations', expiresInSeconds: 3600, idempotencyKey: key('memory-consent') },
  });
  verify(uuid(consent.id) && consent.agentId === mayaAgent.id && consent.purpose === 'recommendations'
    && typeof consent.expiresAt === 'string', 'memory_consent.explicit_scoped_grant');

  const memorySaveKey = key('memory-save');
  const firstMemory = await success('memory_save', 'POST', '/api/v1/customer-agent/memories', {
    jar: mayaJar,
    body: { consentId: consent.id, key: 'preferred_styles', value: ['minimal'], idempotencyKey: memorySaveKey },
  });
  verify(uuid(firstMemory.id) && uuid(firstMemory.provenance?.receiptId)
    && firstMemory.agentId === mayaAgent.id && firstMemory.consentId === consent.id
    && firstMemory.provenance?.kind === 'customer_confirmation'
    && firstMemory.provenance?.actorId === 'maya', 'memory_save.persisted_provenance');

  const memoryCorrectionKey = key('memory-correct');
  const correctedMemory = await success('memory_correct', 'POST', '/api/v1/customer-agent/memories', {
    jar: mayaJar,
    body: { consentId: consent.id, key: 'preferred_styles', value: ['classic'], supersedesId: firstMemory.id,
      idempotencyKey: memoryCorrectionKey },
  });
  verify(uuid(correctedMemory.id) && correctedMemory.id !== firstMemory.id
    && correctedMemory.revision === 2 && correctedMemory.supersedesId === firstMemory.id
    && correctedMemory.provenance?.kind === 'customer_confirmation'
    && uuid(correctedMemory.provenance?.receiptId), 'memory_correction.versioned');

  mutationsAttempted = true;
  const mayaTask = await success('task_create_maya', 'POST', '/api/v1/customer-agent/tasks', {
    jar: mayaJar,
    body: { kind: 'prepare_recommendations', idempotencyKey: key('task-create-maya') },
  });
  const jordanTask = await success('task_create_jordan', 'POST', '/api/v1/customer-agent/tasks', {
    jar: jordanJar,
    body: { kind: 'prepare_recommendations', idempotencyKey: key('task-create-jordan') },
  });
  verify(uuid(mayaTask.id) && uuid(jordanTask.id) && mayaTask.state === 'queued'
    && mayaTask.version === 0 && mayaTask.checkpoint?.step === 'queued'
    && jordanTask.customerId === 'jordan', 'task_create.queued_customer_scoped');

  const initialSurface = await createTaskSurface(mayaTask.id, mayaJar, 'a2ui_prepare');
  const validInitialAction = taskAction(initialSurface, mayaTask.id, 'resume_task', key('resume-profile'));
  const badAction = taskActionFromMessage(initialSurface, mayaTask.id, 'resume_task', key('unknown-component'), {
    sourceComponentId: 'title',
  });
  await expectedError('a2ui_unknown_component', 'POST', `/api/v1/customer-agent/tasks/${mayaTask.id}/actions`, {
    expectedStatus: 400, expectedCode: 'INVALID_INPUT', jar: mayaJar, body: badAction,
  });
  const unknownAction = taskActionFromMessage(initialSurface, mayaTask.id, 'resume_task', key('unknown-action'), {
    name: 'place_order',
  });
  await expectedError('a2ui_unknown_action', 'POST', `/api/v1/customer-agent/tasks/${mayaTask.id}/actions`, {
    expectedStatus: 400, expectedCode: 'INVALID_INPUT', jar: mayaJar, body: unknownAction,
  });
  await expectedError('a2ui_forged_foreign_context', 'POST', `/api/v1/customer-agent/tasks/${mayaTask.id}/actions`, {
    expectedStatus: 403, expectedCode: 'UNAUTHORIZED', jar: mayaJar,
    body: taskActionFromMessage(initialSurface, mayaTask.id, 'resume_task', key('forged-context'), {
      context: { taskId: jordanTask.id, expectedVersion: initialSurface.expectedVersion },
    }),
  });
  await expectedError('cross_customer_get_task', 'GET', `/api/v1/customer-agent/tasks/${mayaTask.id}`, {
    expectedStatus: 403, expectedCode: 'UNAUTHORIZED', accepted: [{ status: 404, code: 'NOT_FOUND' }], jar: jordanJar,
  });
  await expectedError('cross_customer_get_surface', 'GET', `/api/v1/customer-agent/tasks/${mayaTask.id}/surface`, {
    expectedStatus: 403, expectedCode: 'UNAUTHORIZED', accepted: [{ status: 404, code: 'NOT_FOUND' }], jar: jordanJar,
  });
  await expectedError('cross_customer_action', 'POST', `/api/v1/customer-agent/tasks/${mayaTask.id}/actions`, {
    expectedStatus: 403, expectedCode: 'UNAUTHORIZED', accepted: [{ status: 404, code: 'NOT_FOUND' }], jar: jordanJar,
    body: validInitialAction,
  });
  const stillQueued = await success('task_after_denied_actions', 'GET', `/api/v1/customer-agent/tasks/${mayaTask.id}`, { jar: mayaJar });
  verify(stillQueued.state === 'queued' && stillQueued.version === 0, 'a2ui_denials_no_task_mutation');

  const actionKey = validInitialAction.idempotencyKey;
  mutationsAttempted = true;
  const running = await success('a2ui_resume_profile', 'POST', `/api/v1/customer-agent/tasks/${mayaTask.id}/actions`, {
    jar: mayaJar, body: validInitialAction,
  });
  verify(running.id === mayaTask.id && running.state === 'running' && running.version === 1
    && running.checkpoint?.step === 'profile_loaded', 'task_resume_action.profile_loaded');
  const replay = await success('a2ui_resume_profile_replay', 'POST', `/api/v1/customer-agent/tasks/${mayaTask.id}/actions`, {
    jar: mayaJar, body: validInitialAction,
  });
  verify(isDeepStrictEqual(replay, running), 'task_resume_action.idempotent_replay');
  await expectedError('a2ui_resume_old_version_new_key', 'POST', `/api/v1/customer-agent/tasks/${mayaTask.id}/actions`, {
    expectedStatus: 409, expectedCode: 'CONFLICT', jar: mayaJar,
    body: { ...validInitialAction, idempotencyKey: key('resume-profile-stale') },
  });
  const persisted = await success('task_after_prepare', 'GET', `/api/v1/customer-agent/tasks/${mayaTask.id}`, { jar: mayaJar });
  verify(persisted.state === 'running' && persisted.version === 1
    && persisted.checkpoint?.step === 'profile_loaded', 'task_prepare.persisted_checkpoint');

  const savedState = {
    schemaVersion: 1,
    mode: 'LOCAL_SQL_HTTP_FIXTURE',
    appOrigin: settings.appOrigin,
    preparedAt: new Date().toISOString(),
    maya: {
      agentId: mayaAgent.id,
      consentId: consent.id,
      firstMemoryId: firstMemory.id,
      firstMemoryReceiptId: firstMemory.provenance.receiptId,
      correctedMemoryId: correctedMemory.id,
      correctedMemoryReceiptId: correctedMemory.provenance.receiptId,
      memorySaveKey,
      memoryCorrectionKey,
      memoryCorrectionSupersedesId: firstMemory.id,
      taskId: mayaTask.id,
      taskVersion: persisted.version,
      taskStep: persisted.checkpoint.step,
    },
    jordan: { agentId: jordanAgent.id },
    checks,
  };
  const serializedState = JSON.stringify(savedState);
  verify(!serializedState.includes('minimal') && !serializedState.includes('classic')
    && ![...mayaJar.values(), ...jordanJar.values()].some(value => serializedState.includes(value))
    && !/access.?token|refresh.?token|authorization.?token|password|cookie|secret/i.test(serializedState),
  'statefile_material_nonsecret');
  savedState.checks = checks;
  writeState(savedState);
  return {
    identities: { mayaAgentId: mayaAgent.id, jordanAgentId: jordanAgent.id },
    task: { id: mayaTask.id, state: persisted.state, version: persisted.version, step: persisted.checkpoint.step },
    memories: { firstId: firstMemory.id, firstReceiptId: firstMemory.provenance.receiptId,
      correctedId: correctedMemory.id, correctedReceiptId: correctedMemory.provenance.receiptId },
  };
}

function readState() {
  let data;
  try { data = JSON.parse(readFileSync(settings.statePath, 'utf8')); }
  catch { throw new VerificationError('resume.state_file_json'); }
  const topKeys = ['schemaVersion', 'mode', 'appOrigin', 'preparedAt', 'maya', 'jordan', 'checks'];
  const mayaKeys = ['agentId', 'consentId', 'firstMemoryId', 'firstMemoryReceiptId', 'correctedMemoryId',
    'correctedMemoryReceiptId', 'memorySaveKey', 'memoryCorrectionKey', 'memoryCorrectionSupersedesId',
    'taskId', 'taskVersion', 'taskStep'];
  const checkKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
    && isDeepStrictEqual(Object.keys(value).sort(), [...keys].sort());
  verify(checkKeys(data, topKeys) && data.schemaVersion === 1 && data.mode === 'LOCAL_SQL_HTTP_FIXTURE'
    && data.appOrigin === settings.appOrigin && checkKeys(data.maya, mayaKeys)
    && checkKeys(data.jordan, ['agentId']) && Array.isArray(data.checks)
    && data.checks.every(item => typeof item === 'string'), 'resume.state_file_schema');
  for (const id of [data.maya.agentId, data.maya.consentId, data.maya.firstMemoryId, data.maya.firstMemoryReceiptId,
    data.maya.correctedMemoryId, data.maya.correctedMemoryReceiptId, data.maya.memoryCorrectionSupersedesId,
    data.maya.taskId, data.jordan.agentId]) {
    verify(uuid(id), 'resume.state_file_ids');
  }
  verify(Number.isInteger(data.maya.taskVersion) && data.maya.taskStep === 'profile_loaded', 'resume.state_file_checkpoint');
  verify(typeof data.maya.memorySaveKey === 'string' && data.maya.memorySaveKey.length >= 8
    && typeof data.maya.memoryCorrectionKey === 'string' && data.maya.memoryCorrectionKey.length >= 8,
  'resume.state_file_idempotency_keys');
  verify(data.maya.memoryCorrectionSupersedesId === data.maya.firstMemoryId, 'resume.state_file_correction_binding');
  const secretKey = /access.?token|refresh.?token|authorization.?token|password|cookie|secret/i;
  function containsSecretKey(value) {
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([name, child]) => secretKey.test(name) || containsSecretKey(child));
  }
  verify(!containsSecretKey(data), 'resume.state_file_no_credentials');
  return data;
}

function writeState(data) {
  const stateText = `${JSON.stringify(data, null, 2)}\n`;
  const fd = openSync(settings.statePath, 'wx', 0o600);
  try {
    writeSync(fd, stateText, null, 'utf8');
    chmodSync(settings.statePath, 0o600);
    const stat = fstatSync(fd);
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
      throw new VerificationError('prepare.state_file_mode_600');
    }
  } catch (error) {
    try { unlinkSync(settings.statePath); } catch {}
    if (error instanceof VerificationError) throw error;
    throw new VerificationError('prepare.state_file_write');
  } finally {
    closeSync(fd);
  }
}

async function resume() {
  const state = readState();
  const mayaJar = await localPersona('maya');
  const jordanJar = await localPersona('jordan');
  const mayaAgent = await bootstrap(mayaJar, 'maya');
  const jordanAgent = await bootstrap(jordanJar, 'jordan');
  verify(mayaAgent.id === state.maya.agentId && jordanAgent.id === state.jordan.agentId,
    'restart.stable_customer_agent_ids');

  const brain = await success('brain_after_restart', 'GET', '/api/v1/customer-agent/brain', { jar: mayaJar });
  const memory = brain.memories?.find(item => item.id === state.maya.correctedMemoryId);
  verify(brain.agent?.id === state.maya.agentId && brain.agent?.customerId === 'maya'
    && memory?.agentId === state.maya.agentId && memory?.consentId === state.maya.consentId
    && memory?.key === 'preferred_styles' && memory?.value?.length === 1 && memory.value[0] === 'classic'
    && memory?.revision === 2 && memory?.supersedesId === state.maya.firstMemoryId
    && memory?.provenance?.kind === 'customer_confirmation' && memory?.provenance?.actorId === 'maya'
    && memory?.provenance?.receiptId === state.maya.correctedMemoryReceiptId, 'restart.persisted_memory_and_provenance');

  const taskBefore = await success('task_after_restart', 'GET', `/api/v1/customer-agent/tasks/${state.maya.taskId}`, { jar: mayaJar });
  verify(taskBefore.state === 'running' && taskBefore.version === state.maya.taskVersion
    && taskBefore.checkpoint?.step === state.maya.taskStep && !taskBefore.checkpoint?.proposals,
    'restart.persisted_task_checkpoint');

  const surface = await createTaskSurface(state.maya.taskId, mayaJar, 'a2ui_resume');
  const action = taskAction(surface, state.maya.taskId, 'resume_task', key('resume-proposals'));
  mutationsAttempted = true;
  const ready = await success('a2ui_resume_proposals', 'POST', `/api/v1/customer-agent/tasks/${state.maya.taskId}/actions`, {
    jar: mayaJar, body: action,
  });
  const proposalResponse = ready.checkpoint?.proposals;
  verify(ready.state === 'input_required' && ready.version === state.maya.taskVersion + 1
    && ready.checkpoint?.step === 'proposals_ready'
    && proposalResponse?.requiresCustomerApproval === true && proposalResponse?.simulated === true
    && Array.isArray(proposalResponse.proposals), 'task_resume.frozen_approval_proposals');
  const budget = Number(brain.profile?.budgetCents);
  verify(Number.isFinite(budget) && proposalResponse.proposals.every(proposal =>
    typeof proposal.productId === 'string'
    && Number.isInteger(proposal.priceCents) && proposal.priceCents > 0 && proposal.priceCents <= budget
    && typeof proposal.rationale === 'string' && proposal.rationale.length > 0), 'task_resume.server_price_budget');
  const readyReplay = await success('a2ui_resume_proposals_replay', 'POST', `/api/v1/customer-agent/tasks/${state.maya.taskId}/actions`, {
    jar: mayaJar, body: action,
  });
  verify(isDeepStrictEqual(readyReplay, ready), 'task_resume.proposal_idempotent_replay');

  const cancelSurface = await createTaskSurface(state.maya.taskId, mayaJar, 'a2ui_cancel');
  const cancelAction = taskAction(cancelSurface, state.maya.taskId, 'cancel_task', key('cancel-task'));
  const canceled = await success('a2ui_cancel_task', 'POST', `/api/v1/customer-agent/tasks/${state.maya.taskId}/actions`, {
    jar: mayaJar, body: cancelAction,
  });
  verify(canceled.state === 'canceled' && canceled.version === ready.version + 1
    && canceled.checkpoint?.step === 'queued' && !canceled.checkpoint?.proposals, 'task_cancel.current_version');

  mutationsAttempted = true;
  const revoked = await success('memory_consent_revoke', 'POST',
    `/api/v1/customer-agent/memory-consents/${state.maya.consentId}/revoke`, {
      jar: mayaJar, body: { idempotencyKey: key('memory-revoke') },
    });
  verify(revoked.id === state.maya.consentId && revoked.agentId === state.maya.agentId
    && typeof revoked.revokedAt === 'string', 'memory_consent.revoked');
  const brainAfterRevoke = await success('brain_after_revoke', 'GET', '/api/v1/customer-agent/brain', { jar: mayaJar });
  verify(brainAfterRevoke.memories?.length === 0, 'memory_revoke.no_longer_readable');
  await expectedError('memory_save_replay_after_revoke', 'POST', '/api/v1/customer-agent/memories', {
    expectedStatus: 403, expectedCode: 'CONSENT_REQUIRED', jar: mayaJar,
    body: { consentId: state.maya.consentId, key: 'preferred_styles', value: ['minimal'],
      idempotencyKey: state.maya.memorySaveKey },
  });
  await expectedError('memory_correction_replay_after_revoke', 'POST', '/api/v1/customer-agent/memories', {
    expectedStatus: 403, expectedCode: 'CONSENT_REQUIRED', jar: mayaJar,
    body: { consentId: state.maya.consentId, key: 'preferred_styles', value: ['classic'],
      supersedesId: state.maya.memoryCorrectionSupersedesId, idempotencyKey: state.maya.memoryCorrectionKey },
  });
  const taskAfterRevoke = await success('task_after_revoke', 'GET', `/api/v1/customer-agent/tasks/${state.maya.taskId}`, { jar: mayaJar });
  verify(taskAfterRevoke.state === 'canceled' && taskAfterRevoke.version === canceled.version
    && taskAfterRevoke.checkpoint?.step === 'queued' && !taskAfterRevoke.checkpoint?.proposals,
    'memory_revoke.preserves_cancellation_without_proposals');

  const oldAdvanceReplay = await success('a2ui_old_advance_replay_after_cancel_and_revoke', 'POST',
    `/api/v1/customer-agent/tasks/${state.maya.taskId}/actions`, {
      jar: mayaJar, body: action,
    });
  verify(oldAdvanceReplay.state === 'canceled' && oldAdvanceReplay.version === canceled.version
    && oldAdvanceReplay.checkpoint?.step === 'queued' && !oldAdvanceReplay.checkpoint?.proposals,
    'memory_revoke.scrubs_canceled_task_advance_receipt');
  const canceledReplay = await success('a2ui_cancel_task_replay', 'POST', `/api/v1/customer-agent/tasks/${state.maya.taskId}/actions`, {
    jar: mayaJar, body: cancelAction,
  });
  verify(isDeepStrictEqual(canceledReplay, canceled), 'task_cancel.idempotent_replay');
  const finalTask = await success('task_after_cancel', 'GET', `/api/v1/customer-agent/tasks/${state.maya.taskId}`, { jar: mayaJar });
  verify(finalTask.state === 'canceled' && finalTask.version === canceled.version
    && finalTask.checkpoint?.step === 'queued', 'task_cancel.persisted');
  verify(mutationsAttempted && mutationPaths.length > 0
    && mutationPaths.every(path => path === '/api/v1/demo/session' || path.startsWith('/api/v1/customer-agent/')),
  'harness.no_commerce_mutations');

  return {
    identities: { mayaAgentId: state.maya.agentId, jordanAgentId: state.jordan.agentId },
    task: { id: state.maya.taskId, state: finalTask.state, version: finalTask.version,
      proposalCount: proposalResponse.proposals.length },
    memory: { consentId: state.maya.consentId, revoked: true, correctedMemoryId: state.maya.correctedMemoryId },
  };
}

async function run() {
  const phase = process.argv[2] === '--phase' ? process.argv[3] : undefined;
  loadSettings(phase);
  const result = phase === 'prepare' ? await prepare() : await resume();
  process.stdout.write(`${JSON.stringify({
    status: 'PASSED',
    mode: 'LOCAL_SQL_HTTP_FIXTURE',
    phase,
    appOrigin: settings.appOrigin,
    httpStatuses,
    mutationPaths,
    checks,
    result,
  }, null, 2)}\n`);
}

run().catch(error => {
  const safe = error instanceof VerificationError ? error : new VerificationError('verification.internal');
  process.stdout.write(`${JSON.stringify({
    status: 'FAILED',
    mode: 'LOCAL_SQL_HTTP_FIXTURE',
    phase: process.argv[2] === '--phase' ? process.argv[3] : null,
    step: safe.step,
    code: safe.code,
    sideEffectsMayExist: mutationsAttempted,
    httpStatuses,
    mutationPaths,
    checks,
  }, null, 2)}\n`);
  process.exitCode = 1;
});
