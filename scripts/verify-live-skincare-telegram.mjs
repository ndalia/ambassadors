// One explicitly confirmed live Maya experience. Never creates a replacement intent.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

if (process.argv.length !== 3 || process.argv[2] !== '--confirm-single-maya-experience') {
  throw new Error('Use --confirm-single-maya-experience only after authorizing one bounded model call and four Telegram messages to the configured fictional Maya demo chat.');
}
const origin = 'http://127.0.0.1:3016';
const directory = resolve('output/dew-edit');
const intentPath = `${directory}/live-telegram-intent.json`;
const evidencePath = `${directory}/live-telegram-verification.json`;
mkdirSync(directory, { recursive: true });
const sql = query => {
  try {
    return JSON.parse(execFileSync('psql', ['-X', '-qAt', '-h', '127.0.0.1', '-p', '54329', '-d', 'ambassadors_skincare_demo', '-v', 'ON_ERROR_STOP=1'],
      { input: query, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim());
  } catch { throw new Error('The dedicated local skincare database read failed. No private database output was printed.'); }
};
let cookie = '';
async function api(path, body) {
  const response = await fetch(`${origin}${path}`, { method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { ...(body === undefined ? {} : { origin, 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json();
  if (!response.ok || result.ok !== true) throw new Error(`The local API rejected ${path}: ${result.error?.code || response.status}.`);
  if (path === '/api/v1/demo/session') cookie = response.headers.get('set-cookie')?.split(';')[0] || '';
  return result.data;
}
const writeEvidence = value => {
  writeFileSync(`${evidencePath}.tmp`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${evidencePath}.tmp`, evidencePath);
};
const preflight = sql(`select jsonb_build_object('database',current_database(),'scenario',(select name from ambassadors_local_boot.scenario where id),
 'durableEnabled',(select enabled from ambassadors_local_workflow_jobs.config where id),
 'queues',jsonb_build_object(
 'purchaseTransactional',(select count(*) from ambassadors_local_workflow_jobs.jobs where state in ('queued','running') and workflow_id in ('purchase_confirmation','shipment_delay_update')),
 'purchaseRecommendation',(select count(*) from ambassadors_local_workflow_jobs.jobs where state in ('queued','running') and workflow_id in ('personalized_followup','shipment_recovery_offer')),
 'merchantTransactional',(select count(*) from ambassadors_local_merchant.notifications where state in ('queued','running') and workflow_id in ('purchase_confirmation','shipment_delay_update')),
 'merchantRecommendation',(select count(*) from ambassadors_local_merchant.notifications where state in ('queued','running') and workflow_id in ('personalized_followup','shipment_recovery_offer')),
 'operatorReply',(select count(*) from ambassadors_local_replies.responses where status in ('queued','running')),
 'recommendationRefresh',(select count(*) from ambassadors_local_telegram_feedback.refreshes where state in ('queued','running')),
 'manualExperience',(select count(*) from ambassadors_local_customer_experiences.commands where state in ('queued','running'))));`);
assert.equal(preflight.database, 'ambassadors_skincare_demo'); assert.equal(preflight.scenario, 'skincare');
const intent = existsSync(intentPath) ? JSON.parse(readFileSync(intentPath, 'utf8')) : {
  customerId: 'maya', expectedActorId: 'operator_demo', idempotencyKey: `dew-edit-live-maya-${randomUUID()}`, createdAt: new Date().toISOString(), origin,
};
assert.equal(intent.customerId, 'maya'); assert.equal(intent.expectedActorId, 'operator_demo'); assert.equal(intent.origin, origin);
assert.match(intent.idempotencyKey, /^dew-edit-live-maya-[0-9a-f-]{36}$/);
// A no-row lookup is encoded as null, never mistaken for completion.
const findCommand = () => {
  try { return sql(`select coalesce((select jsonb_build_object('id',id,'state',state) from ambassadors_local_customer_experiences.commands where org_id='northline' and actor_id='operator_demo' and customer_id='maya' and idempotency_key='${intent.idempotencyKey}'),'null'::jsonb);`); }
  catch { throw new Error('Exact-intent command lookup failed; do not submit another experience.'); }
};
let evidence = existsSync(evidencePath) ? JSON.parse(readFileSync(evidencePath, 'utf8')) : { status: 'prepared', customerId: 'maya', idempotencyKey: intent.idempotencyKey,
  origin, preflight, attempted: false, providerAcceptanceOnly: true };
assert.equal(evidence.idempotencyKey, intent.idempotencyKey);
let command = findCommand();
if (!command) {
  if (evidence.attempted) throw new Error('The previously attempted intent has no verified command. Preserve the intent; no replacement request was sent.');
  assert.equal(preflight.durableEnabled, true);
  await api('/api/v1/demo/session', { persona: 'operator_demo' });
  const health = await api('/api/workflows/health');
  assert.equal(health.enabled, true); assert.ok(health.activeProcesses >= 1, 'A live local workflow worker is required.');
  assert.ok(Object.values(preflight.queues).every(count => count === 0), 'Unrelated work is queued; do not enable extra effects.');
  if (!existsSync(intentPath)) writeFileSync(intentPath, `${JSON.stringify(intent, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  evidence = { ...evidence, attempted: true, status: 'submitted', submittedAt: new Date().toISOString() }; writeEvidence(evidence);
  try {
    command = await api('/api/v1/customer-experiences', { customerId: intent.customerId, expectedActorId: intent.expectedActorId, idempotencyKey: intent.idempotencyKey });
  } catch {
    command = findCommand();
    if (!command) {
      writeEvidence({ ...evidence, status: 'unknown', reason: 'Submission response and exact-intent command were not verified.' });
      throw new Error('Submission is unresolved. No retry or new idempotency key was issued.');
    }
  }
}
writeEvidence({ ...evidence, commandId: command.id });
const deadline = Date.now() + 180000;
let current;
do {
  // Read-only exact-intent recovery also works after all provider processes stop.
  current = sql(`select public.ambassadors_local_customer_experience_get('northline','operator_demo','${command.id}');`);
  writeEvidence({ ...evidence, commandId: command.id, command: current, checkedAt: new Date().toISOString() });
  if (!['queued', 'running'].includes(current.state)) break;
  if (Date.now() >= deadline) throw new Error('The bounded wait ended. Preserve this exact intent; do not create another command.');
  await delay(2000);
} while (true);
const proof = sql(`select jsonb_build_object('commandId',c.id,'state',c.state,'effectiveOutcome',ambassadors_local_customer_experiences.effective_outcome(c),
 'taskId',c.task_id,'model',jsonb_build_object('receiptId',r.id,'status',r.status,'model',r.result_json->'metadata'->>'model',
 'providerResponseRecorded',coalesce(r.result_json->'metadata'->>'responseId','') like 'resp_%','inputTokens',r.result_json->'metadata'->'inputTokens','outputTokens',r.result_json->'metadata'->'outputTokens'),
 'intro',jsonb_build_object('receiptId',p.id,'status',p.status,'providerMessageId',p.message_id,'contactBindingMatches',p.chat_hash=encode(public.digest(co.chat_id,'sha256'),'hex') and p.contact_revision=co.revision,'recipientMasked',case when p.chat_hash=encode(public.digest(co.chat_id,'sha256'),'hex') then '…'||right(co.chat_id,4) else null end),
 'photos',coalesce((select jsonb_agg(jsonb_build_object('receiptId',ch.id,'productId',ch.product_id,'status',ch.status,'providerMessageId',ch.message_id) order by ch.created_at,ch.id)
  from ambassadors_local_telegram.children ch where ch.parent_id=p.id),'[]'::jsonb))
 from ambassadors_local_customer_experiences.commands c left join ambassadors_local_reasoning.receipts r on r.id=c.reasoning_receipt_id
 left join ambassadors_local_telegram.receipts p on p.id=c.delivery_receipt_id left join ambassadors_local_contacts.contacts co on co.id=p.contact_id where c.id='${command.id}';`);
const passed = current.state === 'accepted' && proof.effectiveOutcome === 'accepted' && proof.model.status === 'ready' && proof.model.providerResponseRecorded === true
  && proof.intro.status === 'accepted' && !!proof.intro.providerMessageId && proof.intro.contactBindingMatches === true && proof.photos.length === 3
  && proof.photos.every(photo => photo.status === 'accepted' && !!photo.providerMessageId && photo.productId.startsWith('dew-'));
writeEvidence({ ...evidence, status: passed ? 'PASSED' : 'needs_attention', commandId: command.id, command: current, proof, checkedAt: new Date().toISOString(),
  boundedRequest: { customerExperiences: 1, modelExplanations: 1, introMessages: 1, productPhotos: 3 }, providerAcceptanceOnly: true });
assert.ok(passed, 'The live run did not establish all required acceptance receipts. No automatic retry was issued.');
console.log(JSON.stringify({ status: 'PASSED', customerId: 'maya', commandId: command.id, acceptedIntro: 1, acceptedProductPhotos: 3,
  savedModelExplanation: true, evidencePath, providerAcceptanceOnly: true }, null, 2));
