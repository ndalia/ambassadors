import assert from 'node:assert/strict';

const base = process.env.AMBASSADORS_DEMO_URL || 'http://127.0.0.1:3000';
const origin = new URL(base);
assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname) && origin.protocol === 'http:', 'This verifier requires the local demo.');
const drafts = [];
const contexts = [];
async function call(path, input, cookie, expectedCode) {
  const response = await fetch(`${base}/api/v1${path}`, { method: input === undefined ? 'GET' : 'POST',
    headers: { origin: base, ...(input ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    ...(input ? { body: JSON.stringify(input) } : {}) });
  const result = await response.json();
  if (expectedCode) { assert.equal(result.ok, false); assert.equal(result.error.code, expectedCode); return; }
  assert.equal(result.ok, true, `${path}: ${JSON.stringify(result)}`);
  return { data: result.data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}
for (const persona of ['maya', 'jordan', 'priya']) {
  const { cookie } = await call('/demo/session', { persona });
  const key = () => `outreach-verify-${crypto.randomUUID()}`;
  await call('/customer-agent/bootstrap', { idempotencyKey: key() }, cookie);
  const { data: brain } = await call('/customer-agent/brain', undefined, cookie);
  let { data: task } = await call('/customer-agent/tasks', { kind: 'prepare_recommendations', idempotencyKey: key() }, cookie);
  await call(`/customer-agent/tasks/${task.id}/outreach`, undefined, cookie, 'CONFLICT');
  for (let step = 0; step < 2; step++) ({ data: task } = await call(`/customer-agent/tasks/${task.id}/advance`, { expectedVersion: task.version, idempotencyKey: key() }, cookie));
  assert.equal(task.state, 'input_required');
  assert.equal(task.checkpoint.step, 'proposals_ready');
  const { data: draft } = await call(`/customer-agent/tasks/${task.id}/outreach`, undefined, cookie);
  assert.equal(draft.customerId, persona);
  assert.equal(draft.state, 'draft');
  assert.equal(draft.delivery.state, 'not_configured');
  assert.ok(draft.analysis.priceCents <= brain.profile.budgetCents);
  const { data: surface } = await call(`/customer-agent/tasks/${task.id}/surface`, undefined, cookie);
  assert.equal(surface.taskId, task.id);
  assert.equal(surface.expectedVersion, task.version);
  contexts.push({ persona, taskId: task.id, cookie });
  drafts.push(draft);
}
assert.equal(new Set(drafts.map(draft => draft.message)).size, 3);
await call(`/customer-agent/tasks/${contexts[0].taskId}/outreach`, undefined, contexts[1].cookie, 'NOT_FOUND');
await call(`/customer-agent/tasks/${contexts[0].taskId}/outreach`, undefined, undefined, 'UNAUTHORIZED');
console.log(JSON.stringify({ status: 'PASSED', mode: 'local_persisted_drafts', drafts }, null, 2));
