import assert from 'node:assert/strict';

// Mutates only the explicitly selected local skincare scenario. No provider sends or reset.
const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== '--confirm-demo-mutations') {
  throw new Error('Usage: node scripts/verify-skincare-demo.mjs --confirm-demo-mutations (fresh isolated skincare scenario required)');
}
const url = new URL(process.env.AMBASSADORS_DEMO_URL || 'http://127.0.0.1:3016');
assert.ok(['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash, 'An exact loopback origin is required.');
const base = url.origin;
const keys = `skincare-${Date.now()}`;
const secondaryVip = 'customer-00000000-0000-4000-8000-000000000004';
const cookies = { staff: '', portal: '' };

async function request(path, body, expectedCode, jar = 'staff') {
  const response = await fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { origin: base, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookies[jar] ? { cookie: cookies[jar] } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const result = await response.json();
  if (expectedCode) {
    assert.equal(result.ok, false, `${path} should reject`);
    assert.equal(result.error.code, expectedCode, `${path}: ${result.error.code}`);
    return result.error;
  }
  assert.equal(result.ok, true, `${path}: ${result.error?.code || response.status}`);
  if (path.endsWith('/session')) cookies[jar] = response.headers.get('set-cookie')?.split(';')[0] || '';
  return result.data;
}
const api = (path, body, code) => request(`/api/v1${path}`, body, code);
const persona = value => api('/demo/session', { persona: value });
const portal = (path, body, code) => request(`/api/portal${path}`, body, code, 'portal');
const buyInput = (customerId, productId, authorizationToken, suffix) => ({ customerId, productId, qty: 1, authorizationToken, idempotencyKey: `${keys}-${suffix}` });
const consent = (customerId, product, suffix) => api('/consents', { customerId, productId: product.id, maxPriceCents: product.priceCents, idempotencyKey: `${keys}-${suffix}` });

await api('/demo/skincare/overview', undefined, 'UNAUTHORIZED');
await persona('operator_demo');
const health = await request('/api/workflows/health');
assert.equal(health.enabled, false, 'Disable durable workers for this no-provider HTTP rehearsal.');
assert.equal(health.activeProcesses, 0, 'No workflow worker may be active for this rehearsal.');
const before = await api('/demo/skincare/overview');
assert.equal(before.brand.name, 'Dew Edit');
assert.equal(before.audience.total, 12);
assert.equal(before.audience.vip, 4);
assert.equal(before.outcomes.completedOrders, 0, 'Reset only the isolated skincare scenario before another rehearsal.');
const products = await api('/catalog');
assert.equal(products.length, 8);
const drop = products.find(product => product.id === 'dew-lip-drop');
assert.ok(drop?.beauty?.launch, 'The drop must have persisted launch attributes.');
const customers = await api('/customers');
assert.equal(customers.length, 12);
const previews = await Promise.all(customers.map(customer => api('/campaigns/preview', { campaignId: 'dew-drop', customerId: customer.id })));
const selected = ['maya', 'jordan', 'priya'].map(id => previews.find(preview => preview.customerId === id));
assert.ok(selected.every(preview => preview?.recommendations.length), 'Each selected customer needs eligible recommendations.');
assert.equal(new Set(selected.map(preview => preview.recommendations.slice(0, 3).map(item => item.productId).join(','))).size, 3);
assert.ok(selected[0].recommendations.some(item => item.productId === drop.id));
assert.ok(selected.slice(1).every(preview => !preview.recommendations.some(item => item.productId === drop.id)), 'Non-VIPs cannot receive a locked drop recommendation.');
const launchInput = { campaignId: 'dew-drop', idempotencyKey: `${keys}-launch` };
const launched = await api('/campaigns/launch', launchInput);
assert.deepEqual(await api('/campaigns/launch', launchInput), launched);

await persona('jordan');
await api('/customer-agent/bootstrap', { idempotencyKey: `${keys}-jordan-agent` });
let jordanTask = await api('/customer-agent/tasks', { kind: 'prepare_recommendations', idempotencyKey: `${keys}-jordan-task` });
for (let step = 0; step < 2; step++) {
  jordanTask = await api(`/customer-agent/tasks/${jordanTask.id}/advance`, { expectedVersion: jordanTask.version, idempotencyKey: `${keys}-jordan-step-${step}` });
}
assert.equal(jordanTask.checkpoint.step, 'proposals_ready');
assert.ok(jordanTask.checkpoint.proposals.proposals.every(item => item.productId !== 'dew-cleanser'), 'Canonical tasks must exclude Jordan’s seeded purchase.');
assert.deepEqual(jordanTask.checkpoint.proposals.proposals.slice(0, 3).map(item => item.productId), selected[1].recommendations.slice(0, 3).map(item => item.productId));
await api('/consents', { customerId: 'jordan', productId: drop.id, maxPriceCents: drop.priceCents, idempotencyKey: `${keys}-nonvip` }, 'UNAUTHORIZED');
await api('/orders', buyInput('jordan', drop.id, 'forged-nonvip-consent-token-long-enough', 'nonvip-order'), 'CONSENT_REQUIRED');
await persona('maya');
await api('/customers/jordan', undefined, 'UNAUTHORIZED');
await api('/orders', buyInput('maya', drop.id, 'missing-consent-token-that-is-long-enough', 'missing'), 'CONSENT_REQUIRED');
const approval = await consent('maya', drop, 'consent-first');
const replay = await api('/consents', { customerId: 'maya', productId: drop.id, maxPriceCents: drop.priceCents, idempotencyKey: `${keys}-consent-first` }, 'CONFLICT');
assert.equal(replay.details.reason, 'CREDENTIAL_ALREADY_ISSUED');
assert.equal(JSON.stringify(replay).includes(approval.authorizationToken), false);
const firstInput = { ...buyInput('maya', drop.id, approval.authorizationToken, 'order-first'), priceCents: 1, agentId: 'manager_demo' };
const first = await api('/orders', firstInput);
assert.equal(first.run.state, 'needs_human');
assert.equal(first.humanCase.failureCode, 'STORE_FULFILLMENT_RULE_MISSING');
assert.deepEqual(await api('/orders', firstInput), first);

await persona('operator_demo');
const resolveInput = { operatorId: 'operator_demo', storeId: 'SF-STORE', resolution: 'Fulfilled the authorized lip drop from verified reserve inventory.',
  evidence: 'Existing standing policy permits reserve fulfillment below the price limit; current reserve stock was verified.', idempotencyKey: `${keys}-resolve` };
const resolved = await api(`/cases/${first.humanCase.id}/resolve`, resolveInput);
assert.deepEqual(await api(`/cases/${first.humanCase.id}/resolve`, resolveInput), resolved);
const playbook = (await api('/playbooks')).find(item => item.sourceCaseId === first.humanCase.id);
assert.equal(playbook?.status, 'proposed');
await api(`/playbooks/${playbook.id}/approve`, { approverId: 'operator_demo', decision: 'approve', notes: 'Operator cannot approve their own proposed workflow.', idempotencyKey: `${keys}-bypass` }, 'UNAUTHORIZED');
await persona('manager_demo');
const review = { approverId: 'manager_demo', decision: 'approve', notes: 'Approved only for existing reserve stock, within the fixed limit and with fresh customer consent.', idempotencyKey: `${keys}-approve` };
const stagedPlaybook = await api(`/playbooks/${playbook.id}/approve`, review);
assert.equal(stagedPlaybook.status, 'approved');
assert.equal(stagedPlaybook.enabled, false);
const rolloutDetail = await api(`/playbooks/${playbook.id}/version/page?limit=20`);
assert.equal(rolloutDetail.playbook.id, playbook.id);
assert.equal(rolloutDetail.rollout.state, 'staged');
assert.equal(rolloutDetail.rollout.policyDigest, rolloutDetail.policyDigest);
const activation = await api(`/playbooks/${playbook.id}/rollout`, {
  action: 'activate', expectedActorId: 'manager_demo', expectedVersion: rolloutDetail.rollout.version,
  policyDigest: rolloutDetail.policyDigest, idempotencyKey: `${keys}-activate`,
});
assert.equal(activation.action, 'activate');
assert.equal(activation.rollout.state, 'active');
const activePlaybook = (await api('/playbooks')).find(item => item.id === playbook.id);
assert.equal(activePlaybook?.enabled, true);

await persona(secondaryVip);
const secondApproval = await consent(secondaryVip, drop, 'consent-second');
const secondInput = buyInput(secondaryVip, drop.id, secondApproval.authorizationToken, 'order-second');
const second = await api('/simulations/retry', secondInput);
assert.equal(second.run.state, 'completed');
assert.equal(second.receipt.kind, 'simulated_store_fulfillment');
assert.equal(second.receipt.totalCents, drop.priceCents);
assert.deepEqual(await api('/simulations/retry', secondInput), second);

await persona('operator_demo');
const jordan = await api('/customers/jordan/context');
const original = jordan.purchaseHistory.find(order => order.source !== 'merchant_reported');
assert.ok(original, 'Jordan needs the canonical seeded completed order.');
let recovery = await api('/recovery-cases', { orderId: original.orderId, delayEvidence: 'The fictional carrier record shows a delayed parcel; the customer contacted the brand for help.', idempotencyKey: `${keys}-delay` });
assert.equal(recovery.recoveryCase.customerId, 'jordan');
assert.ok(recovery.matches.length, 'The delayed order must have an eligible skincare recovery product.');
const match = recovery.matches[0];
recovery = await api(`/recovery-cases/${recovery.recoveryCase.id}/proposals`, { productId: match.product.id, expectedVersion: recovery.recoveryCase.version, idempotencyKey: `${keys}-proposal` });
const offer = recovery.recoveryCase.offer;
assert.equal(offer.status, 'proposed');
await api(`/recovery-offers/${offer.id}/decision`, { decision: 'approve', expectedVersion: offer.version, reviewNotes: 'An operator cannot activate their own recovery proposal.', idempotencyKey: `${keys}-recovery-bypass` }, 'UNAUTHORIZED');
await persona('manager_demo');
recovery = await api(`/recovery-offers/${offer.id}/decision`, { decision: 'approve', expectedVersion: offer.version, reviewNotes: 'Approved the exact product, discounted price, single quantity and expiry for this delayed order.', idempotencyKey: `${keys}-recovery-review` });
assert.equal(recovery.recoveryCase.offer.status, 'approved');
await portal('/session', { customerId: 'jordan' });
const visible = (await portal('/recovery-offers?customerId=jordan')).offers.find(item => item.id === offer.id);
assert.equal(visible.canPurchase, true);
assert.equal(visible.originalOrderId, original.orderId);
await portal(`/recovery-offers/${offer.id}/consents`, { customerId: 'jordan', expectedVersion: visible.version, priceCents: 1, idempotencyKey: `${keys}-forged-offer` }, 'INVALID_INPUT');
const recoveryApproval = await portal(`/recovery-offers/${offer.id}/consents`, { customerId: 'jordan', expectedVersion: visible.version, idempotencyKey: `${keys}-recovery-consent` });
await persona('jordan');
const recoveryOrderInput = buyInput('jordan', visible.product.id, recoveryApproval.authorizationToken, 'recovery-order');
const recoveryOrder = await api('/orders', recoveryOrderInput);
assert.equal(recoveryOrder.run.state, 'completed');
assert.equal(recoveryOrder.receipt.totalCents, visible.priceCents);
assert.deepEqual(await api('/orders', recoveryOrderInput), recoveryOrder);

await persona('operator_demo');
const after = await api('/demo/skincare/overview');
assert.equal(after.outcomes.completedOrders, 3);
assert.equal(after.outcomes.seedHistoryOrders, before.outcomes.seedHistoryOrders);
assert.equal(after.outcomes.revenueCents, drop.priceCents * 2 + visible.priceCents);
assert.equal(after.outcomes.resolvedCases, 1);
assert.equal(after.outcomes.playbookReuses, 1);
assert.equal(after.outcomes.receipts.length, 3);
const dropReceipts = after.outcomes.receipts.filter(receipt => receipt.productId === drop.id);
assert.equal(dropReceipts.length, 2);
assert.ok(dropReceipts.every(receipt => receipt.offer?.campaignId === 'dew-drop' && Date.parse(receipt.offer.generatedAt) <= Date.parse(receipt.completedAt)),
  'Both drop receipts must link to matching saved pre-purchase campaign offers, without claiming causation.');
assert.equal((await api('/cases')).length, 1);
console.log(JSON.stringify({ status: 'PASSED', scenario: 'skincare', audience: after.audience, orders: after.outcomes.completedOrders,
  revenueCents: after.outcomes.revenueCents, seedHistoryOrders: after.outcomes.seedHistoryOrders,
  receipts: after.outcomes.receipts.map(receipt => receipt.id), resolvedCases: after.outcomes.resolvedCases,
  playbookReuses: after.outcomes.playbookReuses, providerCalls: 0 }, null, 2));
