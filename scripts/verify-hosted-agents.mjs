#!/usr/bin/env node

import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { Client, SdkError, SdkErrorCode, SdkHttpError, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const execFileAsync = promisify(execFile);
const accessCookie = 'ambassadors_auth_access';
const refreshCookie = 'ambassadors_auth_refresh';
const executionId = randomUUID().replaceAll('-', '').slice(0, 16);
const checks = [];
const liveSessions = new Map();
const issuedGrants = [];

class VerificationError extends Error {
  constructor(step, status, diagnostic) {
    super('Hosted agent verification failed.');
    this.step = step;
    this.status = status;
    this.diagnostic = diagnostic;
  }
}

function verify(condition, step, status) {
  if (!condition) throw new VerificationError(step, status);
  checks.push(step);
}

function classifyThrownError(error) {
  const knownTypes = new Set(['AbortError', 'Error', 'InvalidParamsError', 'InvalidRequestError', 'McpError', 'ProtocolError', 'TimeoutError', 'TypeError']);
  const knownCodes = new Set([
    ...Object.values(SdkErrorCode),
    'ABORT_ERR', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'INTERNAL_ERROR', 'INVALID_PARAMS', 'UNAUTHORIZED',
  ]);

  function classifyNode(candidate, depth = 0) {
    if (!candidate || typeof candidate !== 'object') return { type: 'UnknownError' };
    const type = candidate instanceof SdkHttpError ? 'SdkHttpError'
      : candidate instanceof SdkError ? 'SdkError'
        : candidate instanceof Error && knownTypes.has(candidate.name) ? candidate.name : 'UnknownError';
    const rawCode = candidate.code;
    const code = Number.isSafeInteger(rawCode)
      || (typeof rawCode === 'string' && knownCodes.has(rawCode)) ? rawCode : undefined;
    const status = candidate instanceof SdkHttpError && Number.isInteger(candidate.status)
      && candidate.status >= 100 && candidate.status <= 599 ? candidate.status : undefined;
    const result = {
      type,
      ...(code === undefined ? {} : { code }),
      ...(status === undefined ? {} : { status }),
    };
    if (depth < 2 && 'cause' in candidate && candidate.cause !== undefined) {
      result.cause = classifyNode(candidate.cause, depth + 1);
    }
    return result;
  }

  return classifyNode(error);
}

function isInside(parent, candidate) {
  const rel = relative(parent, candidate);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

function loadSettings() {
  const projectRef = process.env.AMBASSADORS_EXPECTED_PROJECT_REF;
  const credentialsPath = process.env.AMBASSADORS_HOSTED_USERS_FILE || process.env.AMBASSADORS_AUTH_CREDENTIALS_FILE;
  if (!projectRef || !/^[a-z0-9]{20}$/.test(projectRef)) throw new VerificationError('configuration.project_ref');
  if (!credentialsPath) throw new VerificationError('configuration.credentials_file');

  const absolutePath = resolve(credentialsPath);
  let credentialFile;
  try {
    const actualPath = realpathSync(absolutePath);
    if (isInside(realpathSync(root), actualPath)) throw new VerificationError('configuration.credentials_outside_repo');
    const fileStat = statSync(actualPath);
    if (process.platform !== 'win32' && (fileStat.mode & 0o077) !== 0) throw new VerificationError('configuration.credentials_mode');
    credentialFile = JSON.parse(readFileSync(actualPath, 'utf8'));
  } catch (error) {
    if (error instanceof VerificationError) throw error;
    throw new VerificationError('configuration.credentials_read');
  }

  const expectedActors = ['jordan', 'manager_demo', 'maya', 'operator_demo', 'priya'];
  const actors = credentialFile?.users && typeof credentialFile.users === 'object'
    ? Object.keys(credentialFile.users).sort()
    : [];
  verify(isDeepStrictEqual(actors, expectedActors), 'configuration.credentials_actors');
  verify(credentialFile.projectRef === projectRef, 'configuration.credentials_project_ref');

  let supabaseUrl;
  try { supabaseUrl = new URL(credentialFile.supabaseUrl); }
  catch { throw new VerificationError('configuration.credentials_project_url'); }
  verify(supabaseUrl.protocol === 'https:' && supabaseUrl.hostname === `${projectRef}.supabase.co`
    && !supabaseUrl.port && !supabaseUrl.username && !supabaseUrl.password
    && supabaseUrl.pathname === '/' && !supabaseUrl.search && !supabaseUrl.hash,
  'configuration.credentials_project_url');
  for (const actor of expectedActors) {
    const user = credentialFile.users[actor];
    verify(typeof user?.email === 'string' && Boolean(user.email)
      && typeof user?.password === 'string' && Boolean(user.password), `configuration.credentials_${actor}`);
  }

  const appUrl = process.env.AMBASSADORS_DEMO_URL || process.env.AMBASSADORS_APP_ORIGIN || 'http://127.0.0.1:3008';
  let app;
  try { app = new URL(appUrl); }
  catch { throw new VerificationError('configuration.app_url'); }
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(app.hostname.toLowerCase());
  verify((app.protocol === 'https:' || (app.protocol === 'http:' && loopback))
    && !app.username && !app.password && !app.search && !app.hash
    && (app.pathname === '/' || app.pathname === ''), 'configuration.app_url');
  if (process.env.AMBASSADORS_APP_ORIGIN) {
    let configuredOrigin;
    try { configuredOrigin = new URL(process.env.AMBASSADORS_APP_ORIGIN); }
    catch { throw new VerificationError('configuration.app_origin'); }
    verify(configuredOrigin.origin === app.origin, 'configuration.app_origin_match');
  }
  return { projectRef, credentialFile, appOrigin: app.origin, secure: app.protocol === 'https:' };
}

function getSetCookies(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const value = headers.get('set-cookie');
  return value ? value.split(/,(?=\s*[^;,=]+=[^;,]*)/) : [];
}

function updateCookieJar(jar, setCookies) {
  for (const raw of setCookies) {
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

function cookieHeader(jar) {
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}

function verifyCookiePolicy(setCookies, secure) {
  const names = setCookies.map(raw => raw.split(';', 1)[0].split('=', 1)[0].trim()).sort();
  verify(isDeepStrictEqual(names, [accessCookie, refreshCookie].sort()), 'auth.cookie_names');
  for (const raw of setCookies) {
    verify(/(?:^|;)\s*httponly(?:;|$)/i.test(raw), 'auth.cookie_httponly');
    verify(/(?:^|;)\s*samesite\s*=\s*strict(?:;|$)/i.test(raw), 'auth.cookie_samesite_strict');
    verify(/(?:^|;)\s*path\s*=\s*\/api\/v1(?:;|$)/i.test(raw), 'auth.cookie_path');
    verify(!/(?:^|;)\s*domain\s*=/i.test(raw), 'auth.cookie_host_only');
    if (secure) verify(/(?:^|;)\s*secure(?:;|$)/i.test(raw), 'auth.cookie_secure');
  }
}

function verifyExpiredCookiePolicy(setCookies, secure) {
  verifyCookiePolicy(setCookies, secure);
  for (const raw of setCookies) {
    const maxAge = raw.match(/(?:^|;)\s*max-age\s*=\s*(-?\d+)/i)?.[1];
    const expires = raw.match(/(?:^|;)\s*expires\s*=\s*([^;]+)/i)?.[1];
    verify((maxAge !== undefined && Number(maxAge) <= 0)
      || (expires !== undefined && Number.isFinite(Date.parse(expires)) && Date.parse(expires) <= Date.now()),
    'auth.cleanup.cookie_expired');
  }
}

async function apiRequest(label, origin, method, path, { jar, body } = {}) {
  const headers = { accept: 'application/json', origin };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const cookie = jar ? cookieHeader(jar) : '';
  if (cookie) headers.cookie = cookie;

  let response;
  try {
    response = await fetch(new URL(path, origin), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new VerificationError(`${label}.network`);
  }
  const setCookies = getSetCookies(response.headers);
  if (jar) updateCookieJar(jar, setCookies);
  let envelope;
  try { envelope = await response.json(); }
  catch { throw new VerificationError(`${label}.json`, response.status); }
  return { status: response.status, envelope, setCookies };
}

async function successfulApi(label, origin, method, path, options = {}, expectedStatus = 200) {
  const result = await apiRequest(label, origin, method, path, options);
  verify(result.status === expectedStatus && result.envelope?.ok === true, `${label}.success`, result.status);
  return result.envelope.data;
}

function verifySession(data, actor) {
  verify(data?.actorId === actor && data?.role === 'customer' && data?.customerId === actor
    && data?.orgId === 'northline' && data?.simulated === false
    && typeof data?.expiresAt === 'number' && data.expiresAt > Date.now(), `auth.${actor}.session`);
}

function idempotencyKey(name) {
  return `hosted-agent-${executionId}-${name}`;
}

async function runOfficialVerifier(scriptName, appOrigin, token) {
  const env = {
    PATH: process.env.PATH || '',
    NODE_ENV: process.env.NODE_ENV,
    AMBASSADORS_DEMO_URL: appOrigin,
    AMBASSADORS_AGENT_TOKEN: token,
    AMBASSADORS_AGENT_CUSTOMER_ID: 'maya',
  };
  let stdout;
  try {
    ({ stdout } = await execFileAsync(process.execPath, [resolve(root, 'scripts', scriptName)], {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 90_000,
      maxBuffer: 1_000_000,
    }));
  } catch {
    throw new VerificationError(`protocol.${scriptName}.failed`);
  }
  try { return JSON.parse(stdout.trim()); }
  catch { throw new VerificationError(`protocol.${scriptName}.summary`); }
}

function makeMcpConnection(appOrigin, token, statuses = []) {
  const endpoint = new URL('/api/mcp', appOrigin);
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (input, init = {}) => {
      const response = await fetch(input, { ...init, signal: init.signal ?? AbortSignal.timeout(15_000) });
      statuses.push(response.status);
      return response;
    },
  });
  const client = new Client({ name: 'ambassadors-hosted-agent-verifier', version: '1.0.0' }, {
    versionNegotiation: { mode: { pin: '2026-07-28' } },
  });
  return { client, transport, statuses };
}

async function closeMcp(connection) {
  try { await connection.client.close(); } catch { /* no initialized session */ }
  try { await connection.transport.close(); } catch { /* already closed */ }
}

function toolValue(result, step) {
  const value = result?.structuredContent;
  verify(result?.isError !== true && value && typeof value === 'object' && value.ok === true, step);
  return value.data;
}

function verifyToolError(result, code, step) {
  const value = result?.structuredContent;
  verify(result?.isError === true && value?.ok === false && value?.error?.code === code, step);
}

async function rawProtocolPost(path, appOrigin, token) {
  try {
    return await fetch(new URL(path, appOrigin), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, origin: appOrigin, 'content-type': 'application/json' },
      body: '{',
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new VerificationError(`revocation.${path.slice(1).replaceAll('/', '_')}.network`);
  }
}

async function revokeGrant(settings, grant, idempotency) {
  const result = await successfulApi('delegation.cleanup', settings.appOrigin, 'POST',
    `/api/v1/agent-delegations/${encodeURIComponent(grant.id)}/revoke`, {
      jar: grant.jar,
      body: { idempotencyKey: idempotency },
    });
  verify(result?.id === grant.id && result?.revoked === true, 'delegation.cleanup.result');
  grant.revoked = true;
}

async function bestEffortCleanup(settings, requireComplete = false) {
  let complete = true;
  for (const grant of issuedGrants) {
    if (grant.revoked) continue;
    try {
      await revokeGrant(settings, grant, idempotencyKey(`cleanup-${grant.id}`));
    } catch {
      complete = false;
    }
  }
  for (const jar of liveSessions.values()) {
    if (!cookieHeader(jar)) continue;
    try {
      const result = await apiRequest('auth.cleanup.logout', settings.appOrigin, 'POST', '/api/v1/auth/logout', { jar, body: {} });
      if (requireComplete) {
        verify(result.status === 200 && result.envelope?.ok === true && result.envelope?.data?.signedOut === true,
          'auth.cleanup.logout', result.status);
        verifyExpiredCookiePolicy(result.setCookies, settings.secure);
        verify(cookieHeader(jar) === '', 'auth.cleanup.jar_cleared');
      }
    } catch {
      complete = false;
    }
  }
  if (requireComplete && !complete) throw new VerificationError('cleanup.complete');
}

async function run(settings) {
  for (const actor of ['maya', 'jordan']) {
    const jar = new Map();
    liveSessions.set(actor, jar);
    const login = await apiRequest(`auth.login.${actor}`, settings.appOrigin, 'POST', '/api/v1/auth/login', {
      jar,
      body: { email: settings.credentialFile.users[actor].email, password: settings.credentialFile.users[actor].password },
    });
    verify(login.status === 200 && login.envelope?.ok === true, `auth.login.${actor}`, login.status);
    verifySession(login.envelope.data, actor);
    verifyCookiePolicy(login.setCookies, settings.secure);
    const session = await successfulApi(`auth.session.${actor}`, settings.appOrigin, 'GET', '/api/v1/auth/session', { jar });
    verifySession(session, actor);
  }

  const maya = liveSessions.get('maya');
  const jordan = liveSessions.get('jordan');
  const readonlyInput = { allowPurchases: false, expiresInSeconds: 600, idempotencyKey: idempotencyKey('readonly-issue') };
  const readonlyGrant = await successfulApi('delegation.readonly.issue', settings.appOrigin, 'POST', '/api/v1/agent-delegations', { jar: maya, body: readonlyInput });
  if (typeof readonlyGrant?.id === 'string' && typeof readonlyGrant?.token === 'string') {
    issuedGrants.push({ id: readonlyGrant.id, token: readonlyGrant.token, jar: maya, revoked: false });
  }
  verify(readonlyGrant?.customerId === 'maya' && readonlyGrant.allowPurchases === false
    && typeof readonlyGrant.id === 'string' && /^amb_[a-f0-9]{64}$/.test(readonlyGrant.token), 'delegation.readonly.shape');
  const readonlyExpiry = Date.parse(readonlyGrant.expiresAt);
  verify(Number.isFinite(readonlyExpiry) && readonlyExpiry > Date.now() && readonlyExpiry <= Date.now() + 610_000,
    'delegation.readonly.expiry');
  const readonlyReplay = await apiRequest('delegation.readonly.replay', settings.appOrigin, 'POST', '/api/v1/agent-delegations', { jar: maya, body: readonlyInput });
  const readonlyReplayError = readonlyReplay.envelope?.error;
  const readonlyReplayReceipt = readonlyReplayError?.details?.receipt;
  verify(readonlyReplay.status === 409 && readonlyReplay.envelope?.ok === false
    && readonlyReplayError?.code === 'CONFLICT'
    && readonlyReplayError?.details?.reason === 'CREDENTIAL_ALREADY_ISSUED'
    && readonlyReplayReceipt?.id === readonlyGrant.id
    && readonlyReplayReceipt?.customerId === readonlyGrant.customerId
    && readonlyReplayReceipt?.allowPurchases === readonlyGrant.allowPurchases
    && readonlyReplayReceipt?.expiresAt === readonlyGrant.expiresAt
    && !Object.hasOwn(readonlyReplayReceipt ?? {}, 'token')
    && !JSON.stringify(readonlyReplayError?.details ?? null).includes(readonlyGrant.token),
  'delegation.readonly.replay_denies_credential_redelivery',
  'Same-key replay must return a credential-free conflict receipt.');

  const wrongOwner = await apiRequest('delegation.wrong_customer_revoke', settings.appOrigin, 'POST',
    `/api/v1/agent-delegations/${encodeURIComponent(readonlyGrant.id)}/revoke`, {
      jar: jordan,
      body: { idempotencyKey: idempotencyKey('jordan-wrong-owner-revoke') },
    });
  verify(wrongOwner.status === 403 && wrongOwner.envelope?.ok === false
    && wrongOwner.envelope?.error?.code === 'UNAUTHORIZED', 'delegation.wrong_customer_revoke_denied', wrongOwner.status);

  const a2a = await runOfficialVerifier('verify-a2a.mjs', settings.appOrigin, readonlyGrant.token);
  verify(a2a?.ok === true && a2a?.protocolVersion === '1.0'
    && a2a?.checks?.taskRetrieval === true && a2a?.checks?.noAuthenticationRejected === true
    && a2a?.checks?.spoofedCustomerRejected === true, 'protocol.a2a.official_client');
  const mcpRead = await runOfficialVerifier('verify-mcp.mjs', settings.appOrigin, readonlyGrant.token);
  verify(mcpRead?.status === 'PASSED' && mcpRead?.protocolVersion === '2026-07-28'
    && mcpRead?.unauthorizedRequestRejected === true && mcpRead?.forgedIdentityAndPriceRejected === true
    && mcpRead?.catalog?.productId === 'tee-black-01' && mcpRead?.catalog?.serverPriceCents === 3200,
  'protocol.mcp.official_client_readonly');

  const readonlyMcp = makeMcpConnection(settings.appOrigin, readonlyGrant.token);
  try {
    await readonlyMcp.client.connect(readonlyMcp.transport);
    verify(readonlyMcp.client.getNegotiatedProtocolVersion() === '2026-07-28', 'protocol.mcp.readonly_version');
    const readonlyDiscovery = await readonlyMcp.client.listTools();
    const readonlyToolNames = readonlyDiscovery.tools.map(tool => tool.name).sort();
    verify(isDeepStrictEqual(readonlyToolNames, ['catalog_search', 'create_simulated_order', 'inventory_check']),
      'protocol.mcp.readonly_tool_discovery');
    const deniedPurchase = await readonlyMcp.client.callTool({ name: 'create_simulated_order', arguments: {
      productId: 'tee-black-01', qty: 1, authorizationToken: 'x'.repeat(32), idempotencyKey: idempotencyKey('readonly-purchase-denied'),
    } });
    verifyToolError(deniedPurchase, 'UNAUTHORIZED', 'protocol.mcp.readonly_purchase_denied');
  } catch (error) {
    if (error instanceof VerificationError) throw error;
    throw new VerificationError('protocol.mcp.readonly_purchase_request', undefined, classifyThrownError(error));
  } finally {
    await closeMcp(readonlyMcp);
  }

  await revokeGrant(settings, issuedGrants.find(grant => grant.id === readonlyGrant.id), idempotencyKey('readonly-revoke'));

  const purchaseInput = { allowPurchases: true, expiresInSeconds: 600, idempotencyKey: idempotencyKey('purchase-issue') };
  const purchaseGrant = await successfulApi('delegation.purchase.issue', settings.appOrigin, 'POST', '/api/v1/agent-delegations', { jar: maya, body: purchaseInput });
  if (typeof purchaseGrant?.id === 'string' && typeof purchaseGrant?.token === 'string') {
    issuedGrants.push({ id: purchaseGrant.id, token: purchaseGrant.token, jar: maya, revoked: false });
  }
  verify(purchaseGrant?.customerId === 'maya' && purchaseGrant.allowPurchases === true
    && typeof purchaseGrant.id === 'string' && /^amb_[a-f0-9]{64}$/.test(purchaseGrant.token), 'delegation.purchase.shape');
  const purchaseExpiry = Date.parse(purchaseGrant.expiresAt);
  verify(Number.isFinite(purchaseExpiry) && purchaseExpiry > Date.now() && purchaseExpiry <= Date.now() + 610_000,
    'delegation.purchase.expiry');

  const consent = await successfulApi('consent.issue', settings.appOrigin, 'POST', '/api/v1/consents', {
    jar: maya,
    body: { customerId: 'maya', productId: 'tee-black-01', maxPriceCents: 3200, idempotencyKey: idempotencyKey('tee-consent') },
  });
  verify(consent?.customerId === 'maya' && consent.productId === 'tee-black-01'
    && consent.maxPriceCents === 3200 && consent.simulated === true && typeof consent.authorizationToken === 'string'
    && consent.authorizationToken.length >= 32, 'consent.scoped_3200');

  const purchaseMcp = makeMcpConnection(settings.appOrigin, purchaseGrant.token);
  let order;
  let delegationEvent;
  try {
    await purchaseMcp.client.connect(purchaseMcp.transport);
    verify(purchaseMcp.client.getNegotiatedProtocolVersion() === '2026-07-28', 'protocol.mcp.purchase_version');
    const purchaseArgs = {
      productId: 'tee-black-01', qty: 1, authorizationToken: consent.authorizationToken,
      idempotencyKey: idempotencyKey('tee-purchase'),
    };
    const result = await purchaseMcp.client.callTool({ name: 'create_simulated_order', arguments: purchaseArgs });
    order = toolValue(result, 'protocol.mcp.purchase_result');
    verify(order?.receipt?.status === 'completed' && order.receipt.simulated === true
      && order.receipt.productId === 'tee-black-01' && order.receipt.totalCents === 3200
      && order.run?.state === 'completed' && order.run?.receiptId === order.receipt.id,
    'protocol.mcp.purchase_receipt_3200');
    delegationEvent = order.run?.events?.find(event => event.metadata?.delegationId === purchaseGrant.id);
    verify(typeof delegationEvent?.id === 'string' && delegationEvent.actor === 'personal_agent', 'protocol.mcp.delegation_event');

    const replayResult = await purchaseMcp.client.callTool({ name: 'create_simulated_order', arguments: purchaseArgs });
    const replay = toolValue(replayResult, 'protocol.mcp.purchase_replay_result');
    verify(isDeepStrictEqual(replay?.receipt, order.receipt) && isDeepStrictEqual(replay?.run, order.run),
      'protocol.mcp.purchase_replay_exact_receipt_run');

    const changedQtyResult = await purchaseMcp.client.callTool({ name: 'create_simulated_order', arguments: { ...purchaseArgs, qty: 2 } });
    verifyToolError(changedQtyResult, 'CONFLICT', 'protocol.mcp.changed_qty_conflict');

    const secondUseResult = await purchaseMcp.client.callTool({ name: 'create_simulated_order', arguments: {
      ...purchaseArgs, idempotencyKey: idempotencyKey('tee-consent-second-use'),
    } });
    verifyToolError(secondUseResult, 'CONSENT_REQUIRED', 'protocol.mcp.one_time_consent');
  } catch (error) {
    if (error instanceof VerificationError) throw error;
    throw new VerificationError('protocol.mcp.purchase_request');
  } finally {
    await closeMcp(purchaseMcp);
  }

  await revokeGrant(settings, issuedGrants.find(grant => grant.id === purchaseGrant.id), idempotencyKey('purchase-revoke'));
  for (const path of ['/api/mcp', '/api/a2a']) {
    const response = await rawProtocolPost(path, settings.appOrigin, purchaseGrant.token);
    verify(response.status === 401 && response.headers.get('www-authenticate') === 'Bearer', `revocation.${path.slice(1).replaceAll('/', '_')}.http_401`, response.status);
  }

  const revokedStatuses = [];
  const refused = makeMcpConnection(settings.appOrigin, purchaseGrant.token, revokedStatuses);
  let initializationRejected = false;
  try { await refused.client.connect(refused.transport); }
  catch { initializationRejected = true; }
  finally { await closeMcp(refused); }
  verify(initializationRejected && revokedStatuses.includes(401), 'revocation.mcp_official_client_refused');

  return { order, delegationEvent };
}

let settings;
let summary;
let failure;
try {
  settings = loadSettings();
  const evidence = await run(settings);
  summary = {
    status: 'PASSED',
    mode: 'hosted_supabase_agents_e2e',
    projectRef: settings.projectRef,
    checks,
    delegationIds: issuedGrants.map(grant => grant.id),
    protocols: { a2aVersion: '1.0', mcpVersion: '2026-07-28' },
    order: evidence.order ? {
      runId: evidence.order.run.id,
      receiptId: evidence.order.receipt.id,
      delegationEventId: evidence.delegationEvent.id,
      totalCents: evidence.order.receipt.totalCents,
    } : undefined,
  };
} catch (error) {
  failure = {
    status: 'FAILED',
    step: error instanceof VerificationError ? error.step : 'unexpected',
    ...(error instanceof VerificationError && typeof error.status === 'number' ? { statusCode: error.status } : {}),
    ...(error instanceof VerificationError && error.diagnostic ? { diagnostic: error.diagnostic } : {}),
  };
}
if (settings) {
  try { await bestEffortCleanup(settings, !failure); }
  catch (error) {
    if (!failure) {
      failure = {
        status: 'FAILED',
        step: error instanceof VerificationError ? error.step : 'cleanup',
        ...(error instanceof VerificationError && typeof error.status === 'number' ? { statusCode: error.status } : {}),
      };
    }
  }
}
if (failure) {
  process.stderr.write(`${JSON.stringify(failure)}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}
