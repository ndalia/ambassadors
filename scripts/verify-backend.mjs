import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';

const base = process.env.AMBASSADORS_DEMO_URL || 'http://127.0.0.1:3007';
const samples = {};
let cookie;
async function request(path, input, expectedCode) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: input === undefined ? 'GET' : 'POST',
    headers: { origin: base, ...(input === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
  });
  const result = await response.json();
  if (expectedCode) {
    assert.equal(result.ok, false, path);
    assert.equal(result.error.code, expectedCode, path);
    return result.error;
  }
  assert.equal(result.ok, true, `${path}: ${JSON.stringify(result)}`);
  if ((path === '/orders' || path === '/simulations/retry') && result.data.humanCase) assert.equal(response.status, 202);
  if (path === '/demo/session') cookie = response.headers.get('set-cookie')?.split(';')[0];
  return result.data;
}
async function persona(persona) { await request('/demo/session', { persona }); }
async function consent(key) {
  return request('/consents', { customerId: 'maya', productId: 'denim-wide-01', maxPriceCents: 8900, idempotencyKey: key });
}

await request('/dashboard', undefined, 'UNAUTHORIZED');
await persona('operator_demo');
const customers = await request('/customers');
assert.equal(customers.length, 3);
assert.equal((await request('/catalog')).length, 30);
const previews = await Promise.all(customers.map(customer => request('/campaigns/preview', { campaignId: 'fall-edit', customerId: customer.id })));
assert.ok(previews.every(preview => preview.recommendations.length === 10));
assert.equal(new Set(previews.map(preview => preview.recommendations.map(item => item.productId).join(','))).size, 3);
samples.recommendations = previews;
samples.campaign = await request('/campaigns/launch', { campaignId: 'fall-edit', idempotencyKey: 'http-campaign-001' });
assert.deepEqual(await request('/campaigns/launch', { campaignId: 'fall-edit', idempotencyKey: 'http-campaign-001' }), samples.campaign);

await persona('maya');
await request('/customers/jordan', undefined, 'UNAUTHORIZED');
await request('/consents', { customerId: 'jordan', productId: 'denim-wide-01', maxPriceCents: 8900, idempotencyKey: 'forged-consent-001' }, 'UNAUTHORIZED');
const approved = await consent('http-consent-001');
const consentReplay = await request('/consents', { customerId: 'maya', productId: 'denim-wide-01', maxPriceCents: 8900, idempotencyKey: 'http-consent-001' }, 'CONFLICT');
assert.equal(consentReplay.details.reason, 'CREDENTIAL_ALREADY_ISSUED');
assert.equal(JSON.stringify(consentReplay).includes(approved.authorizationToken), false);
const input = { customerId: 'maya', productId: 'denim-wide-01', qty: 1, authorizationToken: approved.authorizationToken, idempotencyKey: 'http-order-001', priceCents: 1, agentId: 'manager_demo' };
const attempt = await request('/orders', input);
assert.equal(attempt.run.state, 'needs_human');
assert.equal(attempt.humanCase.failureCode, 'STORE_FULFILLMENT_RULE_MISSING');
assert.equal(attempt.receipt, undefined);
assert.deepEqual(await request('/orders', input), attempt);
samples.humanRequired = attempt;

await persona('operator_demo');
samples.resolution = await request(`/cases/${attempt.humanCase.id}/resolve`, { operatorId: 'operator_demo', resolution: 'Complete under the existing Northline store fulfillment policy.', storeId: 'SF-STORE', evidence: 'Confirmed SF-STORE stock and the consented order below the $100 limit.', idempotencyKey: 'http-resolve-001' });
const [playbook] = await request('/playbooks');
assert.equal(playbook.status, 'proposed');
assert.equal(playbook.enabled, false);
await request(`/playbooks/${playbook.id}/approve`, { approverId: 'manager_demo', decision: 'approve', notes: 'Attempted approval by operator must be denied.', idempotencyKey: 'http-forged-approval' }, 'UNAUTHORIZED');
const resolvedRun = await request(`/runs/${attempt.run.id}`);
assert.equal(resolvedRun.state, 'completed');
assert.ok(resolvedRun.receiptId);
samples.operatorRun = resolvedRun;

await persona('manager_demo');
samples.playbook = await request(`/playbooks/${playbook.id}/approve`, { approverId: 'manager_demo', decision: 'approve', notes: 'Approved only after positive and negative policy checks.', idempotencyKey: 'http-approve-001' });
assert.equal(samples.playbook.status, 'approved');
assert.equal(samples.playbook.enabled, false);
const rolloutDetail = await request(`/playbooks/${playbook.id}/version/page?limit=20`);
assert.equal(rolloutDetail.playbook.id, playbook.id);
assert.equal(rolloutDetail.rollout.state, 'staged');
assert.equal(rolloutDetail.rollout.policyDigest, rolloutDetail.policyDigest);
samples.rollout = await request(`/playbooks/${playbook.id}/rollout`, {
  action: 'activate', expectedActorId: 'manager_demo', expectedVersion: rolloutDetail.rollout.version,
  policyDigest: rolloutDetail.policyDigest, idempotencyKey: 'http-rollout-activate-001',
});
assert.equal(samples.rollout.action, 'activate');
assert.equal(samples.rollout.rollout.state, 'active');
const activePlaybook = (await request('/playbooks')).find(item => item.id === playbook.id);
assert.equal(activePlaybook?.enabled, true);
await persona('maya');
const repeatConsent = await consent('http-consent-002');
const repeatInput = { customerId: 'maya', productId: 'denim-wide-01', qty: 1, authorizationToken: repeatConsent.authorizationToken, idempotencyKey: 'http-order-002' };
samples.automated = await request('/simulations/retry', repeatInput);
assert.equal(samples.automated.run.state, 'completed');
assert.equal(samples.automated.receipt.totalCents, 8900);
assert.equal(samples.automated.receipt.kind, 'simulated_store_fulfillment');
assert.deepEqual(await request('/simulations/retry', repeatInput), samples.automated);
assert.deepEqual(await request(`/runs/${samples.automated.run.id}`), samples.automated.run);

await persona('operator_demo');
samples.dashboard = await request('/dashboard');
assert.equal(samples.dashboard.orders, 2);
assert.equal(samples.dashboard.escalations, 1);
assert.equal(samples.dashboard.automatedPlaybookReuses, 1);
assert.equal(samples.dashboard.a2aRequests, 0);
assert.equal(samples.dashboard.dataMode, 'live_demo');
assert.equal((await request('/cases')).length, 1);
const output = process.env.AMBASSADORS_SAMPLE_OUTPUT;
if (output) writeFileSync(output, JSON.stringify(samples, null, 2) + '\n');
console.log(JSON.stringify({ status: 'PASSED', receipts: [resolvedRun.receiptId, samples.automated.receipt.id], runIds: [resolvedRun.id, samples.automated.run.id], dashboard: samples.dashboard }, null, 2));
