import { randomUUID } from 'node:crypto';

/**
 * Provider-free HTTP proof for the source-backed recovery workflow detail.
 * The caller owns the fictional database and process environment. This helper
 * only mutates its explicitly supplied fixture through the existing recovery
 * RPCs, then exercises the additive read routes with transports disabled.
 */
export async function verifyRecoveryWorkflowHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql, quoteLiteral }) {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const endpoint = path => origin + '/api/v1' + path;
  const invoke = expression => {
    const raw = sql(`set role service_role; select ${expression};`);
    check(raw.length > 0, 'The recovery fixture RPC returned no row.');
    return JSON.parse(raw);
  };
  const read = async (path, headers, label) => {
    const result = await jsonRequest(endpoint(path), { headers });
    check(result.response.status === 200, `${label} returned HTTP ${result.response.status}.`);
    return dataOf(result, label);
  };
  const readStateSql = caseId => `select jsonb_build_object(
    'cases',(select count(*) from ambassadors_local_recovery.cases),
    'offers',(select count(*) from ambassadors_local_recovery.offers),
    'audits',(select count(*) from ambassadors_local_recovery.audit),
    'jobs',(select count(*) from ambassadors_local_workflow_jobs.jobs),
    'events',(select count(*) from ambassadors_local_workflow_jobs.events),
    'deliveries',(select count(*) from ambassadors_local_workflow_jobs.recovery_deliveries),
    'orderStatus',(select status from public.orders where id=(select order_id from ambassadors_local_recovery.cases where id=${quoteLiteral(caseId)}::uuid)),
    'offerStatus',(select status from ambassadors_local_recovery.offers where id=(select current_offer_id from ambassadors_local_recovery.cases where id=${quoteLiteral(caseId)}::uuid)),
    'offerVersion',(select version from ambassadors_local_recovery.offers where id=(select current_offer_id from ambassadors_local_recovery.cases where id=${quoteLiteral(caseId)}::uuid)),
    'attentionJobs',(select count(*) from ambassadors_local_workflow_jobs.jobs where state in ('failed','needs_attention'))
  );`;
  const completedOrder = JSON.parse(sql(`select coalesce((select jsonb_build_object(
    'orderId',o.id,'productId',o.product_id,'color',p.color,'receiptId',a.id,'runId',o.run_id
  ) from public.orders o
    join public.products p on p.id=o.product_id and p.org_id=o.org_id
    join public.action_receipts a on a.order_id=o.id and a.org_id=o.org_id and a.run_id=o.run_id
   where o.org_id='northline' and o.customer_id='maya' and o.status='simulated_completed'
   order by o.created_at asc,o.id asc limit 1),'null'::jsonb);`));
  check(completedOrder?.orderId && completedOrder.receiptId && completedOrder.runId, 'Maya has no canonical receipt-backed completed order for the recovery proof.');
  const alternative = JSON.parse(sql(`select coalesce((select jsonb_build_object(
    'id',p.id,'color',p.color,'priceCents',p.price_cents,'beauty',p.beauty
  ) from public.products p
   where p.org_id='northline' and p.id like 'dew-%' and p.id<>${quoteLiteral(completedOrder.productId)}
     and p.beauty is not null and lower(p.color)=lower(${quoteLiteral(completedOrder.color)})
     and exists(select 1 from public.inventory i where i.org_id=p.org_id and i.product_id=p.id and i.location_id='ONLINE' and i.qty>=1)
   order by p.id limit 1),'null'::jsonb);`));
  check(alternative?.id && alternative.beauty && Array.isArray(alternative.beauty.benefits) && Array.isArray(alternative.beauty.features), 'No stocked same-color Dew Edit alternative is available for the recovery proof.');

  const reportKey = 'roadmap-recovery-http-report';
  const proposedKey = 'roadmap-recovery-http-propose';
  const approvalKey = 'roadmap-recovery-http-approve';
  const report = invoke(`public.ambassadors_local_recovery_case_report('northline','operator_demo',${quoteLiteral(completedOrder.orderId)}::uuid,${quoteLiteral('Fictional HTTP proof confirms that the saved parcel is delayed.')},${quoteLiteral(reportKey)})`);
  check(report?.id && report.order?.orderId === completedOrder.orderId && report.version === 1, 'The canonical Maya delay report did not produce the expected recovery case.');
  const proposed = invoke(`public.ambassadors_local_recovery_offer_propose('northline','operator_demo',${quoteLiteral(report.id)}::uuid,${quoteLiteral(alternative.id)},${report.version},${quoteLiteral(proposedKey)})`);
  check(proposed?.offer?.id && proposed.offer.status === 'proposed' && proposed.offer.product?.beauty?.routineStep, 'The same-color Dew Edit recovery proposal did not preserve product beauty attributes.');
  const approved = invoke(`public.ambassadors_local_recovery_offer_decide('northline','manager_demo',${quoteLiteral(proposed.offer.id)}::uuid,'approve',${proposed.offer.version},${quoteLiteral('Manager approved this fictional recovery evidence for the read-only HTTP proof.')},${quoteLiteral(approvalKey)})`);
  check(approved?.offer?.status === 'approved' && approved.offer.approvedBy === 'manager_demo' && approved.offer.notificationJobId, 'Manager approval did not persist the governed recovery offer and job.');

  // A second case supplies an actual foreign job for case/job binding checks.
  const foreignOrder = JSON.parse(sql(`select coalesce((select jsonb_build_object('orderId',o.id,'receiptId',a.id,'runId',o.run_id)
    from public.orders o join public.action_receipts a on a.order_id=o.id and a.org_id=o.org_id and a.run_id=o.run_id
   where o.org_id='northline' and o.customer_id='jordan' and o.status='simulated_completed'
   order by o.created_at asc,o.id asc limit 1),'null'::jsonb);`));
  check(foreignOrder?.orderId && foreignOrder.receiptId && foreignOrder.runId, 'Jordan has no canonical completed order for the foreign-job proof.');
  const foreignCase = invoke(`public.ambassadors_local_recovery_case_report('northline','operator_demo',${quoteLiteral(foreignOrder.orderId)}::uuid,${quoteLiteral('Fictional foreign case evidence is used only for ownership denial.')},${quoteLiteral('roadmap-recovery-http-foreign-report')})`);
  check(foreignCase?.id, 'The foreign recovery fixture case was not created.');

  const jobIds = JSON.parse(sql(`select jsonb_build_object(
    'recovery', (select id from ambassadors_local_workflow_jobs.jobs where org_id='northline' and source_offer_id=${quoteLiteral(approved.offer.id)}::uuid and source_offer_version=${approved.offer.version}),
    'delay', (select id from ambassadors_local_workflow_jobs.jobs where org_id='northline' and source_case_id=${quoteLiteral(report.id)}::uuid),
    'foreignDelay', (select id from ambassadors_local_workflow_jobs.jobs where org_id='northline' and source_case_id=${quoteLiteral(foreignCase.id)}::uuid)
  );`));
  check(jobIds.recovery && jobIds.delay && jobIds.foreignDelay, 'The recovery fixture did not create the expected case-bound jobs.');
  const tieAt = JSON.parse(sql('select to_jsonb(clock_timestamp());'));
  const privateCheckpoint = 'roadmap-http-private-checkpoint';
  const privateFingerprint = 'roadmap-http-private-fingerprint';
  const privateBotDigest = 'a'.repeat(64);
  const privateChatHash = 'b'.repeat(64);
  const privateContactId = randomUUID();
  const privateReservationOwner = randomUUID();
  const privateReceiptId = randomUUID();
  const extraEventId = randomUUID();
  sql(`update ambassadors_local_workflow_jobs.jobs
          set created_at=${quoteLiteral(tieAt)}::timestamptz,updated_at=${quoteLiteral(tieAt)}::timestamptz
        where id in (${quoteLiteral(jobIds.recovery)}::uuid,${quoteLiteral(jobIds.delay)}::uuid);
       update ambassadors_local_workflow_jobs.jobs
          set state='needs_attention',step='done',reason_code='DELIVERY_UNVERIFIED',reason='The fictional provider acceptance remains unverified.',checkpoint_data=jsonb_build_object('privateCheckpoint',${quoteLiteral(privateCheckpoint)})
        where id=${quoteLiteral(jobIds.recovery)}::uuid;
       update ambassadors_local_workflow_jobs.events
          set created_at=${quoteLiteral(tieAt)}::timestamptz
        where job_id=${quoteLiteral(jobIds.recovery)}::uuid;
       insert into ambassadors_local_workflow_jobs.events(id,job_id,type,step,summary,created_at)
         values(${quoteLiteral(extraEventId)}::uuid,${quoteLiteral(jobIds.recovery)}::uuid,'needs_attention','done','Fictional provider acceptance remains unverified.',${quoteLiteral(tieAt)}::timestamptz);
       insert into ambassadors_local_workflow_jobs.recovery_deliveries(
         id,job_id,org_id,customer_id,offer_id,offer_version,contact_id,contact_revision,contact_purpose,
         bot_digest,chat_hash,reservation_owner,reservation_fence,idempotency_key,fingerprint,status,message_id,provider_status,error_code,created_at,updated_at
       ) values(
         ${quoteLiteral(privateReceiptId)}::uuid,${quoteLiteral(jobIds.recovery)}::uuid,'northline','maya',${quoteLiteral(approved.offer.id)}::uuid,${approved.offer.version},
         ${quoteLiteral(privateContactId)}::uuid,1,'transactional_and_proactive',${quoteLiteral(privateBotDigest)},${quoteLiteral(privateChatHash)},${quoteLiteral(privateReservationOwner)}::uuid,1,
         'roadmap-http-delivery-key',${quoteLiteral(privateFingerprint)},'unknown',null,'provider-unknown','TELEGRAM_PROVIDER_UNKNOWN',${quoteLiteral(tieAt)}::timestamptz,${quoteLiteral(tieAt)}::timestamptz
       );`);
  const beforeReads = sql(readStateSql(report.id));

  const workflowPath = `/recovery-cases/${report.id}/workflow/page`;
  const page = async (headers, state = 'all', cursor = null) => {
    const params = new URLSearchParams({ limit: '1' });
    if (state !== 'all') params.set('state', state);
    if (cursor) params.set('cursor', cursor);
    return read(`${workflowPath}?${params.toString()}`, headers, `recovery workflow ${state} page`);
  };
  const allItems = [];
  let pageCursor = null;
  let total = null;
  let attentionCount = null;
  let firstPage;
  for (let pageNumber = 0; pageNumber < 6; pageNumber += 1) {
    const current = await page(staffHeaders, 'all', pageCursor);
    firstPage ??= current;
    total ??= current.jobs.total;
    attentionCount ??= current.attentionCount;
    check(current.jobs.total === total && current.attentionCount === attentionCount && current.jobs.items.length <= 1, 'Recovery workflow job pages changed their exact total or bound.');
    allItems.push(...current.jobs.items);
    pageCursor = current.jobs.nextCursor;
    if (!pageCursor) break;
    check(pageNumber < 5, 'Recovery workflow job cursor did not terminate within the bounded fixture.');
  }
  check(firstPage && total === 2 && allItems.length === total && new Set(allItems.map(item => item.job.id)).size === total, 'Recovery workflow job pages lost, repeated, or miscounted case-bound jobs.');
  check(new Set(allItems.map(item => item.job.createdAt)).size === 1, 'Recovery workflow job pages did not preserve exact timestamp ties.');
  const recoveryItem = allItems.find(item => item.job.id === jobIds.recovery);
  const delayItem = allItems.find(item => item.job.id === jobIds.delay);
  check(recoveryItem && delayItem, 'The recovery page omitted one of the two case-bound workflow jobs.');
  check(recoveryItem.job.sourceOfferId === approved.offer.id && recoveryItem.job.sourceOfferVersion === approved.offer.version
    && delayItem.job.sourceCaseId === report.id && delayItem.job.sourceReportVersion === 1, 'Recovery workflow source offer/report versions were not preserved.');
  check(firstPage.recoveryCase.offer?.status === 'approved'
    && firstPage.recoveryCase.offer.version === approved.offer.version
    && firstPage.recoveryCase.offer.product.beauty?.routineStep === alternative.beauty.routineStep
    && firstPage.eligibility.offerVersion === approved.offer.version
    && firstPage.eligibility.eligible === true
    && firstPage.currentOrderStatus === 'simulated_completed', 'Recovery workflow approval or current eligibility projection was not source-backed.');

  const attentionPage = await page(managerHeaders, 'attention');
  check(attentionPage.jobs.total === 1 && attentionPage.attentionCount === 1 && attentionPage.jobs.items.length === 1 && attentionPage.jobs.items[0].job.id === jobIds.recovery, 'The attention filter did not return its exact case-wide count.');
  check(attentionPage.jobs.items[0].delivery?.kind === 'recovery_delivery' && attentionPage.jobs.items[0].delivery.status === 'unknown', 'The safe recovery delivery receipt projection was not returned.');

  const eventsPath = `/recovery-cases/${report.id}/workflow/jobs/${jobIds.recovery}/events/page`;
  const eventItems = [];
  let eventCursor = null;
  let eventTotal = null;
  let firstEvents;
  for (let pageNumber = 0; pageNumber < 6; pageNumber += 1) {
    const params = new URLSearchParams({ limit: '1' });
    if (eventCursor) params.set('cursor', eventCursor);
    const current = await read(`${eventsPath}?${params.toString()}`, staffHeaders, 'recovery workflow event page');
    firstEvents ??= current;
    eventTotal ??= current.events.total;
    check(current.events.total === eventTotal && current.events.items.length <= 1, 'Recovery workflow event pages changed their exact total or bound.');
    eventItems.push(...current.events.items);
    eventCursor = current.events.nextCursor;
    if (!eventCursor) break;
    check(pageNumber < 5, 'Recovery workflow event cursor did not terminate within the bounded fixture.');
  }
  check(firstEvents && eventTotal === 2 && eventItems.length === eventTotal && new Set(eventItems.map(item => item.id)).size === eventTotal, 'Recovery workflow event pages lost, repeated, or miscounted tied events.');
  check(new Set(eventItems.map(item => item.timestamp)).size === 1, 'Recovery workflow event pages did not preserve exact timestamp ties.');

  const serialized = JSON.stringify({ firstPage, allItems, attentionPage, firstEvents, eventItems });
  check(!serialized.includes(privateCheckpoint) && !serialized.includes(privateFingerprint) && !serialized.includes(privateBotDigest)
    && !serialized.includes(privateChatHash) && !serialized.includes('chat_hash') && !serialized.includes('bot_digest')
    && !serialized.includes('checkpoint_data') && !serialized.includes('reservation_owner') && !serialized.includes('fingerprint'), 'The recovery workflow HTTP projection leaked private checkpoint or receipt metadata.');

  const legacyRecovery = await jsonRequest(endpoint(`/recovery-cases/${report.id}`), { headers: staffHeaders });
  check(legacyRecovery.response.status === 503, 'The flag-off legacy recovery route did not remain disabled while historical workflow reads were available.');
  const customerDenied = await jsonRequest(endpoint(`${workflowPath}?limit=1`), { headers: customerHeaders });
  check(customerDenied.response.status === 403, 'A customer unexpectedly accessed the staff recovery workflow page.');
  const unknownCase = await jsonRequest(endpoint('/recovery-cases/99999999-9999-4999-8999-999999999999/workflow/page?limit=1'), { headers: staffHeaders });
  check(unknownCase.response.status === 404, 'An unknown recovery case did not fail closed.');
  const foreignJob = await jsonRequest(endpoint(`/recovery-cases/${report.id}/workflow/jobs/${jobIds.foreignDelay}/events/page?limit=1`), { headers: staffHeaders });
  check(foreignJob.response.status === 404, 'A foreign case-bound workflow job crossed the event ownership boundary.');
  let tenantDenied = false;
  try { invoke(`public.ambassadors_local_recovery_workflow_page('other-org','operator_demo',${quoteLiteral(report.id)}::uuid,'all',1,null,null)`); }
  catch { tenantDenied = true; }
  check(tenantDenied, 'The recovery workflow RPC accepted a foreign tenant scope.');

  const afterReads = sql(readStateSql(report.id));
  check(afterReads === beforeReads, 'Recovery workflow GETs changed persisted case, offer, job, event, delivery, or order state.');
  const safeProviderStatus = serialized.includes('provider-unknown') && !serialized.includes(privateChatHash);
  check(safeProviderStatus, 'The read projection did not retain the expected safe unknown-provider receipt status.');

  return {
    status: 'PASS_RECOVERY_WORKFLOW_HTTP',
    executionDisabled: legacyRecovery.response.status === 503,
    providerSend: false,
    case: { reported: true, proposed: true, approved: true, currentOrderStatus: firstPage.currentOrderStatus, eligible: firstPage.eligibility.eligible === true, offerVersion: approved.offer.version },
    jobs: { total, traversed: allItems.length, unique: new Set(allItems.map(item => item.job.id)).size, exactTie: true, attentionTotal: attentionPage.attentionCount, safeDeliveryProjection: true },
    events: { total: eventTotal, traversed: eventItems.length, unique: new Set(eventItems.map(item => item.id)).size, exactTie: true },
    privacyRedacted: true,
    ownership: { customerStatus: customerDenied.response.status, unknownCaseStatus: unknownCase.response.status, foreignJobStatus: foreignJob.response.status, foreignTenantDenied: tenantDenied },
    readsDoNotMutate: afterReads === beforeReads,
  };
}
