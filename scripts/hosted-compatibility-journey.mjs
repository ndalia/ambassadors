import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
assert.ok(args.length === 9 && args[0] === '--origin' && args[2] === '--project-ref' && args[4] === '--credentials' && args[6] === '--journal' && args[8] === '--confirm-simulated-story',
  'Usage: node scripts/hosted-compatibility-journey.mjs --origin https://selected-app.example --project-ref exact20characterrefxx --credentials /private/path/users.json --journal /private/path/new-story.json --confirm-simulated-story');
const root = fileURLToPath(new URL('../', import.meta.url)); const origin = new URL(args[1]);
assert.ok((origin.protocol === 'https:' || origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) && origin.href === origin.origin + '/', 'Use an exact HTTPS app origin or loopback HTTP origin.');
assert.match(args[3], /^[a-z0-9]{20}$/);
function outsideRepository(path) { const rel = relative(realpathSync(root), path); return rel !== '' && (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)); }
const credentialsPath = realpathSync(args[5]); assert.ok(isAbsolute(args[5]) && outsideRepository(credentialsPath) && (statSync(credentialsPath).mode & 0o077) === 0, 'Use the owner-only invited manifest outside the repository.');
const manifest = JSON.parse(readFileSync(credentialsPath, 'utf8')); assert.equal(manifest.projectRef, args[3]); assert.equal(new URL(manifest.supabaseUrl).href, `https://${args[3]}.supabase.co/`);
assert.equal(manifest.status, 'complete'); assert.ok(Array.isArray(manifest.accounts) && manifest.accounts.length === 14 && new Set(manifest.accounts.map(account => account.actorId)).size === 14);
const users = new Map(manifest.accounts.map(account => [account.actorId, account])); const noor = 'customer-00000000-0000-4000-8000-000000000004';
for (const actor of ['maya', 'jordan', noor, 'operator_demo', 'manager_demo']) assert.ok(users.get(actor)?.status === 'bound' && users.get(actor).email && users.get(actor).password, 'Required fictional customer and staff identities must be bound.');
const journalPath = resolve(realpathSync(dirname(args[7])), args[7].split(sep).at(-1)); assert.ok(isAbsolute(args[7]) && outsideRepository(journalPath) && journalPath !== credentialsPath, 'Use a new private journal outside the repository.');
const runId = randomUUID(); const journal = { runId, origin: origin.origin, projectRef: args[3], status: 'prepared', startedAt: new Date().toISOString(), businessMutationsAttempted: 0, requests: [], receipts: [] };
writeFileSync(journalPath, JSON.stringify(journal, null, 2), { flag: 'wx', mode: 0o600 });
const save = () => { const temporary = `${journalPath}.${runId}.tmp`; writeFileSync(temporary, JSON.stringify(journal, null, 2), { flag: 'wx', mode: 0o600 }); renameSync(temporary, journalPath); };
const sessions = []; const checks = []; const key = label => `hosted-story-${runId}-${label}`;
function check(condition, label) { if (!condition) throw new Error(`Story verification failed: ${label}.`); checks.push(label); }
function diagnostic(error) {
  const names = new Set(['Error', 'TypeError', 'SyntaxError', 'AbortError', 'TimeoutError']);
  const codes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ABORT_ERR', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN']);
  const causeCode = [error?.cause?.code, error?.cause?.cause?.code, error?.code].find(code => codes.has(code));
  return { errorName: names.has(error?.name) ? error.name : 'UnknownError', ...(causeCode ? { causeCode } : {}) };
}
function unknown(intent, stage, error) {
  intent.status = 'unknown'; intent.stage = stage; intent.diagnostic = diagnostic(error);
  journal.unknownStage ??= { path: intent.path, method: intent.method, effect: intent.effect, stage, ...intent.diagnostic,
    ...(intent.httpStatus === undefined ? {} : { httpStatus: intent.httpStatus, contentType: intent.contentType }) }; save();
}
async function request(path, jar, body, expectedCode) {
  const effect = body === undefined ? 'read' : path.startsWith('/api/v1/auth/') ? 'authentication' : 'business_mutation';
  const intent = { path, method: body === undefined ? 'GET' : 'POST', effect, status: 'started', ...(body?.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}) };
  journal.requests.push(intent); if (effect === 'business_mutation') journal.businessMutationsAttempted++; save();
  let response;
  try { response = await fetch(new URL(path, origin), { method: intent.method, redirect: 'error', signal: AbortSignal.timeout(30000), headers: { ...(jar?.size ? { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
    ...(body === undefined ? {} : { origin: origin.origin, 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
  catch (error) { unknown(intent, 'transport_unknown', error); throw new Error('The request outcome is unknown.'); }
  intent.status = 'response_received'; intent.httpStatus = response.status;
  intent.contentType = (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase(); save();
  let result; let stage = 'response_headers_unknown';
  try {
    if (jar) for (const raw of response.headers.getSetCookie()) { const pair = raw.split(';', 1)[0]; const at = pair.indexOf('='); const name = pair.slice(0, at); const value = pair.slice(at + 1); if (!value || /max-age=0/i.test(raw)) jar.delete(name); else jar.set(name, value); }
    stage = 'response_body_unknown'; result = await response.json();
  } catch (error) { unknown(intent, stage, error); throw new Error('The response outcome is unknown.'); }
  if (!result || typeof result.ok !== 'boolean') { unknown(intent, 'invalid_envelope', new TypeError()); throw new Error('The response envelope is unconfirmed.'); }
  const apiCodes = new Set(['NOT_CONFIGURED', 'NOT_FOUND', 'INVALID_INPUT', 'UNAUTHORIZED', 'CONSENT_REQUIRED', 'INSUFFICIENT_STOCK', 'STORE_FULFILLMENT_RULE_MISSING', 'APPROVAL_REQUIRED', 'CONFLICT', 'IDEMPOTENCY_REPLAY', 'RATE_LIMITED', 'INTERNAL_ERROR']);
  intent.status = 'received'; if (!result.ok) intent.errorCode = apiCodes.has(result.error?.code) ? result.error.code : 'UNKNOWN_ERROR'; save();
  if (expectedCode) { check(!result.ok && result.error?.code === expectedCode, `negative_${path}_${expectedCode}`); return result.error; }
  check(response.ok && result.ok, `http_${path}`); return result.data;
}
const api = (path, jar, body, code) => request('/api/v1' + path, jar, body, code);
const portal = (path, jar, body, code) => request('/api/v1/portal' + path, jar, body, code);
async function login(actor) { const jar = new Map(); sessions.push(jar); const account = users.get(actor); const session = await api('/auth/login', jar, { email: account.email, password: account.password }); check(session.actorId === actor && session.simulated === false, `verified_identity_${actor}`); return jar; }
try {
  journal.status = 'running'; save();
  const config = await api('/auth/config');
  check(config?.mode === 'supabase' && config.configured === true, 'hosted_auth_ready_before_credentials');
  const health = await request('/api/health');
  check(health?.service === 'ambassadors' && health.mode === 'hosted_simulated' && health.ready === true, 'persisted_hosted_workspace_ready_before_credentials');
  const operator = await login('operator_demo'); const manager = await login('manager_demo'); const maya = await login('maya'); const secondVip = await login(noor); const jordan = await login('jordan');
  const before = await api('/demo/skincare/overview', operator); const catalog = await api('/catalog', operator); const drop = catalog.find(product => product.id === 'dew-lip-drop');
  check(before.brand?.name === 'Dew Edit' && before.audience.total === 12 && catalog.length === 8, 'canonical_dew_edit_scenario');
  check(before.outcomes.completedOrders === 0 && before.outcomes.seedHistoryOrders === 2 && (await api('/cases', operator)).length === 0 && (await api('/playbooks', operator)).length === 0, 'fresh_two_history_scenario_required_before_story_mutations');
  check((await api('/recovery-cases', operator)).cases.length === 0, 'no_existing_recovery_work_to_overwrite');
  await api('/campaigns/dew-drop/recommendations?customerId=maya', maya, undefined, 'UNAUTHORIZED');
  await api('/campaigns/dew-drop/recommendations?customerId=maya', operator, undefined, 'NOT_FOUND');
  const mayaContext = await portal('/skincare/context', maya); const noorContext = await portal('/skincare/context', secondVip); const jordanContext = await portal('/skincare/context', jordan);
  check(mayaContext.active && mayaContext.access?.eligible && noorContext.access?.eligible && !jordanContext.access?.eligible && Date.now() < Date.parse(mayaContext.campaign.publicReleaseAt), 'live_vip_early_access_window_required');
  await portal('/consents', jordan, { productId: drop.id, maxPriceCents: drop.priceCents, idempotencyKey: key('nonvip-consent') }, 'UNAUTHORIZED');
  check(before.customers.length === 12 && before.customers.some(item => item.customer.id === noor), 'saved_offer_audience_includes_second_vip');
  for (const { customer: { id: customerId } } of before.customers) check((await api('/campaigns/preview', operator, { customerId, campaignId: 'dew-drop' })).recommendations.length > 0, `saved_campaign_offer_${customerId}`);
  const launchBody = { campaignId: 'dew-drop', idempotencyKey: key('campaign') }; const launch = await api('/campaigns/launch', operator, launchBody);
  check(JSON.stringify(await api('/campaigns/launch', operator, launchBody)) === JSON.stringify(launch), 'campaign_receipt_replays');
  const firstConsent = await portal('/consents', maya, { productId: drop.id, maxPriceCents: drop.priceCents, idempotencyKey: key('maya-consent') });
  const firstBody = { productId: drop.id, qty: 1, authorizationToken: firstConsent.authorizationToken, idempotencyKey: key('maya-order') };
  const firstPortal = await portal('/orders', maya, firstBody); const first = firstPortal.order; check(first.run.state === 'needs_human' && first.humanCase?.failureCode === 'STORE_FULFILLMENT_RULE_MISSING', 'maya_authorized_order_requires_real_fulfillment_case');
  check(firstPortal.outreach?.status === 'skipped', 'maya_order_does_not_send_outbound_message'); check(JSON.stringify((await portal('/orders', maya, firstBody)).order) === JSON.stringify(first), 'maya_order_exact_replay');
  journal.maya = { orderId: first.orderId, caseId: first.humanCase.id, runId: first.run.id, orderKey: firstBody.idempotencyKey }; save();
  const purchaseApproval = await api(`/cases/${first.humanCase.id}/purchase-approval`, operator);
  check(purchaseApproval.approvalStatus === 'active' && purchaseApproval.customerId === 'maya' && purchaseApproval.totalCents === drop.priceCents && Date.parse(purchaseApproval.expiresAt) > Date.now(), 'operator_reads_current_customer_approval_on_hosted_origin');
  const resolutionBody = { operatorId: 'operator_demo', storeId: 'SF-STORE', resolution: 'Fulfilled the authorized fictional lip drop from verified reserve inventory.', evidence: 'Standing policy, current reserve inventory, saved order, exact price and active customer consent were verified before completion.', idempotencyKey: key('resolve') };
  const resolved = await api(`/cases/${first.humanCase.id}/resolve`, operator, resolutionBody); check(resolved.state === 'resolved' && resolved.evidence === resolutionBody.evidence, 'operator_resolution_and_evidence_persist');
  check(JSON.stringify(await api(`/cases/${first.humanCase.id}/resolve`, operator, resolutionBody)) === JSON.stringify(resolved), 'operator_resolution_replays');
  const playbook = (await api('/playbooks', operator)).find(item => item.sourceCaseId === first.humanCase.id); check(playbook?.status === 'proposed' && !playbook.enabled, 'learned_playbook_waits_for_separate_manager');
  await api(`/playbooks/${playbook.id}/approve`, operator, { approverId: 'operator_demo', decision: 'approve', notes: 'Operator cannot approve their own recorded procedure.', idempotencyKey: key('approval-bypass') }, 'UNAUTHORIZED');
  const stagedPlaybook = await api(`/playbooks/${playbook.id}/approve`, manager, { approverId: 'manager_demo', decision: 'approve', notes: 'Approved bounded reserve fulfillment with verified stock, policy limit and fresh customer consent.', idempotencyKey: key('approve-playbook') });
  check(stagedPlaybook.status === 'approved' && !stagedPlaybook.enabled && stagedPlaybook.approvedBy === 'manager_demo', 'manager_approval_stages_bounded_procedure');
  const rolloutDetail = await api(`/playbooks/${playbook.id}/version/page?limit=20`, manager);
  check(rolloutDetail.playbook?.id === playbook.id && rolloutDetail.rollout?.state === 'staged' && rolloutDetail.rollout?.policyDigest === rolloutDetail.policyDigest, 'staged_rollout_detail_is_source_backed');
  const activation = await api(`/playbooks/${playbook.id}/rollout`, manager, {
    action: 'activate', expectedActorId: 'manager_demo', expectedVersion: rolloutDetail.rollout.version,
    policyDigest: rolloutDetail.policyDigest, idempotencyKey: key('activate-playbook'),
  });
  check(activation.action === 'activate' && activation.rollout?.state === 'active', 'manager_activates_bounded_procedure');
  const approvedPlaybook = (await api('/playbooks', manager)).find(item => item.id === playbook.id); check(approvedPlaybook.status === 'approved' && approvedPlaybook.enabled && approvedPlaybook.approvedBy === 'manager_demo', 'legacy_enabled_after_explicit_activation');
  const firstOutcome = await portal(`/order-requests?productId=${drop.id}&orderKey=${encodeURIComponent(firstBody.idempotencyKey)}`, maya);
  check(firstOutcome.current?.state === 'completed' && firstOutcome.current.receipt?.status === 'completed' && firstOutcome.current.totalCents === drop.priceCents, 'maya_completion_has_saved_receipt');
  journal.receipts.push({ customerId: 'maya', id: firstOutcome.current.receipt.id, orderId: firstOutcome.current.orderId, totalCents: firstOutcome.current.totalCents }); journal.playbookId = playbook.id; save();
  const secondConsent = await portal('/consents', secondVip, { productId: drop.id, maxPriceCents: drop.priceCents, idempotencyKey: key('noor-consent') });
  const secondBody = { productId: drop.id, qty: 1, authorizationToken: secondConsent.authorizationToken, idempotencyKey: key('noor-order') };
  const secondPortal = await portal('/orders', secondVip, secondBody); const second = secondPortal.order;
  check(second.run.state === 'completed' && second.receipt?.kind === 'simulated_store_fulfillment' && second.receipt.totalCents === drop.priceCents && !second.humanCase, 'fresh_noor_consent_reuses_approved_procedure_automatically');
  check(secondPortal.outreach?.status === 'skipped' && JSON.stringify((await portal('/orders', secondVip, secondBody)).order) === JSON.stringify(second), 'automatic_reuse_receipt_replays_without_outbound_message');
  journal.receipts.push({ customerId: noor, id: second.receipt.id, orderId: second.orderId, totalCents: second.receipt.totalCents }); save();
  const history = await portal('/order-history', jordan); const original = history.orders.find(item => item.productId === 'dew-cleanser' && Date.parse(item.requestedAt) <= Date.parse(before.scenarioStartedAt)); check(original?.receipt?.status === 'completed', 'jordan_recovery_references_correct_seed_order_receipt');
  let recovery = await api('/recovery-cases', operator, { orderId: original.orderId, delayEvidence: 'The fictional carrier record shows the saved cleanser parcel is delayed; Jordan requested help.', idempotencyKey: key('jordan-delay') });
  check(recovery.recoveryCase.customerId === 'jordan' && recovery.recoveryCase.order.orderId === original.orderId && recovery.matches.length > 0, 'contextual_recovery_case_and_authoritative_matches');
  const match = recovery.matches[0]; recovery = await api(`/recovery-cases/${recovery.recoveryCase.id}/proposals`, operator, { productId: match.product.id, expectedVersion: recovery.recoveryCase.version, idempotencyKey: key('jordan-proposal') });
  const offer = recovery.recoveryCase.offer; check(offer.status === 'proposed' && offer.priceCents === Math.round(offer.catalogPriceCents * 0.9), 'recovery_quote_is_fixed_and_awaits_manager');
  await api(`/recovery-offers/${offer.id}/decision`, operator, { decision: 'approve', expectedVersion: offer.version, reviewNotes: 'An Operator cannot activate a recovery offer.', idempotencyKey: key('jordan-approval-bypass') }, 'UNAUTHORIZED');
  await api(`/recovery-offers/${offer.id}/decision`, manager, { decision: 'approve', expectedVersion: offer.version, reviewNotes: 'Reviewed the exact alternative, fixed discount, single quantity and expiry. Fresh customer consent remains required.', idempotencyKey: key('jordan-approve') });
  const visible = (await portal('/recovery-offers', jordan)).offers.find(item => item.id === offer.id); check(visible?.canPurchase && visible.originalOrderId === original.orderId, 'customer_sees_exact_approved_saved_offer');
  await portal(`/recovery-offers/${offer.id}/consents`, jordan, { expectedVersion: visible.version, priceCents: 1, idempotencyKey: key('forged-offer-price') }, 'INVALID_INPUT');
  const recoveryConsent = await portal(`/recovery-offers/${offer.id}/consents`, jordan, { expectedVersion: visible.version, idempotencyKey: key('jordan-consent') });
  const recoveryBody = { productId: visible.product.id, qty: 1, authorizationToken: recoveryConsent.authorizationToken, idempotencyKey: key('jordan-order') };
  const recoveryPortal = await portal('/orders', jordan, recoveryBody); const recoveryOrder = recoveryPortal.order;
  check(recoveryOrder.run.state === 'completed' && recoveryOrder.receipt?.totalCents === visible.priceCents && recoveryPortal.outreach?.status === 'skipped', 'fresh_recovery_consent_completes_exact_discounted_receipt');
  check(JSON.stringify((await portal('/orders', jordan, recoveryBody)).order) === JSON.stringify(recoveryOrder), 'recovery_order_replays_without_duplicate');
  journal.receipts.push({ customerId: 'jordan', id: recoveryOrder.receipt.id, orderId: recoveryOrder.orderId, totalCents: recoveryOrder.receipt.totalCents }); save();
  const after = await api('/demo/skincare/overview', operator);
  check(after.outcomes.completedOrders === 3 && after.outcomes.seedHistoryOrders === 2 && after.outcomes.resolvedCases === 1 && after.outcomes.playbookReuses === 1, 'outcomes_match_three_saved_completions_one_resolution_one_reuse');
  check(after.outcomes.revenueCents === journal.receipts.reduce((sum, receipt) => sum + receipt.totalCents, 0) && after.outcomes.receipts.length === 3, 'simulated_revenue_comes_from_actual_receipts');
  check(after.outcomes.receipts.filter(receipt => receipt.productId === drop.id).length === 2 && after.outcomes.receipts.filter(receipt => receipt.productId === drop.id).every(receipt => receipt.offer?.campaignId === 'dew-drop' && Date.parse(receipt.offer.generatedAt) <= Date.parse(receipt.completedAt)), 'drop_receipts_link_to_matching_saved_offers_without_causal_claim');
  check((await api('/cases', operator)).length === 1, 'automatic_reuse_created_no_second_human_case');
  journal.status = 'complete'; journal.outcomes = after.outcomes;
} catch (error) { journal.status = 'needs_attention'; journal.failure = error instanceof Error && /^Story verification failed:/.test(error.message) ? error.message : 'The selected app request could not be verified. Inspect saved request IDs before another run.'; process.exitCode = 1; }
finally {
  for (const jar of sessions) if (jar.size) try { await api('/auth/logout', jar, {}); } catch { /* No raw cookies or tokens enter either evidence file. */ }
  journal.finishedAt = new Date().toISOString(); journal.checks = checks; save(); mkdirSync(`${root}/output/hosted-compatibility`, { recursive: true });
  writeFileSync(`${root}/output/hosted-compatibility/journey.json`, JSON.stringify({ status: journal.status, origin: origin.origin, projectRef: args[3], runId, recordedAt: journal.finishedAt,
    checks, receipts: journal.receipts, outcomes: journal.outcomes ?? null, modelOrMessagingActionsRequested: 0, businessMutationsAttempted: journal.businessMutationsAttempted,
    ...(journal.unknownStage ? { unknownStage: journal.unknownStage } : {}), ...(journal.failure ? { failure: journal.failure } : {}) }, null, 2) + '\n');
  console.log(JSON.stringify({ status: journal.status, checks: checks.length, completedReceipts: journal.receipts.length }));
}
