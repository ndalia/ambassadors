import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

if (process.argv.slice(2).join(' ') !== '--confirm-demo-mutations') throw new Error('Usage: node scripts/verify-skincare-ingress.mjs --confirm-demo-mutations');
const target = new URL(process.env.AMBASSADORS_DEMO_URL || 'http://127.0.0.1:3016');
assert.ok(target.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) && !target.username && !target.password
  && target.pathname === '/' && !target.search && !target.hash, 'An exact HTTP loopback origin is required.');
const base = target.origin;
const credential = process.env.AMBASSADORS_ZAPIER_TOKEN || (process.env.AMBASSADORS_ZAPIER_CREDENTIAL_FILE
  ? readFileSync(process.env.AMBASSADORS_ZAPIER_CREDENTIAL_FILE, 'utf8').trim() : '');
assert.ok(credential.length >= 32 && credential.trim() === credential, 'Provide the dedicated server integration credential through environment or a private file.');
const customerId = 'customer-00000000-0000-4000-8000-000000000011';
const productId = 'dew-travel-cleanser';
const key = `skincare-ingress-${Date.now()}`;
let cookie;
async function request(path, body, { integration = false, code, token = credential } = {}) {
  const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { ...(integration ? { authorization: `Bearer ${token}` } : { origin: base, ...(cookie ? { cookie } : {}) }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) });
  const result = await response.json();
  if (code) { assert.equal(result.ok, false, `${path} should reject`); assert.equal(result.error.code, code, path); return result.error; }
  assert.equal(result.ok, true, `${path}: ${result.error?.code || response.status}`);
  if (path.endsWith('/session')) cookie = response.headers.get('set-cookie')?.split(';')[0];
  return result.data;
}
const staff = path => request(`/api/v1${path}`);
const integration = (path, body, options) => request(`/api/integrations/zapier${path}`, body, { integration: true, ...options });
const preferenceFields = beauty => ({ routineInterests: beauty.routineInterests, productPreferences: beauty.productPreferences });
const productFields = beauty => ({ routineStep: beauty.routineStep, benefits: beauty.benefits, features: beauty.features });
await request('/api/v1/demo/session', { persona: 'operator_demo' });
assert.equal((await request('/api/workflows/health')).enabled, false, 'Disable messaging workers for this verification.');
const overview = await staff('/demo/skincare/overview');
assert.equal(overview.brand.name, 'Dew Edit');
const originalCustomer = await staff(`/customers/${customerId}/context`);
const catalog = await staff('/catalog');
const originalProduct = catalog.find(product => product.id === productId);
const originalLaunch = catalog.find(product => product.id === 'dew-lip-drop').beauty.launch;
assert.ok(originalCustomer.customer.beauty && originalProduct.beauty);
const originalPreferences = preferenceFields(originalCustomer.customer.beauty);
const originalAttributes = productFields(originalProduct.beauty);
await integration(`/customers/${customerId}/revision`, undefined, { token: 'invalid-integration-credential', code: 'UNAUTHORIZED' });
const customerRevision = await integration(`/customers/${customerId}/revision`);
const customerEvent = { eventId: `${key}-customer`, customerId, occurredAt: new Date().toISOString(), expectedRevision: customerRevision.revision,
  patch: { beauty: { routineInterests: ['lip-care', 'glow'], productPreferences: ['glossy', 'tinted'] } } };
const customerReceipt = await integration('/customer-updates', customerEvent);
assert.equal(customerReceipt.status, 'applied');
assert.ok(customerReceipt.appliedFields.includes('beauty'));
assert.deepEqual(await integration('/customer-updates', customerEvent), customerReceipt);
await integration('/customer-updates', { ...customerEvent, patch: { beauty: originalPreferences } }, { code: 'CONFLICT' });
const staleCustomer = await integration('/customer-updates', { ...customerEvent, eventId: `${key}-customer-stale`,
  occurredAt: new Date(Date.parse(customerEvent.occurredAt) - 1000).toISOString(), expectedRevision: customerReceipt.revision });
assert.equal(staleCustomer.status, 'ignored_stale');
await integration('/customer-updates', { ...customerEvent, eventId: `${key}-forged-vip`, patch: { beauty: { ...customerEvent.patch.beauty, vipEarlyAccess: true } } }, { code: 'INVALID_INPUT' });
const changedCustomer = await staff(`/customers/${customerId}/context`);
assert.deepEqual(preferenceFields(changedCustomer.customer.beauty), customerEvent.patch.beauty);
assert.equal(changedCustomer.customer.beauty.vipEarlyAccess, originalCustomer.customer.beauty.vipEarlyAccess);
assert.equal(changedCustomer.customer.beauty.source, 'zapier_customer_updates');
assert.notDeepEqual(changedCustomer.recommendations.slice(0, 3).map(item => item.product.id), originalCustomer.recommendations.slice(0, 3).map(item => item.product.id));
const beforeProductScore = changedCustomer.recommendations.find(item => item.product.id === productId).score;
const productRevision = await integration(`/catalog/${productId}/revision`);
const productEvent = { eventId: `${key}-product`, productId, occurredAt: new Date().toISOString(), expectedRevision: productRevision.revision,
  patch: { beauty: { routineStep: 'travel', benefits: ['lip-care', 'glow'], features: ['glossy', 'tinted'] } } };
const productReceipt = await integration('/catalog-updates', productEvent);
assert.equal(productReceipt.status, 'applied');
assert.ok(productReceipt.appliedFields.includes('beauty'));
assert.deepEqual(await integration('/catalog-updates', productEvent), productReceipt);
await integration('/catalog-updates', { ...productEvent, patch: { beauty: originalAttributes } }, { code: 'CONFLICT' });
const staleProduct = await integration('/catalog-updates', { ...productEvent, eventId: `${key}-product-stale`,
  occurredAt: new Date(Date.parse(productEvent.occurredAt) - 1000).toISOString(), expectedRevision: productReceipt.revision });
assert.equal(staleProduct.status, 'ignored_stale');
await integration('/catalog-updates', { ...productEvent, eventId: `${key}-forged-launch`, patch: { beauty: { ...productEvent.patch.beauty, launch: originalLaunch } } }, { code: 'INVALID_INPUT' });
const changedProducts = await staff('/catalog');
assert.deepEqual(changedProducts.find(product => product.id === productId).beauty, productEvent.patch.beauty);
assert.deepEqual(changedProducts.find(product => product.id === 'dew-lip-drop').beauty.launch, originalLaunch);
const afterProduct = await staff(`/customers/${customerId}/context`);
assert.ok(afterProduct.recommendations.find(item => item.product.id === productId).score > beforeProductScore, 'Catalog facts must affect the canonical ranking.');

// Restore the two fixture values through new source events; retain audit/replay evidence.
const restoreProduct = await integration('/catalog-updates', { eventId: `${key}-restore-product`, productId, occurredAt: new Date().toISOString(),
  expectedRevision: productReceipt.revision, patch: { beauty: originalAttributes } });
assert.equal(restoreProduct.status, 'applied');
const restoreCustomer = await integration('/customer-updates', { eventId: `${key}-restore-customer`, customerId, occurredAt: new Date().toISOString(),
  expectedRevision: customerReceipt.revision, patch: { beauty: originalPreferences } });
assert.equal(restoreCustomer.status, 'applied');
assert.deepEqual(preferenceFields((await staff(`/customers/${customerId}/context`)).customer.beauty), originalPreferences);
const after = await staff('/demo/skincare/overview');
assert.deepEqual(after.outcomes, overview.outcomes, 'Integration verification must not create commerce outcomes.');
console.log(JSON.stringify({ status: 'PASSED', authenticatedCustomerUpdate: customerReceipt.id, authenticatedCatalogUpdate: productReceipt.id,
  replay: 'unchanged', stale: 'ignored', changedPayload: 'conflict', recommendations: 'updated', vipAndLaunch: 'unchanged', restored: true, providerCalls: 0 }, null, 2));
