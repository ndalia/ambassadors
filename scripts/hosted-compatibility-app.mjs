import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
assert.ok(args.length === 7 && args[0] === '--origin' && args[2] === '--project-ref' && args[4] === '--credentials' && args[6] === '--confirm-invited-hosted',
  'Usage: node scripts/hosted-compatibility-app.mjs --origin https://selected-app.example --project-ref exact20characterrefxx --credentials /private/path/users.json --confirm-invited-hosted');
const root = fileURLToPath(new URL('../', import.meta.url));
const report = { runId: randomUUID(), status: 'RUNNING', recordedAt: null, realAuth: false, modelOrMessagingActionsRequested: 0, origin: null, projectRef: null, checks: [] };
const sessions = [];
let currentRequest;
const requestFailure = Symbol();
const check = (value, name) => { if (!value) throw new Error(`Hosted compatibility verification failed: ${name}.`); report.checks.push(name); };
const origin = new URL(args[1]);
assert.ok((origin.protocol === 'https:' || origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) && origin.href === origin.origin + '/', 'Use an exact HTTPS app origin or loopback HTTP origin.');
assert.match(args[3], /^[a-z0-9]{20}$/);
const credentialPath = realpathSync(args[5]); const rel = relative(realpathSync(root), credentialPath);
assert.ok(isAbsolute(args[5]) && rel !== '' && (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)), 'Keep credentials outside the repository.');
assert.ok((statSync(credentialPath).mode & 0o077) === 0, 'Credentials must be private to their owner.');
const credentials = JSON.parse(readFileSync(credentialPath, 'utf8'));
assert.equal(credentials.projectRef, args[3]); assert.equal(new URL(credentials.supabaseUrl).href, `https://${args[3]}.supabase.co/`);
assert.equal(credentials.status, 'complete'); assert.match(credentials.runId, /^[a-f0-9-]{36}$/);
const actors = ['maya', 'jordan', 'priya', ...Array.from({ length: 9 }, (_, index) => `customer-00000000-0000-4000-8000-${String(index + 4).padStart(12, '0')}`), 'operator_demo', 'manager_demo'];
assert.ok(Array.isArray(credentials.accounts) && credentials.accounts.length === actors.length && new Set(credentials.accounts.map(account => account.actorId)).size === actors.length, 'The private completed manifest must contain exactly fourteen invited identities.');
const users = new Map(credentials.accounts.map(account => [account.actorId, account]));
for (const actor of actors) {
  const account = users.get(actor); assert.ok(account && account.status === 'bound' && typeof account.email === 'string' && account.email && typeof account.password === 'string' && account.password && typeof account.userId === 'string', 'Every account must be fully bound.');
  assert.equal(account.role, actor === 'operator_demo' ? 'operator' : actor === 'manager_demo' ? 'manager' : 'customer');
}
report.origin = origin.origin; report.projectRef = args[3];
const cookieHeader = jar => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
async function request(path, { jar, body, headers = {}, method = body === undefined ? 'GET' : 'POST' } = {}) {
  const diagnostic = { method, pathname: new URL(path, origin).pathname }; currentRequest = diagnostic;
  try {
  const response = await fetch(new URL(path, origin), { method, redirect: 'error', signal: AbortSignal.timeout(20000), headers: { ...(jar?.size ? { cookie: cookieHeader(jar) } : {}),
    ...(method === 'POST' ? { origin: origin.origin, 'content-type': 'application/json' } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  diagnostic.status = response.status;
  const cookies = response.headers.getSetCookie();
  if (jar) for (const raw of cookies) {
    const pair = raw.split(';', 1)[0]; const equal = pair.indexOf('='); const name = pair.slice(0, equal); const value = pair.slice(equal + 1);
    if (/max-age=0/i.test(raw) || !value) jar.delete(name); else jar.set(name, value);
  }
  let result; try { result = await response.json(); } catch (error) { diagnostic.failureType = error instanceof SyntaxError ? 'NON_JSON_RESPONSE' : 'RESPONSE_BODY_ERROR'; throw error; }
  check(response.headers.get('cache-control')?.includes('no-store'), `no_store_${path.split('?')[0]}`);
  return { response, cookies, result };
  } catch (error) { if (error && typeof error === 'object') error[requestFailure] = diagnostic; throw error; }
}
const denied = (result, name) => check(result.response.status >= 400 && result.result.ok === false && !result.result.data, name);
async function login(actor) {
  const jar = new Map(); sessions.push(jar);
  const reply = await request('/api/v1/auth/login', { jar, body: { email: users.get(actor).email, password: users.get(actor).password } });
  check(reply.response.ok && reply.result.ok && reply.result.data.actorId === actor && reply.result.data.simulated === false, `server_bound_login_${actor}`);
  for (const name of ['ambassadors_auth_access', 'ambassadors_auth_refresh']) {
    const raw = reply.cookies.find(cookie => cookie.startsWith(name + '='));
    check(raw && /;\s*HttpOnly/i.test(raw) && /;\s*Path=\/api\/v1(?:;|$)/i.test(raw) && /;\s*SameSite=(Lax|Strict)/i.test(raw) && (origin.protocol !== 'https:' || /;\s*Secure/i.test(raw)), `private_cookie_${actor}_${name}`);
  }
  const current = await request('/api/v1/auth/session', { jar }); check(current.result.data?.actorId === actor && current.result.data.simulated === false, `verified_session_${actor}`);
  return jar;
}
try {
  const config = await request('/api/v1/auth/config'); check(config.result.data?.mode === 'supabase' && config.result.data.configured === true && Object.keys(config.result.data).sort().join(',') === 'configured,mode', 'hosted_config_no_secret_or_persona_authority');
  denied(await request('/api/v1/auth/session'), 'anonymous_session_denied');
  denied(await request('/api/v1/portal/order-history', { headers: { 'x-user-id': 'maya', 'x-customer-id': 'maya' } }), 'headers_cannot_create_customer_session');
  denied(await request('/api/v1/auth/login', { body: { email: users.get('maya').email, password: randomUUID() } }), 'wrong_password_denied');
  const maya = await login('maya'); const operator = await login('operator_demo'); const manager = await login('manager_demo');
  const customerSessions = new Map([['maya', maya]]);
  const overviewReply = await request('/api/v1/demo/skincare/overview', { jar: operator }); const overview = overviewReply.result.data;
  check(overviewReply.response.ok && overview?.brand?.name === 'Dew Edit' && overview.brand.fictional === true, 'staff_growth_loads_canonical_dew_edit');
  check(overview.audience?.total === 12 && overview.audience.vip === 4 && overview.customers?.length === 12 && overview.campaign?.id === 'dew-drop', 'staff_growth_has_saved_twelve_customer_audience');
  check(overview.audience.eligible === overview.customers.filter(item => item.access?.eligible).length && overview.customers.filter(item => item.customer.beauty?.vipEarlyAccess).length === 4, 'staff_audience_eligibility_matches_per_customer_rules');
  report.scenario = { brand: overview.brand.name, campaignId: overview.campaign.id, audience: overview.audience };
  const customers = await request('/api/v1/portal/customers', { jar: maya }); check(customers.result.data?.length === 1 && customers.result.data[0].id === 'maya', 'storefront_exposes_only_owned_customer');
  for (const actor of ['jordan', 'priya', 'customer-00000000-0000-4000-8000-000000000004']) {
    const customerSession = await login(actor); const ownCustomers = await request('/api/v1/portal/customers', { jar: customerSession });
    customerSessions.set(actor, customerSession);
    check(ownCustomers.result.data?.length === 1 && ownCustomers.result.data[0].id === actor, `server_owned_storefront_${actor}`);
    denied(await request('/api/v1/portal/customer?customerId=maya', { jar: customerSession }), `other_customer_cannot_open_maya_${actor}`);
  }
  const independentSelections = []; const customerContexts = new Map();
  for (const actor of ['maya', 'jordan', 'priya', 'customer-00000000-0000-4000-8000-000000000004']) {
    const jar = customerSessions.get(actor); const skincare = (await request('/api/v1/portal/skincare/context', { jar })).result.data;
    check(skincare?.active === true && skincare.customerId === actor && skincare.brand?.name === 'Dew Edit' && skincare.campaign?.id === 'dew-drop', `owned_skincare_context_active_${actor}`);
    customerContexts.set(actor, skincare);
    const vip = actor === 'maya' || actor.endsWith('000000000004'); check(skincare.access?.vipEligible === vip && Number.isFinite(Date.parse(skincare.access.checkedAt)), `owned_vip_entitlement_${actor}`);
    const checkedAt = Date.parse(skincare.access.checkedAt); const eligible = checkedAt >= Date.parse(skincare.campaign.publicReleaseAt) || vip && checkedAt >= Date.parse(skincare.campaign.earlyAccessAt);
    check(skincare.access.eligible === eligible, `owned_release_window_${actor}`);
    if (['maya', 'jordan', 'priya'].includes(actor)) {
      const context = (await request('/api/v1/portal/customer', { jar })).result.data; const staff = overview.customers.find(item => item.customer.id === actor);
      check(context?.customer?.id === actor && context.recommendations?.length >= 1 && context.recommendations.every(item => Number.isFinite(item.score) && typeof item.reason === 'string' && item.reason.length > 5), `independently_computed_recommendations_${actor}`);
      const selection = context.recommendations.slice(0, 3).map(item => item.product.id);
      check(JSON.stringify(selection) === JSON.stringify(staff.recommendations.map(item => item.product.id)), `staff_customer_recommendation_parity_${actor}`); independentSelections.push(selection.join(','));
      const staffContext = await request(`/api/v1/customers/${actor}/context`, { jar: operator });
      const staffFeedback = await request(`/api/v1/customers/${actor}/recommendation-feedback`, { jar: operator });
      const relationship = await request(`/api/v1/customers/${actor}/relationship-objective`, { jar: operator });
      check(staffContext.response.ok && staffContext.result.data?.customer?.id === actor && staffContext.result.data.revision === context.revision, `staff_profile_context_loads_${actor}`);
      check(staffFeedback.response.ok && staffFeedback.result.data?.customerId === actor && staffFeedback.result.data.revision === staffContext.result.data.feedbackRevision, `staff_feedback_matches_profile_revision_${actor}`);
      check(relationship.response.ok && relationship.result.data?.customerId === actor && relationship.result.data.brain?.customer?.profile?.id === actor, `staff_relationship_workspace_loads_${actor}`);
    }
  }
  const comparisonActors = ['maya', 'jordan', 'priya'];
  const savedComparisons = await Promise.all(comparisonActors.map(actor => request(`/api/v1/campaigns/${encodeURIComponent(overview.campaign.id)}/recommendations?customerId=${encodeURIComponent(actor)}`, { jar: operator })));
  for (const [index, reply] of savedComparisons.entries()) {
    const saved = reply.result.data;
    check(reply.response.status === 404 && reply.result.ok === false && reply.result.error?.code === 'NOT_FOUND' && !saved
      || reply.response.ok && reply.result.ok === true && saved?.campaignId === overview.campaign.id && saved.customerId === comparisonActors[index]
        && typeof saved.generatedAt === 'string' && Number.isFinite(Date.parse(saved.generatedAt)) && Array.isArray(saved.recommendations) && saved.recommendations.length > 0
        && saved.recommendations.every(item => typeof item.productId === 'string' && item.productId && Number.isFinite(item.score) && typeof item.reason === 'string' && item.reason.length > 5), `saved_campaign_comparison_scope_${comparisonActors[index]}`);
  }
  const allSaved = savedComparisons.every(reply => reply.response.ok);
  const comparisonSelections = allSaved ? savedComparisons.map(reply => reply.result.data.recommendations.slice(0, 3).map(item => item.productId).join(',')) : independentSelections;
  check(new Set(comparisonSelections).size === 3, allSaved ? 'three_saved_campaign_recommendation_selections_are_distinct' : 'three_fresh_customer_recommendation_selections_are_distinct');
  report.recommendationComparison = { basis: allSaved ? 'saved_campaign_snapshot' : 'fresh_customer_context', savedSnapshots: savedComparisons.filter(reply => reply.response.ok).length };

  const ownHistory = await request('/api/v1/portal/order-history', { jar: maya }); check(ownHistory.result.data?.customerId === 'maya' && Array.isArray(ownHistory.result.data.orders), 'owned_history_uses_server_customer');
  denied(await request('/api/v1/portal/customer?customerId=jordan', { jar: maya }), 'foreign_query_customer_denied');
  denied(await request('/api/v1/portal/customer?customerId=maya&customerId=jordan', { jar: maya }), 'duplicate_customer_query_denied');
  denied(await request('/api/v1/portal/order-history', { jar: operator }), 'staff_cannot_impersonate_storefront_customer');
  denied(await request('/api/v1/portal/order-history', { jar: manager }), 'manager_cannot_impersonate_storefront_customer');
  denied(await request('/api/v1/customers/maya/agent/brain', { jar: operator }), 'hosted_staff_proxy_cannot_read_private_agent_memory');
  const catalog = await request('/api/v1/portal/catalog', { jar: maya }); const product = catalog.result.data?.[0]; check(product?.id && Number.isInteger(product.priceCents), 'owned_catalog_available');
  check(catalog.result.data.length === 8 && catalog.result.data.every(item => item.beauty && /^dew-[a-z-]+$/.test(item.id)), 'canonical_catalog_has_eight_skincare_products');
  const jordanDrop = customerContexts.get('jordan');
  if (jordanDrop.access.eligible === false && jordanDrop.access.reason === 'NOT_RELEASED') {
    const drop = catalog.result.data.find(item => item.id === jordanDrop.campaign.productId);
    check(drop && Number.isInteger(drop.priceCents), 'early_access_negative_uses_canonical_drop_price');
    // An invalid purchase token fails before the release gate; consent issuance reaches that gate and rolls back on denial.
    const rejected = await request('/api/v1/portal/consents', { jar: customerSessions.get('jordan'), body: { productId: drop.id, maxPriceCents: drop.priceCents, idempotencyKey: 'compat-vip-denied-' + randomUUID() } });
    check(rejected.response.status === 403 && rejected.result.ok === false && rejected.result.error?.code === 'UNAUTHORIZED'
      && rejected.result.error.message.includes('VIP early access is required until public release.') && !rejected.result.data, 'nonvip_drop_consent_denied_by_early_access_policy');
    report.earlyAccessNegative = { customerId: 'jordan', status: 'denied', endpoint: '/api/v1/portal/consents', code: 'UNAUTHORIZED' };
  } else report.earlyAccessNegative = { customerId: 'jordan', status: 'not_applicable', reason: jordanDrop.access.reason };

  const catalogSource = await request('/api/v1/catalog-source', { jar: operator }); const stockSource = await request('/api/v1/stock-source', { jar: operator });
  check(catalogSource.response.ok && catalogSource.result.data?.total === 8 && catalogSource.result.data.products?.length === 8 && catalogSource.result.data.enabled === false && catalogSource.result.data.configured === false, 'hosted_catalog_source_is_readable_eight_products_ingress_disabled');
  check(stockSource.response.ok && stockSource.result.data?.total === 16 && stockSource.result.data.rows?.length === 16 && stockSource.result.data.enabled === false && stockSource.result.data.configured === false, 'hosted_stock_source_is_readable_sixteen_rows_ingress_disabled');
  function secretFields(value) { return value && typeof value === 'object' && Object.entries(value).some(([name, child]) => /^(?:token|secret|password|apiKey|authorizationToken|serviceRoleKey|workerToken)$/i.test(name) || secretFields(child)); }
  check(!secretFields(catalogSource.result.data) && !secretFields(stockSource.result.data), 'source_dtos_exclude_secret_fields');
  report.images = await Promise.all(catalog.result.data.map(async item => {
    const diagnostic = { method: 'GET', pathname: `/ui/dew-edit/${item.id}.png` };
    try {
    const image = await fetch(new URL(`/ui/dew-edit/${item.id}.png`, origin), { redirect: 'error', signal: AbortSignal.timeout(20000) }); diagnostic.status = image.status; const bytes = Buffer.from(await image.arrayBuffer());
    check(image.status === 200 && image.headers.get('content-type')?.startsWith('image/png') && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', `canonical_product_image_${item.id}`);
    return { productId: item.id, status: image.status, bytes: bytes.length };
    } catch (error) { if (error && typeof error === 'object') error[requestFailure] = diagnostic; throw error; }
  }));
  denied(await request('/api/v1/portal/consents', { jar: maya, body: { customerId: 'jordan', productId: product.id, maxPriceCents: product.priceCents, idempotencyKey: 'compat-foreign-' + randomUUID() } }), 'foreign_body_customer_denied_before_consent');
  denied(await request('/api/v1/portal/consents', { jar: maya, headers: { origin: 'https://untrusted.example' }, body: { productId: product.id, maxPriceCents: product.priceCents, idempotencyKey: 'compat-csrf-' + randomUUID() } }), 'cross_origin_mutation_denied');
  denied(await request('/api/v1/portal/orders', { jar: maya, body: { productId: product.id, qty: 1, authorizationToken: randomUUID(), idempotencyKey: 'compat-no-consent-' + randomUUID() } }), 'purchase_without_fresh_consent_denied');
  denied(await request('/api/internal/relationship-agent/run', { headers: { authorization: 'Bearer ' + randomUUID() + randomUUID() } }), 'wrong_cron_credential_denied');
  denied(await request('/api/internal/relationship-agent/run', { jar: manager }), 'manager_cookie_cannot_authorize_worker');
  const refresh = await request('/api/v1/auth/refresh', { jar: maya, body: {} }); check(refresh.result.data?.actorId === 'maya' && refresh.result.data.simulated === false, 'refresh_preserves_server_binding');
  const staleCookies = new Map(maya); const logout = await request('/api/v1/auth/logout', { jar: maya, body: {} }); check(logout.response.ok, 'logout_completes');
  denied(await request('/api/v1/auth/session', { jar: staleCookies }), 'saved_access_cookie_rejected_after_server_logout');
  const reopened = await login('maya'); check((await request('/api/v1/portal/order-history', { jar: reopened })).result.data?.customerId === 'maya', 'sign_in_after_logout_restores_owned_portal');
  report.realAuth = true; report.status = 'PASSED';
} catch (error) {
  report.status = 'FAILED'; report.failure = error instanceof Error && /^Hosted compatibility verification failed:/.test(error.message) ? error.message : 'The selected app request could not be verified.';
  const errorCode = [error?.code, error?.cause?.code, error?.name].find(value => ['UND_ERR_CONNECT_TIMEOUT','ECONNRESET','ENOTFOUND','EAI_AGAIN','ETIMEDOUT','AbortError','TimeoutError'].includes(value));
  report.failedRequest = { ...(error?.[requestFailure] ?? currentRequest), ...(errorCode ? { errorCode } : {}) }; // Preserve before finally's logout requests.
  process.exitCode = 1;
}
finally {
  for (const jar of sessions) if (jar.size) { try { await request('/api/v1/auth/logout', { jar, body: {} }); } catch { /* Evidence never includes tokens or provider response payloads. */ } }
  report.recordedAt = new Date().toISOString(); mkdirSync(`${root}/output/hosted-compatibility/app-runs`, { recursive: true });
  const reportPath = `${root}/output/hosted-compatibility/app-runs/${report.runId}.json`;
  const serialized = JSON.stringify(report, null, 2) + '\n';
  writeFileSync(reportPath, serialized, { flag: 'wx' });
  writeFileSync(`${root}/output/hosted-compatibility/app.json`, serialized);
  console.log(JSON.stringify({ status: report.status, realAuth: report.realAuth, checks: report.checks.length, reportPath }));
}
