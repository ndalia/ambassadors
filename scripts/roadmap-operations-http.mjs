import { randomUUID } from 'node:crypto';
import { verifyRecoveryWorkflowHttp } from './roadmap-recovery-http.mjs';
import { verifyAnalyticsHttp } from './roadmap-analytics-http.mjs';
import { verifyPromotionOverviewHttp } from './roadmap-promotion-overview-http.mjs';
import { verifyPlaybookRolloutHttp } from './roadmap-playbook-rollout-http.mjs';
import { verifyCatalogSearchHttp } from './roadmap-catalog-search-http.mjs';
import { verifyIntegrationSetupHttp } from './roadmap-integration-setup-http.mjs';
import { verifySourcePagesHttp } from './roadmap-source-pages-http.mjs';
import { verifySmsControlsHttp } from './roadmap-sms-controls-http.mjs';

/** Runs only inside verify-roadmap-http's newly created fictional database. */
export async function verifyOperationsHttp({ origin, jsonRequest, dataOf, staffHeaders, sql, quoteLiteral, agentToken, ownedDatabase, postgresPort, sharedEnv, launch, freePort, waitFor }) {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const commerceSql = `select jsonb_build_object('orders',(select count(*) from public.orders),'consents',(select count(*) from public.demo_consents),'inventoryFingerprint',md5(coalesce((select string_agg(id||':'||qty::text,'|' order by id) from public.inventory),'')));`;
  const endpoint = path => origin + '/api/v1' + path;
  const mutate = (path, json, headers = staffHeaders) => jsonRequest(endpoint(path), { method: 'POST', headers: { ...headers, origin }, json });
  const personaHeaders = async persona => {
    const response = await jsonRequest(endpoint('/demo/session'), { method: 'POST', headers: { origin }, json: { persona } });
    check(response.response.status === 200, 'The operations fixture session could not be created.');
    const cookie = response.response.headers.get('set-cookie')?.split(';', 1)[0];
    check(cookie?.startsWith('ambassadors_demo_session='), 'The operations fixture session did not return a cookie.');
    return { cookie };
  };
  const managerHeaders = await personaHeaders('manager_demo');
  const customerHeaders = await personaHeaders('maya');
  const otherCustomerHeaders = await personaHeaders('jordan');
  const purchaseKey = 'http-purchase-race-' + randomUUID();
  const consent = dataOf(await mutate('/consents', { customerId: 'maya', productId: 'dew-lip-drop', maxPriceCents: 2400, idempotencyKey: 'consent-' + purchaseKey }, customerHeaders), 'fictional customer consent');
  const orderInput = { customerId: 'maya', productId: 'dew-lip-drop', qty: 1, authorizationToken: consent.authorizationToken, idempotencyKey: purchaseKey };
  const attempts = await Promise.all(Array.from({ length: 10 }, () => mutate('/orders', orderInput, customerHeaders)));
  check(attempts.every(item => item.response.status === 202), 'The parallel simulated purchase attempts did not return the expected human-required outcome.');
  const orders = attempts.map(item => dataOf(item, 'parallel simulated purchase'));
  const order = orders[0];
  check(order.humanCase && order.run.state === 'needs_human' && order.orderId, 'The governed simulated purchase did not create an exception case.');
  check(new Set(orders.map(item => item.run.id)).size === 1 && new Set(orders.map(item => item.orderId)).size === 1 && new Set(orders.map(item => item.humanCase?.id)).size === 1, 'Parallel key replay duplicated a simulated purchase effect.');
  check(sql(`select count(*) from public.orders where idempotency_key=${quoteLiteral(purchaseKey)};`) === '1', 'The purchase race persisted more than one order.');
  const foreignPurchase = await mutate('/orders', orderInput, otherCustomerHeaders);
  check(foreignPurchase.response.status === 403, 'Another customer unexpectedly used the purchase consent.');
  const caseId = order.humanCase.id;
  const commerceBefore = sql(commerceSql);
  const workPath = '/cases/' + caseId + '/work';
  const firstWork = await jsonRequest(endpoint(workPath), { headers: staffHeaders });
  check(firstWork.response.status === 200 && dataOf(firstWork, 'initial case work').revision === 0, 'The case-work default revision was incorrect.');
  check(sql(`select count(*) from ambassadors_case_work.work where case_id=${quoteLiteral(caseId)}::uuid;`) === '0', 'Reading case work unexpectedly created state.');
  const claimInput = { expectedActorId: 'operator_demo', expectedVersion: 0, idempotencyKey: 'http-claim-' + caseId };
  const claimed = dataOf(await mutate(workPath + '/claim', claimInput), 'case claim');
  check(claimed.workspace.revision === 1 && claimed.workspace.assignee?.actorId === 'operator_demo', 'The claim did not persist ownership.');
  const handoff = dataOf(await mutate(workPath + '/handoff', { targetActorId: 'manager_demo', expectedActorId: 'operator_demo', expectedVersion: 1, idempotencyKey: 'http-handoff-' + caseId }), 'case handoff');
  check(handoff.workspace.revision === 2 && handoff.workspace.assignee?.actorId === 'manager_demo', 'The handoff did not persist the target owner.');
  const replayedClaim = dataOf(await mutate(workPath + '/claim', claimInput), 'case claim replay');
  check(JSON.stringify(replayedClaim) === JSON.stringify(claimed), 'The exact case-work replay did not return the saved receipt and workspace.');
  const stale = await mutate(workPath + '/claim', { ...claimInput, idempotencyKey: 'http-stale-' + caseId });
  check(stale.response.status === 409 && stale.body?.error?.code === 'CONFLICT', 'A stale case-work mutation was not rejected.');
  const unauthorizedUnassign = await mutate(workPath + '/handoff', { targetActorId: null, expectedActorId: 'operator_demo', expectedVersion: 2, idempotencyKey: 'http-unassign-denied-' + caseId });
  check(unauthorizedUnassign.response.status === 403, 'An operator unexpectedly unassigned manager-owned work.');
  const note = dataOf(await mutate(workPath + '/note', { note: 'Fictional internal handoff note.', expectedActorId: 'manager_demo', expectedVersion: 2, idempotencyKey: 'http-note-' + caseId }, managerHeaders), 'internal note');
  check(note.workspace.revision === 3 && note.workspace.auditCount === 3, 'The internal note did not persist a separate audit entry.');
  const dueAt = new Date(Date.now() + 86_400_000).toISOString();
  const triage = dataOf(await mutate(workPath + '/triage', { severity: 'high', dueAt, expectedActorId: 'manager_demo', expectedVersion: 3, idempotencyKey: 'http-triage-' + caseId }, managerHeaders), 'case triage');
  check(triage.workspace.revision === 4 && triage.workspace.severity === 'high' && Date.parse(triage.workspace.dueAt) === Date.parse(dueAt) && triage.workspace.auditCount === 4, 'Case severity and due time were not persisted with an audit receipt.');
  const customerWork = await jsonRequest(endpoint(workPath), { headers: customerHeaders });
  check(customerWork.response.status === 403, 'A customer unexpectedly accessed the internal case-work audit.');

  const triagePath = '/cases/triage/page?ownerId=manager_demo&severity=high&due=scheduled&limit=1';
  const queue = dataOf(await jsonRequest(endpoint(triagePath), { headers: managerHeaders }), 'filtered triage queue');
  check(queue.total === 1 && queue.items.length === 1 && queue.items[0].case.id === caseId && queue.items[0].revision === 4 && queue.items[0].assignee?.actorId === 'manager_demo', 'The triage queue lost the persisted owner, severity or due filters.');
  check(!JSON.stringify(queue).includes('Fictional internal handoff note.'), 'The triage list leaked internal audit notes.');
  const excludedQueue = dataOf(await jsonRequest(endpoint('/cases/triage/page?ownerId=unassigned&severity=high&limit=1'), { headers: staffHeaders }), 'unassigned triage filter');
  check(excludedQueue.total === 0 && excludedQueue.items.length === 0, 'The triage owner filter included assigned work.');
  const customerQueue = await jsonRequest(endpoint(triagePath), { headers: customerHeaders });
  check(customerQueue.response.status === 403, 'A customer unexpectedly read the organization triage queue.');

  const portalSession = await jsonRequest(origin + '/api/portal/session', { method: 'POST', headers: { origin }, json: { customerId: 'maya' } });
  check(portalSession.response.status === 200, 'The historical order fixture could not open its own storefront session.');
  const portalCookie = portalSession.response.headers.get('set-cookie')?.split(';', 1)[0];
  check(portalCookie?.startsWith('ambassadors_portal_session='), 'The storefront session did not return the expected scoped cookie.');
  const portalHeaders = { cookie: portalCookie };
  const historyOrigin = origin + '/api/portal/order-history';
  const newestHistory = dataOf(await jsonRequest(historyOrigin + '?customerId=maya', { headers: portalHeaders }), 'latest order history');
  let historyCursor = null;
  const historyIds = [];
  do {
    const page = dataOf(await jsonRequest(historyOrigin + '/page?customerId=maya&limit=1' + (historyCursor ? '&cursor=' + encodeURIComponent(historyCursor) : ''), { headers: portalHeaders }), 'historical order page');
    check(page.customerId === 'maya' && page.total === newestHistory.total && page.orders.length <= 1, 'The order history page violated its customer/count bound.');
    historyIds.push(...page.orders.map(item => item.orderId));
    historyCursor = page.nextCursor;
    check(historyIds.length <= 20, 'The small fictional history did not reach a terminal cursor.');
  } while (historyCursor);
  check(historyIds.length >= 2 && JSON.stringify(historyIds) === JSON.stringify(newestHistory.orders.map(item => item.orderId)) && new Set(historyIds).size === historyIds.length, 'Historical traversal lost, reordered or duplicated an order request.');
  const foreignHistory = await jsonRequest(historyOrigin + '/page?customerId=jordan&limit=1', { headers: portalHeaders });
  check(foreignHistory.response.status === 403, 'A storefront session unexpectedly read another customer history.');

  const runId = randomUUID();
  sql(`insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values(${quoteLiteral(runId)}::uuid,'northline','maya','Synthetic paged trace verification','brand_agent','running');`);
  const eventIds = [randomUUID(), randomUUID(), randomUUID()].sort();
  for (const [index, eventId] of eventIds.entries()) {
    const timestamp = index < 2 ? '2026-11-03T00:00:00.000001Z' : '2026-11-03T00:00:00.000002Z';
    sql(`insert into public.agent_events(id,org_id,run_id,event_type,actor_type,summary,redacted_data,created_at)
      values(${quoteLiteral(eventId)}::uuid,'northline',${quoteLiteral(runId)}::uuid,'requested','operator','Synthetic paged trace',
      '{"reviewEvidence":"staff-only-http-canary"}'::jsonb,${quoteLiteral(timestamp)}::timestamptz);`);
  }
  const summary = dataOf(await jsonRequest(endpoint('/runs/' + runId + '/summary'), { headers: staffHeaders }), 'run summary');
  check(summary.id === runId && !Object.prototype.hasOwnProperty.call(summary, 'events'), 'The run summary returned an unbounded events array.');
  const eventsPath = '/runs/' + runId + '/events/page?limit=2';
  const firstEvents = dataOf(await jsonRequest(endpoint(eventsPath), { headers: staffHeaders }), 'first run events');
  check(firstEvents.total === 3 && firstEvents.items.length === 2 && firstEvents.nextCursor, 'The run event page omitted its exact count or cursor.');
  const secondEvents = dataOf(await jsonRequest(endpoint(eventsPath + '&cursor=' + encodeURIComponent(firstEvents.nextCursor)), { headers: staffHeaders }), 'next run events');
  check(secondEvents.items.length === 1 && secondEvents.nextCursor === null, 'The run event cursor did not traverse the microsecond boundary.');
  check(JSON.stringify([...firstEvents.items, ...secondEvents.items].map(item => item.id)) === JSON.stringify(eventIds), 'Run event pages skipped or duplicated timestamp ties.');
  check(JSON.stringify(firstEvents.items).includes('staff-only-http-canary'), 'The staff trace lost its review evidence.');
  const customerEvents = dataOf(await jsonRequest(endpoint(eventsPath), { headers: customerHeaders }), 'customer run events');
  check(!JSON.stringify(customerEvents).includes('staff-only-http-canary'), 'The customer trace leaked staff review evidence.');
  const foreignSummary = await jsonRequest(endpoint('/runs/' + runId + '/summary'), { headers: otherCustomerHeaders });
  check(foreignSummary.response.status === 403, 'Another customer unexpectedly accessed the run summary.');
  const foreignEvents = await jsonRequest(endpoint(eventsPath), { headers: otherCustomerHeaders });
  check(foreignEvents.response.status === 403, 'Another customer unexpectedly accessed the run event page.');

  const campaignKey = 'http-campaign-' + randomUUID();
  const content = 'Fictional campaign content for synthetic delivery only.';
  const draft = dataOf(await mutate('/campaign-batches', { name: 'HTTP synthetic campaign', sourceVersion: 'http-v1', content, idempotencyKey: campaignKey, expectedActorId: 'operator_demo' }), 'synthetic campaign draft');
  const batchPath = '/campaign-batches/' + draft.id;
  const unknownMember = await mutate(batchPath + '/recipients', { customerIds: ['missing-http-customer'], expectedVersion: draft.version, idempotencyKey: 'unknown-' + campaignKey, expectedActorId: 'operator_demo' });
  check(unknownMember.response.status === 404, 'The synthetic campaign admitted an unknown customer.');
  const audience = dataOf(await mutate(batchPath + '/recipients', { customerIds: ['maya', 'jordan', 'priya'], expectedVersion: draft.version, idempotencyKey: 'append-' + campaignKey, expectedActorId: 'operator_demo' }), 'synthetic audience append');
  check(audience.recipientCount === 3 && audience.content === content, 'The campaign snapshot did not preserve exact content and audience.');
  const launchInput = { expectedVersion: audience.version, contentDigest: audience.contentDigest, recipientCount: 3, idempotencyKey: 'launch-' + campaignKey, expectedActorId: 'manager_demo' };
  const deniedLaunch = await mutate(batchPath + '/launch', launchInput);
  check(deniedLaunch.response.status === 403, 'An operator unexpectedly launched a manager-approved campaign.');
  const launched = dataOf(await mutate(batchPath + '/launch', launchInput, managerHeaders), 'manager campaign launch');
  let version = launched.version;
  for (let index = 0; index < 3; index += 1) {
    const input = { expectedVersion: version, idempotencyKey: `tick-${index}-${campaignKey}`, expectedActorId: 'manager_demo' };
    const tick = dataOf(await mutate(batchPath + '/tick', input, managerHeaders), 'synthetic delivery tick');
    check(tick.processed === true, 'The synthetic dispatcher did not process its admitted recipient.');
    if (index === 0) check(JSON.stringify(dataOf(await mutate(batchPath + '/tick', input, managerHeaders), 'tick replay')) === JSON.stringify(tick), 'The exact dispatcher replay changed its saved receipt.');
    version = tick.version;
  }
  const completed = dataOf(await jsonRequest(endpoint(batchPath), { headers: staffHeaders }), 'completed synthetic campaign');
  check(completed.state === 'completed' && completed.completedCount === 3 && completed.queuedCount === 0 && completed.attentionCount === 0, 'The synthetic campaign did not reach its persisted terminal totals.');
  const recipientPage = dataOf(await jsonRequest(endpoint(batchPath + '/recipients?limit=2'), { headers: staffHeaders }), 'first synthetic recipient page');
  check(recipientPage.total === 3 && recipientPage.items.length === 2 && recipientPage.nextCursor, 'The synthetic recipient page was not bounded.');
  const lastRecipients = dataOf(await jsonRequest(endpoint(batchPath + '/recipients?limit=2&cursor=' + encodeURIComponent(recipientPage.nextCursor)), { headers: staffHeaders }), 'next synthetic recipient page');
  const allRecipients = [...recipientPage.items, ...lastRecipients.items];
  check(lastRecipients.items.length === 1 && lastRecipients.nextCursor === null && new Set(allRecipients.map(item => item.id)).size === 3 && new Set(allRecipients.map(item => item.providerReceiptId)).size === 3 && allRecipients.every(item => item.state === 'accepted'), 'Synthetic recipient pages lost or duplicated accepted fake receipts.');
  check(JSON.stringify(dataOf(await mutate(batchPath + '/launch', launchInput, managerHeaders), 'launch replay')) === JSON.stringify(launched), 'The exact campaign launch replay changed its saved receipt.');
  const cancellation = dataOf(await mutate('/campaign-batches', { name: 'HTTP cancelled synthetic campaign', sourceVersion: 'http-v1', content, idempotencyKey: 'cancel-create-' + campaignKey, expectedActorId: 'manager_demo' }, managerHeaders), 'cancellation draft');
  const cancelPath = '/campaign-batches/' + cancellation.id;
  const cancelAudience = dataOf(await mutate(cancelPath + '/recipients', { customerIds: ['maya'], expectedVersion: cancellation.version, idempotencyKey: 'cancel-append-' + campaignKey, expectedActorId: 'manager_demo' }, managerHeaders), 'cancellation audience');
  const cancelLaunch = dataOf(await mutate(cancelPath + '/launch', { expectedVersion: cancelAudience.version, contentDigest: cancelAudience.contentDigest, recipientCount: 1, idempotencyKey: 'cancel-launch-' + campaignKey, expectedActorId: 'manager_demo' }, managerHeaders), 'cancellation launch');
  const cancelled = dataOf(await mutate(cancelPath + '/cancel', { expectedVersion: cancelLaunch.version, idempotencyKey: 'cancel-action-' + campaignKey, expectedActorId: 'manager_demo' }, managerHeaders), 'campaign cancellation');
  check(cancelled.state === 'cancelled' && cancelled.affectedRecipients === 1, 'Campaign cancellation did not preserve unstarted work as cancelled.');
  const smsControls = await verifySmsControlsHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql, quoteLiteral, sharedEnv, launch, freePort, waitFor, ownedDatabase, postgresPort });
  const recoveryWorkflow = await verifyRecoveryWorkflowHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql, quoteLiteral });
  check(sql(commerceSql) === commerceBefore, 'Case work, history or synthetic campaigns changed commerce, consent or inventory.');
  const analytics = await verifyAnalyticsHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql, quoteLiteral });
  const promotionOverview = await verifyPromotionOverviewHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql });
  const playbookRollout = await verifyPlaybookRolloutHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql, quoteLiteral, initialCaseId: caseId });

  // Re-read customer-owned history after every operation, including analytics and
  // governed playbook store fulfillments. This catches stale saved receipts or
  // mismatched durable action receipts that the pre-operation read cannot see.
  const finalHistory = dataOf(await jsonRequest(historyOrigin + '?customerId=maya', { headers: portalHeaders }), 'final historical order history');
  const finalHistoryPage = dataOf(await jsonRequest(historyOrigin + '/page?customerId=maya&limit=20', { headers: portalHeaders }), 'final paged historical order history');
  const finalOrderIds = finalHistory.orders.map(item => item.orderId);
  const finalPageOrderIds = finalHistoryPage.orders.map(item => item.orderId);
  const finalCompleted = finalHistory.orders.filter(item => item.state === 'completed');
  const historyProof = item => ({ orderId: item.orderId, runId: item.runId, state: item.state, totalCents: item.totalCents,
    receipt: item.receipt ? { id: item.receipt.id, runId: item.receipt.runId, kind: item.receipt.kind, completedAt: item.receipt.completedAt,
      simulated: item.receipt.simulated, totalCents: item.receipt.totalCents, status: item.receipt.status, productId: item.receipt.productId } : null });
  check(finalHistory.customerId === 'maya' && finalHistory.orders.length <= 20
    && finalHistory.total === Number(sql("select count(*) from public.orders where org_id='northline' and customer_id='maya';"))
    && new Set(finalOrderIds).size === finalOrderIds.length
    && finalCompleted.every(item => item.receipt && item.receipt.runId === item.runId && item.receipt.productId === item.productId
      && item.receipt.totalCents === item.totalCents && item.receipt.status === 'completed' && item.receipt.simulated === true),
  'The post-operation customer history lost canonical receipts, exact totals, or unique order identity.');
  check(finalHistoryPage.customerId === 'maya' && finalHistoryPage.total === finalHistory.total
    && finalHistoryPage.orders.length === Math.min(finalHistory.total, 20)
    && JSON.stringify(finalPageOrderIds) === JSON.stringify(finalOrderIds)
    && JSON.stringify(finalHistoryPage.orders.map(historyProof)) === JSON.stringify(finalHistory.orders.map(historyProof))
    && (finalHistory.total > 20 ? typeof finalHistoryPage.nextCursor === 'string' && finalHistoryPage.nextCursor.length > 0 : finalHistoryPage.nextCursor === null),
  'The post-operation paged history disagreed with the legacy history or returned an incoherent cursor.');
  check(!JSON.stringify(finalHistory).includes('authorizationToken') && !JSON.stringify(finalHistory).includes('PRIVATE'),
    'The post-operation customer history exposed private checkout evidence.');
  check(!JSON.stringify(finalHistoryPage).includes('authorizationToken') && !JSON.stringify(finalHistoryPage).includes('PRIVATE'),
    'The post-operation paged customer history exposed private checkout evidence.');

  const catalogSearch = await verifyCatalogSearchHttp({ origin, agentToken, sql, quoteLiteral });
  const integrationSetup = await verifyIntegrationSetupHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql });
  const sourcePages = await verifySourcePagesHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql, quoteLiteral, ownedDatabase, postgresPort });

  return {
    catalogSearch,
    integrationSetup,
    sourcePages,
    simulatedPurchaseRace: { attempts: 10, distinctRuns: 1, distinctOrders: 1, distinctCases: 1, foreignCustomerStatus: foreignPurchase.response.status, realMoney: false },
    caseWork: { claimPersisted: true, handoffPersisted: true, triagePersisted: true, exactReceiptReplay: true, staleVersionStatus: stale.response.status, operatorUnassignStatus: unauthorizedUnassign.response.status, internalAuditEntries: triage.workspace.auditCount, customerAuditStatus: customerWork.response.status },
    triageQueue: { persistedFilters: true, auditNotesExcluded: true, customerStatus: customerQueue.response.status },
    portalHistory: { traversedOrders: historyIds.length, exactOrderAndNoDuplicates: true, foreignCustomerStatus: foreignHistory.response.status,
      finalReadAfterOperations: true, finalPagedReadAfterOperations: true, finalTotal: finalHistory.total, finalCompletedCanonical: finalCompleted.length,
      finalPagedNextCursor: finalHistoryPage.nextCursor },
    runHistory: { boundedSummary: true, totalEvents: firstEvents.total, firstPage: firstEvents.items.length, secondPage: secondEvents.items.length, exactMicrosecondTies: true, customerReviewEvidenceRedacted: true, foreignCustomerStatus: foreignEvents.response.status },
    syntheticCampaign: { recipients: 3, acceptedFakeReceipts: 3, exactLaunchAndTickReplay: true, operatorLaunchStatus: deniedLaunch.response.status, unknownCustomerStatus: unknownMember.response.status, unstartedCancellation: true, liveDelivery: false },
    smsControls,
    recoveryWorkflow,
    analytics,
    promotionOverview,
    playbookRollout,
    commerceUnchanged: true,
  };
}
