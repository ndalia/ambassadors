import { randomUUID } from 'node:crypto';
import { terminateOwnedChild } from './owned-process.mjs';

const FIXTURE_ACCOUNT = `AC${'a'.repeat(32)}`;
const FIXTURE_SERVICE = `MG${'b'.repeat(32)}`;
const FIXTURE_PHONE = '+12025550123';
const FIXTURE_CALLBACK = 'https://sms-controls-fixture.invalid/';
const FIXTURE_AUTH = 'sms-controls-fixture-auth-token';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function responseCookie(response) {
  const value = response.headers.get('set-cookie')?.split(';', 1)[0];
  check(value?.startsWith('ambassadors_demo_session='), 'The SMS fixture session did not return a local persona cookie.');
  return { cookie: value };
}

function assertRedacted(value, forbidden) {
  const serialized = JSON.stringify(value);
  for (const secret of forbidden) check(!serialized.includes(secret), 'The SMS HTTP response exposed private contact or provider data.');
}

/** Provider-free built HTTP proof for customer-owned SMS consent controls. */
export async function verifySmsControlsHttp({
  origin,
  jsonRequest,
  dataOf,
  staffHeaders,
  managerHeaders,
  customerHeaders,
  sql,
  quoteLiteral,
  sharedEnv,
  launch,
  freePort,
  waitFor,
  ownedDatabase,
  postgresPort,
}) {
  check(/^ambassadors_roadmap_http_[0-9]+_[0-9]+_[0-9a-f]{6}$/.test(ownedDatabase), 'Invalid owned SMS fixture database.');
  check(Number.isInteger(postgresPort) && postgresPort > 0 && postgresPort <= 65535, 'Invalid owned SMS fixture PostgreSQL port.');
  check(sql(`select current_database()=${quoteLiteral(ownedDatabase)} and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=${postgresPort};`) === 't', 'SMS fixture requires the exact caller-owned disposable database and port.');
  check(sharedEnv?.AMBASSADORS_SMS_NOTIFICATIONS_ENABLED === 'false' && !sharedEnv?.TWILIO_ACCOUNT_SID && !sharedEnv?.TWILIO_AUTH_TOKEN && !sharedEnv?.TWILIO_MESSAGING_SERVICE_SID, 'The primary provider-free HTTP app must remain SMS-disabled and credential-free.');
  check(managerHeaders?.cookie, 'SMS fixture requires the manager session context.');

  const checkId = randomUUID();
  const evidenceId = randomUUID();
  const agentId = randomUUID();
  const taskId = randomUUID();
  const contactId = randomUUID();
  let consentId;
  let notificationId;
  let app;
  let disabledApp;
  let smsOrigin;
  const forbidden = [FIXTURE_PHONE, FIXTURE_ACCOUNT, FIXTURE_SERVICE, FIXTURE_AUTH];
  const smsEndpoint = path => `${smsOrigin}/api/v1/customer-agent/sms${path}`;
  const readsFingerprint = () => sql(`select jsonb_build_object(
    'contacts',(select count(*) from ambassadors_sms_private.contacts where id=${quoteLiteral(contactId)}::uuid),
    'consents',(select count(*) from ambassadors_sms_private.consents where id=${quoteLiteral(consentId ?? '00000000-0000-4000-8000-000000000000')}::uuid),
    'outbox',(select count(*) from ambassadors_sms_private.outbox where id=${quoteLiteral(notificationId ?? '00000000-0000-4000-8000-000000000000')}::uuid),
    'outboxState',md5(coalesce((select string_agg(id::text||':'||state||':'||revision::text||':'||attempt::text,'|' order by id) from ambassadors_sms_private.outbox),'')),
    'wakeState',md5(coalesce((select string_agg(id::text||':'||coalesce(consumed_at::text,''),'|' order by id) from ambassadors_hosted.http_wakes),'')),
    'dispatchState',md5(coalesce((select string_agg(id::text||':'||queue||':'||coalesce(outcome,'')||':'||config_version::text,'|' order by id) from ambassadors_hosted.http_dispatches),''))
  );`);

  try {
    sql(`insert into public.customer_agents(id,org_id,customer_id,status,brain_revision)
      values(${quoteLiteral(agentId)}::uuid,'northline','maya','active',0);
      insert into public.agent_tasks(id,org_id,customer_agent_id,customer_id,kind,state,version,brain_revision,memory_consent_id,checkpoint_json,receipt_json,idempotency_key)
      values(${quoteLiteral(taskId)}::uuid,'northline',${quoteLiteral(agentId)}::uuid,'maya','prepare_recommendations','queued',0,0,null,'{}'::jsonb,'{}'::jsonb,${quoteLiteral(`sms-http-task-${checkId}`)});
      insert into ambassadors_sms_private.contacts(id,org_id,customer_id,phone_e164,account_sid,service_sid,revision,opted_out,verified_until,evidence_id,verified_by)
      values(${quoteLiteral(contactId)}::uuid,'northline','maya',${quoteLiteral(FIXTURE_PHONE)},${quoteLiteral(FIXTURE_ACCOUNT)},${quoteLiteral(FIXTURE_SERVICE)},1,false,clock_timestamp()+interval '2 hours',${quoteLiteral(evidenceId)}::uuid,'manager_demo');`);

    const port = await freePort();
    smsOrigin = `http://127.0.0.1:${port}`;
    const fixtureEnv = {
      ...sharedEnv,
      AMBASSADORS_APP_ORIGIN: smsOrigin,
      AMBASSADORS_SMS_NOTIFICATIONS_ENABLED: 'true',
      TWILIO_ACCOUNT_SID: FIXTURE_ACCOUNT,
      TWILIO_AUTH_TOKEN: FIXTURE_AUTH,
      TWILIO_MESSAGING_SERVICE_SID: FIXTURE_SERVICE,
      AMBASSADORS_SMS_CALLBACK_ORIGIN: FIXTURE_CALLBACK,
      AMBASSADORS_SMS_INBOUND_NUMBERS: FIXTURE_PHONE,
    };
    check(!fixtureEnv.AMBASSADORS_SMS_WORKER_TOKEN, 'The provider-configured SMS fixture must not expose a worker credential to this proof.');
    app = launch(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], fixtureEnv, 'sms controls fixture');
    await waitFor(`${smsOrigin}/api/health`);

    // Keep all valid worker-credential requests on a separate, disabled child.
    // The configured child above has synthetic Twilio settings but no worker
    // credential, so this proof cannot accidentally invoke provider composition.
    const disabledPort = await freePort();
    const disabledOrigin = `http://127.0.0.1:${disabledPort}`;
    const disabledWorkerToken = `sms-http-disabled-${checkId}`;
    disabledApp = launch(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(disabledPort)], {
      ...sharedEnv,
      AMBASSADORS_APP_ORIGIN: disabledOrigin,
      AMBASSADORS_SMS_WORKER_TOKEN: disabledWorkerToken,
      AMBASSADORS_SMS_NOTIFICATIONS_ENABLED: 'false',
      AMBASSADORS_HOSTED_PILOT_ENABLED: 'false',
      AMBASSADORS_HOSTED_SMS_ENABLED: 'false',
    }, 'sms disabled worker guard');
    await waitFor(`${disabledOrigin}/api/health`);

    const jordanSession = await jsonRequest(`${smsOrigin}/api/v1/demo/session`, { method: 'POST', headers: { origin: smsOrigin }, json: { persona: 'jordan' } });
    check(jordanSession.response.status === 200, 'The foreign SMS fixture session could not be created.');
    const jordanHeaders = responseCookie(jordanSession.response);
    const primarySameOrigin = headers => ({ ...headers, origin });
    const fixtureSameOrigin = headers => ({ ...headers, origin: smsOrigin });
    const preferencesBeforeRead = readsFingerprint();

    const workerPath = `${disabledOrigin}/api/internal/sms/run`;
    const workerTokenHeaders = { authorization: `Bearer ${disabledWorkerToken}` };
    const workerGuardBefore = readsFingerprint();
    const missingWorkerCredential = await jsonRequest(workerPath, { method: 'POST', json: { key: `sms-http-missing-${checkId}` } });
    check(missingWorkerCredential.response.status === 403 && missingWorkerCredential.body?.error?.code === 'UNAUTHORIZED', 'The SMS worker accepted a request without its dedicated credential.');
    const wrongWorkerCredential = await jsonRequest(workerPath, { method: 'POST', headers: { authorization: 'Bearer wrong-sms-worker-credential' }, json: { key: `sms-http-wrong-${checkId}` } });
    check(wrongWorkerCredential.response.status === 403 && wrongWorkerCredential.body?.error?.code === 'UNAUTHORIZED', 'The SMS worker accepted a request with the wrong credential.');
    const browserWorkerRequest = await jsonRequest(workerPath, { method: 'POST', headers: { ...workerTokenHeaders, cookie: 'ambassadors_demo_session=browser' }, json: { key: `sms-http-cookie-${checkId}` } });
    check(browserWorkerRequest.response.status === 403 && browserWorkerRequest.body?.error?.code === 'UNAUTHORIZED', 'The SMS worker accepted a browser-cookie request.');
    const foreignWorkerRequest = await jsonRequest(workerPath, { method: 'POST', headers: { ...workerTokenHeaders, origin: 'http://foreign.example' }, json: { key: `sms-http-origin-${checkId}` } });
    check(foreignWorkerRequest.response.status === 403 && foreignWorkerRequest.body?.error?.code === 'UNAUTHORIZED', 'The SMS worker accepted a foreign-origin request.');
    const selectorQuery = await jsonRequest(`${workerPath}?customerId=maya`, { method: 'POST', headers: workerTokenHeaders, json: { key: `sms-http-query-${checkId}` } });
    check(selectorQuery.response.status === 400 && selectorQuery.body?.error?.code === 'INVALID_INPUT', 'The SMS worker accepted a customer selector in its URL.');
    const selectorBody = await jsonRequest(workerPath, { method: 'POST', headers: workerTokenHeaders, json: { key: `sms-http-body-${checkId}`, customerId: 'maya' } });
    check(selectorBody.response.status === 400 && selectorBody.body?.error?.code === 'INVALID_INPUT', 'The SMS worker accepted a customer selector in its body.');
    check(workerGuardBefore === readsFingerprint(), 'Rejected SMS worker requests changed the outbox or wake ledger.');

    const disabledWorkerBefore = readsFingerprint();
    const disabledWorkerRequest = await jsonRequest(workerPath, { method: 'POST', headers: workerTokenHeaders, json: { key: `sms-http-disabled-${checkId}` } });
    check(disabledWorkerRequest.response.status === 503 && disabledWorkerRequest.body?.error?.code === 'NOT_CONFIGURED', 'A valid worker credential bypassed the disabled SMS composition guard.');
    check(disabledWorkerBefore === readsFingerprint(), 'The disabled SMS worker changed persisted work before configuration was accepted.');

    const localWakeBefore = readsFingerprint();
    const localWakeRequest = await jsonRequest(workerPath, { method: 'GET', headers: {
      'x-ambassadors-wake-id': '10000000-0000-4000-8000-000000000001',
      'x-ambassadors-wake-token': 'n'.repeat(43),
    } });
    check(localWakeRequest.response.status === 403 && localWakeRequest.body?.error?.code === 'UNAUTHORIZED', 'A local app accepted a hosted SMS wake without the hosted boundary.');
    check(localWakeBefore === readsFingerprint(), 'A rejected local hosted-wake request consumed or changed the wake ledger.');
    for (const result of [missingWorkerCredential, wrongWorkerCredential, browserWorkerRequest, foreignWorkerRequest, selectorQuery, selectorBody, disabledWorkerRequest, localWakeRequest]) {
      assertRedacted(result.body, [disabledWorkerToken, 'wrong-sms-worker-credential', 'n'.repeat(43)]);
    }

    const primaryPreferencesResponse = await jsonRequest(`${origin}/api/v1/customer-agent/sms/preferences`, { headers: customerHeaders });
    check(primaryPreferencesResponse.response.status === 200, 'The SMS preferences read did not succeed on the disabled primary app.');
    const primaryPreferences = dataOf(primaryPreferencesResponse, 'disabled primary SMS preferences');
    check(primaryPreferences.configuration === 'disabled' && primaryPreferences.canGrant === false, 'The primary app did not report disabled SMS configuration without contacting a provider.');
    assertRedacted(primaryPreferences, forbidden);

    const grantInput = { contactId, expiresInSeconds: 600, idempotencyKey: `sms-http-grant-${checkId}` };
    const primaryGrant = await jsonRequest(`${origin}/api/v1/customer-agent/sms/consents`, { method: 'POST', headers: primarySameOrigin(customerHeaders), json: grantInput });
    check(primaryGrant.response.status === 503, 'The disabled primary app unexpectedly granted SMS consent.');

    const preferencesResponse = await jsonRequest(smsEndpoint('/preferences'), { headers: customerHeaders });
    check(preferencesResponse.response.status === 200, 'The SMS preferences read did not succeed for the current customer.');
    const preferences = dataOf(preferencesResponse, 'SMS preferences');
    check(preferences.configuration === 'server_configured' && preferences.canGrant === true, 'The SMS fixture did not report its synthetic server configuration and grant capability.');
    check(preferences.contact?.id === contactId && preferences.contact.maskedPhone && preferences.contact.maskedPhone !== FIXTURE_PHONE && preferences.contact.verifiedUntil && preferences.contact.optedOut === false, 'The SMS preferences did not return one masked, verified contact.');
    check(preferences.consent === null && preferences.latestReceipt === null, 'The SMS preferences unexpectedly exposed a pre-existing consent or receipt.');
    assertRedacted(preferences, forbidden);
    check(preferencesBeforeRead === readsFingerprint(), 'The SMS preference read changed its owned database rows.');

    const grantResponse = await jsonRequest(smsEndpoint('/consents'), { method: 'POST', headers: fixtureSameOrigin(customerHeaders), json: grantInput });
    check(grantResponse.response.status === 200, 'The customer SMS grant did not succeed.');
    const grant = dataOf(grantResponse, 'SMS grant');
    consentId = grant.id;
    check(grant.contactId === contactId && grant.purpose === 'demo_notification' && Number.isSafeInteger(grant.expiresAtMs), 'The SMS grant receipt was not bound to the reviewed contact.');
    assertRedacted(grant, forbidden);
    const grantReplayResponse = await jsonRequest(smsEndpoint('/consents'), { method: 'POST', headers: fixtureSameOrigin(customerHeaders), json: grantInput });
    check(grantReplayResponse.response.status === 200, 'The exact SMS grant replay did not succeed.');
    const grantReplay = dataOf(grantReplayResponse, 'SMS grant replay');
    check(JSON.stringify(grantReplay) === JSON.stringify(grant), 'The exact SMS grant replay changed its saved receipt.');

    sql(`insert into ambassadors_sms_private.outbox(id,org_id,customer_id,task_id,task_version,contact_id,contact_revision,consent_id,idempotency_key,fingerprint,expires_at,state,revision,attempt,created_at,retain_until)
      values(${quoteLiteral(notificationId = randomUUID())}::uuid,'northline','maya',${quoteLiteral(taskId)}::uuid,0,${quoteLiteral(contactId)}::uuid,1,${quoteLiteral(consentId)}::uuid,${quoteLiteral(`sms-http-notification-${checkId}`)},repeat('a',64),clock_timestamp()+interval '3 minutes','ready',1,0,clock_timestamp(),clock_timestamp()+interval '30 days');`);

    const receiptBeforeRead = readsFingerprint();
    const receiptResponse = await jsonRequest(smsEndpoint(`/receipts/${notificationId}`), { headers: customerHeaders });
    check(receiptResponse.response.status === 200, 'The current customer could not read the SMS receipt.');
    const receipt = dataOf(receiptResponse, 'SMS owner receipt');
    check(receipt.id === notificationId && receipt.taskId === taskId && receipt.channel === 'sms' && receipt.state === 'ready', 'The SMS owner receipt was not bound to the seeded unsent notification.');
    assertRedacted(receipt, forbidden);
    check(receiptBeforeRead === readsFingerprint(), 'The SMS receipt read changed its owned database rows.');

    const foreignGrant = await jsonRequest(smsEndpoint('/consents'), { method: 'POST', headers: fixtureSameOrigin(jordanHeaders), json: { ...grantInput, idempotencyKey: `sms-http-foreign-${checkId}` } });
    check(foreignGrant.response.status === 403, 'A foreign customer unexpectedly granted consent for Maya.');
    const foreignReceipt = await jsonRequest(smsEndpoint(`/receipts/${notificationId}`), { headers: jordanHeaders });
    check([403, 404].includes(foreignReceipt.response.status), 'A foreign customer unexpectedly read Maya\'s SMS receipt.');
    const staffPreferences = await jsonRequest(smsEndpoint('/preferences'), { headers: staffHeaders });
    check(staffPreferences.response.status === 403, 'A staff session unexpectedly read customer SMS preferences.');
    const managerReceipt = await jsonRequest(smsEndpoint(`/receipts/${notificationId}`), { headers: managerHeaders });
    check([403, 404].includes(managerReceipt.response.status), 'A staff session unexpectedly read a customer SMS receipt.');

    const revokeInput = { idempotencyKey: `sms-http-revoke-${checkId}` };
    const primaryRevokeResponse = await jsonRequest(`${origin}/api/v1/customer-agent/sms/consents/${consentId}/revoke`, { method: 'POST', headers: primarySameOrigin(customerHeaders), json: revokeInput });
    check(primaryRevokeResponse.response.status === 200, 'The customer SMS revoke did not succeed on the disabled primary app.');
    const revoke = dataOf(primaryRevokeResponse, 'primary SMS revoke');
    check(revoke.id === consentId && revoke.revoked === true, 'The SMS revoke receipt was not bound to the granted consent.');
    const revokeReplayResponse = await jsonRequest(smsEndpoint(`/consents/${consentId}/revoke`), { method: 'POST', headers: fixtureSameOrigin(customerHeaders), json: revokeInput });
    check(revokeReplayResponse.response.status === 200, 'The exact SMS revoke replay did not succeed.');
    check(JSON.stringify(dataOf(revokeReplayResponse, 'SMS revoke replay')) === JSON.stringify(revoke), 'The exact SMS revoke replay changed its saved receipt.');
    const suppressedBeforeRead = readsFingerprint();
    const suppressedResponse = await jsonRequest(smsEndpoint(`/receipts/${notificationId}`), { headers: customerHeaders });
    check(suppressedResponse.response.status === 200, 'The current customer could not reread the revoked SMS receipt.');
    const suppressed = dataOf(suppressedResponse, 'suppressed SMS receipt');
    check(suppressed.id === notificationId && suppressed.state === 'suppressed', 'Revoking consent did not suppress unsent SMS work.');
    assertRedacted(suppressed, forbidden);
    check(suppressedBeforeRead === readsFingerprint(), 'The suppressed SMS receipt read changed its owned database rows.');

    return {
      status: 'PASS_SMS_CONTROLS_HTTP',
      configuration: 'server_configured',
      maskedContact: true,
      grantPersisted: true,
      grantReplay: true,
      ownerReceipt: true,
      revokePersisted: true,
      revokeReplay: true,
      unsentSuppressed: true,
      privacyRedacted: true,
      readsDoNotMutate: true,
      providerSend: false,
      realTwilio: false,
      workerGuard: {
        missingCredentialStatus: missingWorkerCredential.response.status,
        wrongCredentialStatus: wrongWorkerCredential.response.status,
        browserCookieStatus: browserWorkerRequest.response.status,
        foreignOriginStatus: foreignWorkerRequest.response.status,
        querySelectorStatus: selectorQuery.response.status,
        bodySelectorStatus: selectorBody.response.status,
        disabledCredentialStatus: disabledWorkerRequest.response.status,
        localWakeStatus: localWakeRequest.response.status,
        disabledBeforeClaim: true,
        wakeLedgerUnchanged: true,
        configuredChildProviderUntouched: true,
      },
      ownership: { foreignCustomerGrantStatus: foreignGrant.response.status, foreignCustomerReceiptStatus: foreignReceipt.response.status, staffPreferencesStatus: staffPreferences.response.status, staffReceiptStatus: managerReceipt.response.status },
    };
  } finally {
    try {
      sql(`delete from ambassadors_sms_private.outbox where id=${quoteLiteral(notificationId ?? '00000000-0000-4000-8000-000000000000')}::uuid;
        delete from ambassadors_sms_private.consents where id=${quoteLiteral(consentId ?? '00000000-0000-4000-8000-000000000000')}::uuid;
        delete from ambassadors_sms_private.contacts where id=${quoteLiteral(contactId)}::uuid;
        delete from public.agent_tasks where id=${quoteLiteral(taskId)}::uuid;
        delete from public.customer_agents where id=${quoteLiteral(agentId)}::uuid;`);
    } finally {
      const running = [disabledApp, app].filter(child => child && child.exitCode === null && child.signalCode === null);
      if (running.length) {
        const closed = running.map(child => new Promise(resolve => child.once('close', resolve)));
        for (const child of running) terminateOwnedChild(child);
        const force = setTimeout(() => { for (const child of running) terminateOwnedChild(child, 'SIGKILL'); }, 1_000);
        try { await Promise.all(closed); } finally { clearTimeout(force); }
      }
    }
  }
}
