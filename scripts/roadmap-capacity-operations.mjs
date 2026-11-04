import { randomUUID } from 'node:crypto';
import { CAPACITY_MARKER } from './roadmap-capacity-http.mjs';

const check = (value, message) => { if (!value) throw new Error(message); };

const boundedWorkerCounts = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = ['admitted', 'accepted', 'queued', 'running', 'attention'];
  if (!fields.every(field => Number.isSafeInteger(value[field]) && value[field] >= 0)) return null;
  const distinctReceipts = value.distinctReceipts ?? value.receipts;
  if (!Number.isSafeInteger(distinctReceipts) || distinctReceipts < 0) return null;
  return { admitted: value.admitted, accepted: value.accepted, queued: value.queued, running: value.running, attention: value.attention, distinctReceipts };
};

function workerFailure(error, phase, target, sql, countsSql) {
  let counts = null;
  try { counts = boundedWorkerCounts(JSON.parse(sql(countsSql))); } catch {}
  counts ??= boundedWorkerCounts(error?.capacityFailure?.counts);
  const latestWorkerProgress = Number.isSafeInteger(error?.capacityFailure?.latestWorkerProgress)
    && error.capacityFailure.latestWorkerProgress >= 0 && error.capacityFailure.latestWorkerProgress <= 10_000
    ? error.capacityFailure.latestWorkerProgress : null;
  const failure = new Error('The capacity campaign worker failed before its target.');
  failure.capacityFailure = { phase, target, latestWorkerProgress, counts };
  return failure;
}

/** Called only inside the HTTP harness's newly created, provider-free database. */
export async function verifyCapacityOperations({ origin, jsonRequest, dataOf, sql, quoteLiteral, staffSessions, runWorker, restartDatabase, signal }) {
  const operator = { cookie: staffSessions.find(item => item.actor === 'operator_demo').cookie };
  const manager = { cookie: staffSessions.find(item => item.actor === 'manager_demo').cookie };
  const endpoint = path => origin + '/api/v1' + path;
  const request = (path, headers, json) => {
    signal?.throwIfAborted();
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
    return jsonRequest(endpoint(path), { headers: { ...headers, origin }, signal: requestSignal, ...(json === undefined ? {} : { method: 'POST', json }) });
  };
  // Obtain the HTTP-only fixture cookie without logging it or deriving authority client-side.
  const customerResponse = await request('/demo/session', {}, { persona: 'maya' });
  const customerSession = dataOf(customerResponse, 'capacity customer session');
  check(customerSession.actorId === 'maya' && customerSession.customerId === 'maya' && customerSession.role === 'customer', 'The capacity customer session did not match Maya.');
  const customerCookie = customerResponse.response.headers.get('set-cookie')?.split(';', 1)[0];
  check(customerCookie?.startsWith('ambassadors_demo_session='), 'The capacity customer cookie is missing.');
  const customer = { cookie: customerCookie };
  const key = 'capacity-race-' + randomUUID();
  const consent = dataOf(await request('/consents', customer, { customerId: 'maya', productId: 'dew-lip-drop', maxPriceCents: 2400, idempotencyKey: 'consent-' + key }), 'capacity purchase consent');
  const input = { customerId: 'maya', productId: 'dew-lip-drop', qty: 1, authorizationToken: consent.authorizationToken, idempotencyKey: key };
  const attempts = await Promise.all(Array.from({ length: 10 }, () => request('/orders', customer, input)));
  check(attempts.every(item => item.response.status === 202), 'The capacity purchase race did not produce pending governed outcomes.');
  const orders = attempts.map(item => dataOf(item, 'capacity purchase race'));
  const distinctOrders = new Set(orders.map(item => item.orderId)).size;
  const distinctRuns = new Set(orders.map(item => item.run.id)).size;
  const distinctCases = new Set(orders.map(item => item.humanCase?.id)).size;
  check(distinctOrders === 1 && distinctRuns === 1 && distinctCases === 1 && orders[0].humanCase, 'The capacity purchase race duplicated an effect.');

  const product = CAPACITY_MARKER + '-stock-race';
  sql(`insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) values(${quoteLiteral(product)},'northline','Synthetic one-unit race','tops','navy',array['capacity'],1000,false);
    insert into public.inventory(id,org_id,product_id,location_id,qty) values(${quoteLiteral(product + '-online')},'northline',${quoteLiteral(product)},'ONLINE',1),(${quoteLiteral(product + '-store')},'northline',${quoteLiteral(product)},'SF-STORE',0);`);
  const stockInputs = [];
  for (let i = 0; i < 2; i += 1) {
    const proof = dataOf(await request('/consents', customer, { customerId: 'maya', productId: product, maxPriceCents: 1000, idempotencyKey: `stock-consent-${i}-${key}` }), 'competing stock consent');
    stockInputs.push({ customerId: 'maya', productId: product, qty: 1, authorizationToken: proof.authorizationToken, idempotencyKey: `stock-order-${i}-${key}` });
  }
  const stockAttempts = await Promise.all(stockInputs.map(item => request('/orders', customer, item)));
  const stockResults = stockAttempts.map(item => dataOf(item, 'competing stock order'));
  const completedStockOrders = stockResults.filter(item => item.run.state === 'completed').length;
  const inventory = JSON.parse(sql(`select jsonb_build_object('rows',count(*),'qty',sum(qty),'nonnegative',bool_and(qty>=0)) from public.inventory where org_id='northline' and product_id=${quoteLiteral(product)};`));
  const stockRemaining = inventory.qty;
  check(inventory.rows === 2 && inventory.nonnegative === true && stockRemaining === 0 && completedStockOrders === 1
    && stockResults.filter(item => item.run.state === 'needs_human' && item.humanCase?.id).length === 1
    && stockAttempts.filter(item => item.response.status === 200).length === 1 && stockAttempts.filter(item => item.response.status === 202).length === 1
    && new Set(stockResults.map(item => item.orderId)).size === 2, 'Competing purchases oversold or lost the single admitted stock unit.');

  const draft = dataOf(await request('/campaign-batches', operator, { name: 'Synthetic 10k HTTP capacity', sourceVersion: CAPACITY_MARKER, content: 'Fictional capacity rehearsal only.', expectedActorId: 'operator_demo', idempotencyKey: 'campaign-' + key }), 'capacity campaign draft');
  const batchPath = '/campaign-batches/' + draft.id;
  let version = draft.version;
  for (let chunk = 0; chunk < 100; chunk += 1) {
    const customerIds = Array.from({ length: 100 }, (_, index) => `${CAPACITY_MARKER}-customer-${String(chunk * 100 + index + 1).padStart(5, '0')}`);
    const appended = dataOf(await request(batchPath + '/recipients', operator, { customerIds, expectedVersion: version, expectedActorId: 'operator_demo', idempotencyKey: `append-${chunk}-${key}` }), 'capacity campaign admission');
    check(appended.recipientCount === (chunk + 1) * 100, 'A campaign admission chunk lost or duplicated recipients.');
    version = appended.version;
  }
  const launched = dataOf(await request(batchPath + '/launch', manager, { expectedVersion: version, contentDigest: draft.contentDigest, recipientCount: 10000, expectedActorId: 'manager_demo', idempotencyKey: 'launch-' + key }), 'capacity exact Manager launch');
  check(launched.affectedRecipients === 10000, 'The Manager launch did not admit the exact 10k audience.');
  const countsSql = `select jsonb_build_object('admitted',count(*),'accepted',count(*) filter(where state='accepted'),'queued',count(*) filter(where state='queued'),'running',count(*) filter(where state='running'),'attention',count(*) filter(where state='needs_attention'),'receipts',count(distinct provider_receipt_id)) from ambassadors_local_campaign_batches.recipients where batch_id=${quoteLiteral(draft.id)}::uuid;`;
  try {
    await runWorker(draft.id, 5000, signal);
  } catch (error) {
    throw workerFailure(error, 'checkpoint_worker', 5000, sql, countsSql);
  }
  const checkpointText = sql(countsSql);
  const checkpoint = JSON.parse(checkpointText);
  check(checkpoint.admitted === 10000 && checkpoint.accepted === 5000 && checkpoint.receipts === 5000 && checkpoint.running === 0 && checkpoint.attention === 0 && checkpoint.queued === 5000, 'The worker did not stop at a safe durable midpoint.');
  const restart = await restartDatabase(signal);
  check(sql(countsSql) === checkpointText && restart.apiRecovered === true, 'The owned database restart lost admitted jobs or accepted receipts.');
  try {
    await runWorker(draft.id, 10000, signal);
  } catch (error) {
    throw workerFailure(error, 'drain_worker', 10000, sql, countsSql);
  }
  const final = JSON.parse(sql(countsSql));
  check(final.admitted === 10000 && final.accepted === 10000 && final.receipts === 10000 && final.queued === 0 && final.running === 0 && final.attention === 0, 'The restarted worker did not drain all unique fake receipts.');
  const detail = dataOf(await request(batchPath, operator), 'capacity final campaign');
  check(detail.state === 'completed' && detail.completedCount === 10000, 'The HTTP campaign projection disagreed with persisted receipts.');
  check(Number(sql('select count(*) from ambassadors_sms_private.outbox;')) === 0, 'Capacity execution admitted live SMS work.');
  return {
    simulatedPurchaseRace: { attempts: 10, distinctOrders, distinctRuns, distinctCases, realMoney: false },
    competingStock: { attempts: 2, completed: completedStockOrders, stockRemaining, noOversell: true },
    syntheticCampaign: { recipients: 10000, acceptedFakeReceipts: final.accepted, distinctRecipientReceipts: final.receipts, queued: final.queued, running: final.running, attention: final.attention, liveDelivery: false },
    databaseRestart: { ...restart, safeCheckpointWorkerRestart: true, persistedCountsPreserved: true, checkpointAccepted: checkpoint.accepted, realMoney: false, liveDelivery: false },
  };
}
