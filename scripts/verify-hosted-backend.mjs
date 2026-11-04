#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const personaExpectations = {
  maya: { actorId: 'maya', role: 'customer', customerId: 'maya' },
  jordan: { actorId: 'jordan', role: 'customer', customerId: 'jordan' },
  priya: { actorId: 'priya', role: 'customer', customerId: 'priya' },
  operator_demo: { actorId: 'operator_demo', role: 'operator' },
  manager_demo: { actorId: 'manager_demo', role: 'manager' },
};
const personaNames = Object.keys(personaExpectations);
const scriptDirectory = fileURLToPath(new URL('.', import.meta.url));
const repositoryRoot = resolve(scriptDirectory, '..');
const executionId = randomUUID().replaceAll('-', '').slice(0, 16);
const evidence = {
  status: 'RUNNING',
  mode: 'hosted_supabase_auth_backend_e2e',
  projectRef: process.env.AMBASSADORS_EXPECTED_PROJECT_REF || null,
  appTransport: null,
  auth: { simulated: null, realAuth: false, principalsVerified: 0, httpOnlyCookieObserved: false },
  httpStatuses: {},
  checks: [],
};

class VerificationError extends Error {
  constructor(step, reason) {
    super(`${step}: ${reason}`);
    this.step = step;
  }
}

function verify(condition, step, reason = 'verification failed') {
  if (!condition) throw new VerificationError(step, reason);
  evidence.checks.push(step);
}

function loadSettings() {
  const projectRef = process.env.AMBASSADORS_EXPECTED_PROJECT_REF;
  const credentialPath = process.env.AMBASSADORS_HOSTED_USERS_FILE || process.env.AMBASSADORS_AUTH_CREDENTIALS_FILE;
  if (!projectRef || !/^[a-z0-9]{20}$/.test(projectRef)) {
    throw new VerificationError('configuration', 'AMBASSADORS_EXPECTED_PROJECT_REF must be the exact 20-character isolated project ref.');
  }
  if (!credentialPath) {
    throw new VerificationError('configuration', 'Set AMBASSADORS_HOSTED_USERS_FILE or the provisioner AMBASSADORS_AUTH_CREDENTIALS_FILE to the private credentials file.');
  }

  const absoluteCredentialPath = resolve(credentialPath);
  const repoRelativePath = relative(repositoryRoot, absoluteCredentialPath);
  const insideRepository = repoRelativePath === '' || (!isAbsolute(repoRelativePath) && repoRelativePath !== '..' && !repoRelativePath.startsWith(`..${sep}`));
  if (insideRepository) {
    throw new VerificationError('configuration', 'Keep the hosted credentials file outside the repository.');
  }
  if (process.env.AMBASSADORS_HOSTED_EVIDENCE_OUTPUT
      && resolve(process.env.AMBASSADORS_HOSTED_EVIDENCE_OUTPUT) === absoluteCredentialPath) {
    throw new VerificationError('configuration', 'The evidence output cannot overwrite the hosted credentials file.');
  }

  let credentialFile;
  try {
    const fileStat = statSync(absoluteCredentialPath);
    if (process.platform !== 'win32' && (fileStat.mode & 0o077) !== 0) {
      throw new VerificationError('credentials', 'The hosted credentials file must not be readable by group or other users.');
    }
    credentialFile = JSON.parse(readFileSync(absoluteCredentialPath, 'utf8'));
  } catch (error) {
    if (error instanceof VerificationError) throw error;
    throw new VerificationError('credentials', 'Could not read the private hosted credentials file.');
  }

  const expectedNames = [...personaNames].sort();
  const suppliedNames = credentialFile && credentialFile.users && typeof credentialFile.users === 'object'
    ? Object.keys(credentialFile.users).sort()
    : [];
  verify(isDeepStrictEqual(suppliedNames, expectedNames), 'credentials.personas', 'The file must contain the five provisioned personas.');
  verify(credentialFile.projectRef === projectRef, 'credentials.project_ref', 'The credentials file does not match the expected project ref.');

  let supabaseUrl;
  try { supabaseUrl = new URL(credentialFile.supabaseUrl); }
  catch { throw new VerificationError('credentials.project_url', 'The credentials file must contain the canonical Supabase URL.'); }
  verify(
    supabaseUrl.protocol === 'https:'
      && supabaseUrl.hostname === `${projectRef}.supabase.co`
      && !supabaseUrl.port
      && !supabaseUrl.username
      && !supabaseUrl.password
      && supabaseUrl.pathname === '/'
      && !supabaseUrl.search
      && !supabaseUrl.hash,
    'credentials.project_url',
    'The Supabase URL must be the canonical URL for the expected project ref.',
  );

  for (const persona of personaNames) {
    const user = credentialFile.users[persona];
    if (!user || typeof user.email !== 'string' || !user.email || typeof user.password !== 'string' || !user.password) {
      throw new VerificationError('credentials.personas', 'Each provisioned persona must have an email and password.');
    }
  }

  const configuredOriginValue = process.env.AMBASSADORS_APP_ORIGIN;
  if (!configuredOriginValue) {
    throw new VerificationError('configuration', 'AMBASSADORS_APP_ORIGIN must contain the fixed application origin.');
  }
  let configuredOrigin;
  try { configuredOrigin = new URL(configuredOriginValue); }
  catch { throw new VerificationError('configuration', 'AMBASSADORS_APP_ORIGIN must be a valid application origin.'); }

  const appUrl = process.env.AMBASSADORS_DEMO_URL || configuredOriginValue;
  let app;
  try { app = new URL(appUrl); }
  catch { throw new VerificationError('configuration', 'AMBASSADORS_DEMO_URL must be an HTTPS URL or loopback HTTP URL.'); }
  const isLoopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(app.hostname);
  verify(
    (app.protocol === 'https:' || (app.protocol === 'http:' && isLoopback))
      && !app.username
      && !app.password
      && !app.search
      && !app.hash
      && (app.pathname === '/' || app.pathname === ''),
    'configuration.app_url',
    'Use HTTPS, or HTTP on loopback only, with an origin-only app URL.',
  );
  verify(
    (configuredOrigin.protocol === 'https:' || (configuredOrigin.protocol === 'http:' && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(configuredOrigin.hostname)))
      && !configuredOrigin.username
      && !configuredOrigin.password
      && !configuredOrigin.search
      && !configuredOrigin.hash
      && (configuredOrigin.pathname === '/' || configuredOrigin.pathname === '')
      && configuredOrigin.origin === app.origin,
    'configuration.origin_match',
    'AMBASSADORS_DEMO_URL must exactly match AMBASSADORS_APP_ORIGIN, including scheme and port.',
  );

  return { projectRef, credentialFile, appOrigin: app.origin, secureApp: app.protocol === 'https:' };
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

const authCookieNames = ['ambassadors_auth_access', 'ambassadors_auth_refresh'];

function parseCookie(raw) {
  const [pair, ...rawAttributes] = raw.split(';');
  const separator = pair.indexOf('=');
  if (separator <= 0) return null;
  const attributes = new Map();
  for (const rawAttribute of rawAttributes) {
    const attribute = rawAttribute.trim();
    if (!attribute) continue;
    const equal = attribute.indexOf('=');
    const name = (equal < 0 ? attribute : attribute.slice(0, equal)).trim().toLowerCase();
    const value = equal < 0 ? '' : attribute.slice(equal + 1).trim();
    attributes.set(name, value);
  }
  return {
    name: pair.slice(0, separator).trim(),
    value: pair.slice(separator + 1),
    attributes,
  };
}

function authCookies(setCookies, label, secureApp, { expired = false } = {}) {
  const parsed = setCookies.map(parseCookie).filter(Boolean);
  const result = new Map();
  for (const name of authCookieNames) {
    const matches = parsed.filter(cookie => cookie.name === name);
    verify(matches.length === 1, `${label}.${name}.present`, 'Expected one cookie for each hosted auth token.');
    const cookie = matches[0];
    verify(cookie.attributes.has('httponly'), `${label}.${name}.httponly`, 'Hosted auth cookies must be HttpOnly.');
    verify(cookie.attributes.get('samesite')?.toLowerCase() === 'strict', `${label}.${name}.samesite`, 'Hosted auth cookies must use SameSite=Strict.');
    verify(cookie.attributes.get('path') === '/api/v1', `${label}.${name}.path`, 'Hosted auth cookies must be limited to /api/v1.');
    verify(!cookie.attributes.has('domain'), `${label}.${name}.domain`, 'Hosted auth cookies must be host-only.');
    if (secureApp) {
      verify(cookie.attributes.has('secure'), `${label}.${name}.secure`, 'HTTPS auth cookies must be Secure.');
    }
    if (expired) {
      const maxAge = cookie.attributes.get('max-age');
      const expires = cookie.attributes.get('expires');
      const alreadyExpired = (maxAge !== undefined && Number(maxAge) <= 0)
        || (expires !== undefined && Number.isFinite(Date.parse(expires)) && Date.parse(expires) <= Date.now());
      verify(alreadyExpired, `${label}.${name}.expired`, 'Logout must expire both hosted auth cookies.');
    }
    result.set(name, cookie.value);
  }
  return result;
}

function verifyNoAuthSecrets(data, cookieValues, label) {
  const serialized = JSON.stringify(data ?? null);
  const containsTokenField = (value) => {
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, child]) =>
      /access|refresh/i.test(key)
      || containsTokenField(child));
  };
  verify(!containsTokenField(data), `${label}.no_token_fields`, 'Auth DTOs must not expose access or refresh tokens.');
  verify(![...cookieValues].some(value => value && serialized.includes(value)), `${label}.no_cookie_values`, 'Auth DTOs must not expose cookie values.');
}

async function request(label, appOrigin, method, path, { jar, body, expectedCode, expectedStatus } = {}) {
  const headers = { accept: 'application/json', origin: appOrigin };
  const cookie = jar ? cookieHeader(jar) : '';
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';

  let response;
  try {
    response = await fetch(`${appOrigin}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'manual',
    });
  } catch {
    throw new VerificationError(label, 'The backend request could not be completed.');
  }
  evidence.httpStatuses[label] = response.status;
  const setCookies = getSetCookies(response.headers);
  if (jar) updateCookieJar(jar, setCookies);

  let envelope;
  try { envelope = await response.json(); }
  catch { throw new VerificationError(label, 'The backend did not return a JSON result envelope.'); }

  if (expectedCode) {
    verify(envelope?.ok === false && envelope?.error?.code === expectedCode, `${label}.error`, `Expected ${expectedCode}.`);
    const allowedStatuses = expectedStatus || [401, 403];
    verify(allowedStatuses.includes(response.status), `${label}.status`, 'The denial used an unexpected HTTP status.');
    return { status: response.status, errorCode: envelope.error.code, errorDetails: envelope.error.details, setCookies };
  }

  verify(envelope?.ok === true && response.ok, `${label}.result`, 'Expected a successful Result<T> response.');
  if (expectedStatus !== undefined) {
    verify(response.status === expectedStatus, `${label}.status`, 'The successful action used an unexpected HTTP status.');
  }
  return { status: response.status, data: envelope.data, setCookies };
}

function verifySession(data, persona) {
  const expected = personaExpectations[persona];
  verify(data?.actorId === expected.actorId, `auth.${persona}.actor`, 'The server returned the wrong actor.');
  verify(data?.role === expected.role, `auth.${persona}.role`, 'The server returned the wrong role.');
  verify(data?.orgId === 'northline', `auth.${persona}.org`, 'The server returned the wrong organization.');
  verify(data?.simulated === false, `auth.${persona}.real`, 'Authentication must be a real Supabase session.');
  verify(typeof data?.expiresAt === 'number' && data.expiresAt > Date.now(), `auth.${persona}.expiry`, 'The session expiry is missing or expired.');
  if (expected.customerId) {
    verify(data.customerId === expected.customerId, `auth.${persona}.customer`, 'The server returned the wrong customer scope.');
  } else {
    verify(data.customerId === undefined, `auth.${persona}.customer`, 'A staff session must not be scoped as a customer.');
  }
}

function same(actual, expected, step) {
  verify(isDeepStrictEqual(actual, expected), step, 'The persisted response did not match the original response.');
}

function idempotencyKey(label) {
  return `hosted-${executionId}-${label}`;
}

async function run() {
  const { projectRef, credentialFile, appOrigin, secureApp } = loadSettings();
  evidence.projectRef = projectRef;
  evidence.appTransport = secureApp ? 'https' : 'loopback_http';
  const sessions = new Map(personaNames.map(persona => [persona, new Map()]));
  let runError;
  let cleanupAttempted = 0;
  let cleanupCleared = 0;
  let cleanupAlreadyEmpty = 0;
  let cleanupFailed = 0;

  try {

  const missingSession = await request('auth.session.no_cookie', appOrigin, 'GET', '/api/v1/auth/session', { expectedCode: 'UNAUTHORIZED' });
  verify(missingSession.errorCode === 'UNAUTHORIZED', 'auth.no_cookie_denied');

  for (const persona of personaNames) {
    const jar = sessions.get(persona);
    const login = await request(`auth.login.${persona}`, appOrigin, 'POST', '/api/v1/auth/login', {
      jar,
      body: { email: credentialFile.users[persona].email, password: credentialFile.users[persona].password },
      expectedStatus: 200,
    });
    const loginCookies = authCookies(login.setCookies, `auth.login.${persona}.cookie`, secureApp);
    verifyNoAuthSecrets(login.data, loginCookies.values(), `auth.login.${persona}`);
    verifySession(login.data, persona);
    const session = await request(`auth.session.${persona}`, appOrigin, 'GET', '/api/v1/auth/session', { jar });
    verifyNoAuthSecrets(session.data, jar.values(), `auth.session.${persona}`);
    verifySession(session.data, persona);
    evidence.auth.principalsVerified += 1;
  }
  evidence.auth.httpOnlyCookieObserved = true;

  const previousMayaRefresh = sessions.get('maya').get('ambassadors_auth_refresh');
  const mayaRefresh = await request('auth.refresh.maya', appOrigin, 'POST', '/api/v1/auth/refresh', {
    jar: sessions.get('maya'),
    body: {},
    expectedStatus: 200,
  });
  const refreshedCookies = authCookies(mayaRefresh.setCookies, 'auth.refresh.maya.cookie', secureApp);
  verify(refreshedCookies.get('ambassadors_auth_refresh') !== previousMayaRefresh,
    'auth.refresh.maya.rotation', 'Refresh must rotate the refresh token.');
  verifyNoAuthSecrets(mayaRefresh.data, [...refreshedCookies.values(), previousMayaRefresh], 'auth.refresh.maya');
  verifySession(mayaRefresh.data, 'maya');

  const operator = sessions.get('operator_demo');
  const maya = sessions.get('maya');
  const manager = sessions.get('manager_demo');
  const initialDashboard = await request('preflight.dashboard', appOrigin, 'GET', '/api/v1/dashboard', { jar: operator });
  verify(initialDashboard.data.dataMode === 'live_demo', 'preflight.live_demo_mode', 'The backend is not using the configured persisted database.');
  verify(initialDashboard.data.orders === 0 && initialDashboard.data.escalations === 0 && initialDashboard.data.automatedPlaybookReuses === 0,
    'preflight.pristine_commerce_seed', 'The isolated commerce seed is not pristine; reset it externally before running.');

  await request('authorization.customer_dashboard', appOrigin, 'GET', '/api/v1/dashboard', { jar: maya, expectedCode: 'UNAUTHORIZED', expectedStatus: [403] });
  await request('authorization.wrong_customer_read', appOrigin, 'GET', '/api/v1/customers/jordan', { jar: maya, expectedCode: 'UNAUTHORIZED', expectedStatus: [403] });
  await request('authorization.wrong_role_preview', appOrigin, 'POST', '/api/v1/campaigns/preview', {
    jar: maya,
    body: { campaignId: 'fall-edit', customerId: 'maya' },
    expectedCode: 'UNAUTHORIZED',
    expectedStatus: [403],
  });

  const customers = ['maya', 'jordan', 'priya'];
  const previews = new Map();
  for (const customerId of customers) {
    const preview = await request(`campaign.preview.${customerId}`, appOrigin, 'POST', '/api/v1/campaigns/preview', {
      jar: operator,
      body: { campaignId: 'fall-edit', customerId },
      expectedStatus: 200,
    });
    verify(preview.data.campaignId === 'fall-edit' && preview.data.customerId === customerId, `campaign.preview_scope.${customerId}`);
    verify(Array.isArray(preview.data.recommendations) && preview.data.recommendations.length === 10, `campaign.preview_count.${customerId}`);
    previews.set(customerId, preview.data);
  }
  const rankingFingerprints = new Set(customers.map(customerId => previews.get(customerId).recommendations.map(item => item.productId).join(',')));
  verify(rankingFingerprints.size === 3, 'campaign.distinct_customer_rankings', 'The three customers received identical product rankings.');
  for (const customerId of customers) {
    const saved = await request(`campaign.saved_draft.${customerId}`, appOrigin, 'GET',
      `/api/v1/campaigns/fall-edit/recommendations?customerId=${encodeURIComponent(customerId)}`, { jar: operator });
    same(saved.data, previews.get(customerId), `campaign.saved_draft_snapshot.${customerId}`);
  }

  const launchInput = { campaignId: 'fall-edit', idempotencyKey: idempotencyKey('campaign-launch') };
  const launch = await request('campaign.launch', appOrigin, 'POST', '/api/v1/campaigns/launch', {
    jar: operator,
    body: launchInput,
    expectedStatus: 200,
  });
  verify(launch.data.campaignId === 'fall-edit' && launch.data.customersTargeted === 3 && launch.data.simulated === true,
    'campaign.launch_receipt', 'The launch receipt did not match the expected three-customer demo launch.');
  verify(Array.isArray(launch.data.eventIds) && launch.data.eventIds.length > 0, 'campaign.launch_event_ids');
  const launchReplay = await request('campaign.launch_replay', appOrigin, 'POST', '/api/v1/campaigns/launch', {
    jar: operator,
    body: launchInput,
    expectedStatus: 200,
  });
  same(launchReplay.data, launch.data, 'campaign.launch_idempotent_replay');

  const customerOffer = await request('campaign.saved_sent.maya', appOrigin, 'GET',
    '/api/v1/campaigns/fall-edit/recommendations?customerId=maya', { jar: maya });
  same(customerOffer.data, previews.get('maya'), 'campaign.customer_saved_offer');

  await request('authorization.wrong_customer_consent', appOrigin, 'POST', '/api/v1/consents', {
    jar: maya,
    body: { customerId: 'jordan', productId: 'denim-wide-01', maxPriceCents: 8900, idempotencyKey: idempotencyKey('forged-consent') },
    expectedCode: 'UNAUTHORIZED',
    expectedStatus: [403],
  });
  const consentInput = {
    customerId: 'maya',
    productId: 'denim-wide-01',
    maxPriceCents: 8900,
    idempotencyKey: idempotencyKey('consent-first'),
  };
  const consent = await request('commerce.consent', appOrigin, 'POST', '/api/v1/consents', {
    jar: maya,
    body: consentInput,
    expectedStatus: 200,
  });
  verify(consent.data.customerId === 'maya' && consent.data.productId === 'denim-wide-01'
    && consent.data.maxPriceCents === 8900 && consent.data.simulated === true
    && typeof consent.data.authorizationToken === 'string' && consent.data.authorizationToken.length >= 32,
  'commerce.scoped_consent', 'Consent did not match the requested customer, product, and amount.');
  const consentReplay = await request('commerce.consent_replay', appOrigin, 'POST', '/api/v1/consents', {
    jar: maya,
    body: consentInput,
    expectedCode: 'CONFLICT',
    expectedStatus: 409,
  });
  const consentReplayReceipt = consentReplay.errorDetails?.receipt;
  verify(consentReplay.errorDetails?.reason === 'CREDENTIAL_ALREADY_ISSUED'
    && consentReplayReceipt?.customerId === 'maya'
    && consentReplayReceipt?.productId === 'denim-wide-01'
    && consentReplayReceipt?.maxPriceCents === 8900
    && consentReplayReceipt?.simulated === true
    && !Object.hasOwn(consentReplayReceipt ?? {}, 'authorizationToken')
    && !JSON.stringify(consentReplay.errorDetails).includes(consent.data.authorizationToken),
  'commerce.consent_one_time_replay', 'Same-key replay must return a credential-free conflict receipt.');

  const initialOrderInput = {
    customerId: 'maya',
    productId: 'denim-wide-01',
    qty: 1,
    authorizationToken: consent.data.authorizationToken,
    idempotencyKey: idempotencyKey('needs-human-order'),
    priceCents: 1,
    agentId: 'manager_demo',
  };
  const firstOrder = await request('commerce.needs_human_order', appOrigin, 'POST', '/api/v1/orders', {
    jar: maya,
    body: initialOrderInput,
    expectedStatus: 202,
  });
  verify(firstOrder.data.run?.state === 'needs_human'
    && firstOrder.data.humanCase?.failureCode === 'STORE_FULFILLMENT_RULE_MISSING'
    && firstOrder.data.humanCase?.state === 'pending'
    && firstOrder.data.humanCase?.productId === 'denim-wide-01'
    && firstOrder.data.humanCase?.locationSuggestion === 'SF-STORE'
    && firstOrder.data.humanCase?.summary?.includes('Online stock is unavailable')
    && !firstOrder.data.receipt,
  'commerce.typed_needs_human');
  const duplicateOrder = await request('commerce.order_idempotent_replay', appOrigin, 'POST', '/api/v1/orders', {
    jar: maya,
    body: initialOrderInput,
    expectedStatus: 202,
  });
  same(duplicateOrder.data, firstOrder.data, 'commerce.order_replay_no_duplicate');

  const resolutionInput = {
    operatorId: 'operator_demo',
    resolution: 'Complete the consented purchase under the existing Northline store fulfillment policy.',
    storeId: 'SF-STORE',
    evidence: 'Verified current SF-STORE stock and the server-priced amount within the customer consent limit.',
    idempotencyKey: idempotencyKey('operator-resolution'),
  };
  const resolution = await request('operator.resolve_case', appOrigin, 'POST',
    `/api/v1/cases/${encodeURIComponent(firstOrder.data.humanCase.id)}/resolve`, {
      jar: operator,
      body: resolutionInput,
      expectedStatus: 200,
    });
  verify(resolution.data.state === 'resolved' && resolution.data.runId === firstOrder.data.run.id
    && resolution.data.operatorMinutes >= 1 && resolution.data.resolution === resolutionInput.resolution,
  'operator.case_resolved');

  const resolvedRun = await request('operator.resolved_run', appOrigin, 'GET',
    `/api/v1/runs/${encodeURIComponent(firstOrder.data.run.id)}`, { jar: operator });
  const resolutionEvent = resolvedRun.data.events?.find(event => event.type === 'human_resolved' && event.actor === 'operator');
  verify(resolvedRun.data.state === 'completed' && typeof resolvedRun.data.receiptId === 'string'
    && resolutionEvent?.metadata?.interventionId
    && resolutionEvent?.metadata?.receiptId === resolvedRun.data.receiptId
    && resolutionEvent?.metadata?.storeId === 'SF-STORE'
    && resolutionEvent?.metadata?.operatorMinutes >= 1,
  'operator.structured_resolution_trace');

  const playbooks = await request('operator.playbooks', appOrigin, 'GET', '/api/v1/playbooks', { jar: operator });
  const playbook = playbooks.data.find(item => item.sourceCaseId === resolution.data.id);
  verify(playbook?.status === 'proposed' && playbook.enabled === false, 'playbook.proposed_not_active');
  await request('authorization.operator_approval_denied', appOrigin, 'POST',
    `/api/v1/playbooks/${encodeURIComponent(playbook.id)}/approve`, {
      jar: operator,
      body: {
        approverId: 'operator_demo',
        decision: 'approve',
        notes: 'Operator must not approve the proposed playbook.',
        idempotencyKey: idempotencyKey('operator-approval-denied'),
      },
      expectedCode: 'UNAUTHORIZED',
      expectedStatus: [403],
    });
  const managerApproval = await request('manager.approve_playbook', appOrigin, 'POST',
    `/api/v1/playbooks/${encodeURIComponent(playbook.id)}/approve`, {
      jar: manager,
      body: {
        approverId: 'manager_demo',
        decision: 'approve',
        notes: 'Reviewed the narrow price, consent, stock, organization, and location constraints.',
        idempotencyKey: idempotencyKey('manager-approval'),
      },
      expectedStatus: 200,
    });
  verify(managerApproval.data.status === 'approved' && managerApproval.data.enabled === false
    && managerApproval.data.approvedBy === 'manager_demo', 'playbook.manager_approval_staged');
  const rolloutDetail = await request('manager.playbook_rollout_detail', appOrigin, 'GET',
    `/api/v1/playbooks/${encodeURIComponent(playbook.id)}/version/page?limit=20`, { jar: manager });
  verify(rolloutDetail.data.playbook?.id === playbook.id && rolloutDetail.data.rollout?.state === 'staged'
    && rolloutDetail.data.rollout?.policyDigest === rolloutDetail.data.policyDigest,
  'playbook.staged_rollout_detail');
  const activation = await request('manager.activate_playbook', appOrigin, 'POST',
    `/api/v1/playbooks/${encodeURIComponent(playbook.id)}/rollout`, {
      jar: manager,
      body: {
        action: 'activate', expectedActorId: 'manager_demo', expectedVersion: rolloutDetail.data.rollout.version,
        policyDigest: rolloutDetail.data.policyDigest, idempotencyKey: idempotencyKey('manager-rollout-activate'),
      },
      expectedStatus: 200,
    });
  verify(activation.data.action === 'activate' && activation.data.rollout?.state === 'active', 'playbook.manager_activated');
  const activePlaybook = (await request('manager.active_playbook', appOrigin, 'GET', '/api/v1/playbooks', { jar: manager })).data.find(item => item.id === playbook.id);
  verify(activePlaybook?.enabled === true, 'playbook.legacy_enabled_after_activation');

  const approvalEvent = (await request('manager.approved_run', appOrigin, 'GET',
    `/api/v1/runs/${encodeURIComponent(firstOrder.data.run.id)}`, { jar: manager }))
    .data.events?.find(event => event.type === 'playbook_approved' && event.actor === 'manager');
  const negativeEvaluations = approvalEvent?.metadata?.reviewEvidence?.negativeEvaluations;
  verify(approvalEvent && negativeEvaluations && Object.values(negativeEvaluations).every(value => value === true),
    'playbook.persisted_negative_evaluations');

  const retryConsentInput = { ...consentInput, idempotencyKey: idempotencyKey('consent-retry') };
  const retryConsent = await request('commerce.retry_consent', appOrigin, 'POST', '/api/v1/consents', {
    jar: maya,
    body: retryConsentInput,
    expectedStatus: 200,
  });
  const retryInput = {
    customerId: 'maya',
    productId: 'denim-wide-01',
    qty: 1,
    authorizationToken: retryConsent.data.authorizationToken,
    idempotencyKey: idempotencyKey('approved-store-retry'),
    priceCents: 1,
    agentId: 'manager_demo',
  };
  const retry = await request('commerce.approved_retry', appOrigin, 'POST', '/api/v1/simulations/retry', {
    jar: maya,
    body: retryInput,
    expectedStatus: 200,
  });
  verify(retry.data.run?.state === 'completed' && retry.data.receipt?.simulated === true
    && retry.data.receipt.kind === 'simulated_store_fulfillment'
    && retry.data.receipt.totalCents === 8900
    && !retry.data.humanCase,
  'commerce.server_price_and_approved_reuse');
  const reusedEvent = retry.data.run.events?.find(event => event.metadata?.sourceEventType === 'playbook_reused');
  verify(Boolean(reusedEvent), 'commerce.playbook_reused_event');
  const retryReplay = await request('commerce.retry_idempotent_replay', appOrigin, 'POST', '/api/v1/simulations/retry', {
    jar: maya,
    body: retryInput,
    expectedStatus: 200,
  });
  same(retryReplay.data, retry.data, 'commerce.retry_replay_no_duplicate');

  const finalDashboard = await request('metrics.final_dashboard', appOrigin, 'GET', '/api/v1/dashboard', { jar: operator });
  verify(finalDashboard.data.dataMode === 'live_demo'
    && finalDashboard.data.totalRequests === 2
    && finalDashboard.data.completedOutcomes === 2
    && finalDashboard.data.orders === 2
    && finalDashboard.data.escalations === 1
    && finalDashboard.data.automatedPlaybookReuses === 1
    && finalDashboard.data.operatorMinutes >= 1,
  'metrics.persisted_workflow_counts');
  verify(finalDashboard.data.topFailureCodes?.some(item => item.code === 'STORE_FULFILLMENT_RULE_MISSING' && item.count === 1),
    'metrics.persisted_failure_code');

  const oldMayaJar = new Map(maya);
  const oldMayaRefreshJar = new Map(maya);
  const logout = await request('auth.logout.maya', appOrigin, 'POST', '/api/v1/auth/logout', {
    jar: maya,
    body: {},
    expectedStatus: 200,
  });
  const expiredMayaCookies = authCookies(logout.setCookies, 'auth.logout.maya.cookie', secureApp, { expired: true });
  verifyNoAuthSecrets(logout.data, expiredMayaCookies.values(), 'auth.logout.maya');
  verify(logout.data.signedOut === true, 'auth.logout_confirmed');
  verify(cookieHeader(maya) === '', 'auth.logout_cookie_cleared', 'Logout did not clear the browser session cookie.');
  await request('auth.logout_cookie_replay_denied', appOrigin, 'GET', '/api/v1/auth/session', {
    jar: oldMayaJar,
    expectedCode: 'UNAUTHORIZED',
    expectedStatus: [401, 403],
  });
  await request('auth.logout_refresh_replay_denied', appOrigin, 'POST', '/api/v1/auth/refresh', {
    jar: oldMayaRefreshJar,
    body: {},
    expectedCode: 'UNAUTHORIZED',
    expectedStatus: [401, 403],
  });

  evidence.auth.realAuth = true;
  evidence.auth.simulated = false;
  evidence.campaign = {
    campaignId: launch.data.campaignId,
    customersTargeted: launch.data.customersTargeted,
    eventIds: launch.data.eventIds,
    customerSnapshots: customers,
  };
  evidence.operator = {
    caseId: resolution.data.id,
    runId: resolvedRun.data.id,
    orderId: firstOrder.data.orderId,
    receiptId: resolvedRun.data.receiptId,
    interventionId: resolutionEvent.metadata.interventionId,
    operatorMinutes: resolution.data.operatorMinutes,
    eventIds: resolvedRun.data.events.map(event => event.id),
  };
  evidence.playbook = {
    id: managerApproval.data.id,
    status: managerApproval.data.status,
    enabled: managerApproval.data.enabled,
    approvedBy: managerApproval.data.approvedBy,
  };
  evidence.automatedOrder = {
    runId: retry.data.run.id,
    orderId: retry.data.orderId,
    receiptId: retry.data.receipt.id,
    eventIds: retry.data.run.events.map(event => event.id),
    totalCents: retry.data.receipt.totalCents,
    kind: retry.data.receipt.kind,
    simulated: retry.data.receipt.simulated,
  };
  evidence.metrics = {
    dataMode: finalDashboard.data.dataMode,
    totalRequests: finalDashboard.data.totalRequests,
    completedOutcomes: finalDashboard.data.completedOutcomes,
    orders: finalDashboard.data.orders,
    escalations: finalDashboard.data.escalations,
    operatorMinutes: finalDashboard.data.operatorMinutes,
    automatedPlaybookReuses: finalDashboard.data.automatedPlaybookReuses,
    a2aRequests: finalDashboard.data.a2aRequests,
  };
  } catch (error) {
    runError = error;
  } finally {
    for (const [persona, jar] of sessions) {
      const hadSession = jar.size > 0;
      cleanupAttempted += 1;
      try {
        const logout = await request(`cleanup.logout.${persona}`, appOrigin, 'POST', '/api/v1/auth/logout', {
          jar,
          body: {},
          expectedStatus: 200,
        });
        verify(logout.data.signedOut === true, `cleanup.logout.${persona}.confirmed`, 'Cleanup logout was not confirmed.');
        verify(cookieHeader(jar) === '', `cleanup.logout.${persona}.cleared`, 'Cleanup did not clear the browser session cookie.');
        if (hadSession) cleanupCleared += 1;
        else cleanupAlreadyEmpty += 1;
      } catch {
        cleanupFailed += 1;
      }
    }
    evidence.cleanup = {
      attempted: cleanupAttempted,
      cleared: cleanupCleared,
      alreadyEmpty: cleanupAlreadyEmpty,
      failed: cleanupFailed,
    };
  }

  if (runError) throw runError;
  verify(cleanupFailed === 0, 'cleanup.all_sessions', 'Could not clear every authenticated session.');
  evidence.status = 'PASSED';
}

try {
  await run();
} catch (error) {
  evidence.status = 'FAILED';
  evidence.failure = error instanceof VerificationError
    ? { step: error.step, message: 'Verification failed.' }
    : { step: 'unexpected', message: 'An unexpected verification failure occurred.' };
  process.exitCode = 1;
}

if (process.env.AMBASSADORS_HOSTED_EVIDENCE_OUTPUT) {
  try {
    writeFileSync(resolve(process.env.AMBASSADORS_HOSTED_EVIDENCE_OUTPUT), `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  } catch {
    process.stderr.write('Could not write the sanitized hosted verification evidence file.\n');
    process.exitCode = 1;
    evidence.status = 'FAILED';
    evidence.failure = { step: 'evidence_output', message: 'Could not write the sanitized hosted verification evidence file.' };
  }
}
console.log(`${JSON.stringify(evidence, null, 2)}\n`);
