import { randomUUID } from 'node:crypto';

/** Governed simulated store fulfillment; caller owns the disposable fixture. */
export async function verifyPlaybookRolloutHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql, quoteLiteral, initialCaseId }) {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const endpoint = path => origin + '/api/v1' + path;
  const marker = 'rollout-http-' + randomUUID();
  const call = (path, headers, json) => jsonRequest(endpoint(path), {
    headers: { ...headers, ...(json === undefined ? {} : { origin }) },
    ...(json === undefined ? {} : { method: 'POST', json }),
  });
  const read = async id => dataOf(await call(`/playbooks/${id}/version/page?limit=1`, staffHeaders), 'playbook version detail');
  const rolloutSnapshot = detail => JSON.stringify({ rollout: detail.rollout, activeVersion: detail.activeVersion, audit: detail.audit });
  const expectConflict = async (result, id, before, label) => {
    check(result.response.status === 409 && result.body?.ok === false && result.body?.error?.code === 'CONFLICT', `${label} did not return a structured CONFLICT.`);
    const after = await read(id);
    check(rolloutSnapshot(after) === rolloutSnapshot(before), `${label} changed rollout, active-version, or audit state.`);
  };
  const commerceSnapshot = () => JSON.parse(sql(`select jsonb_build_object(
    'sfStock',(select qty from public.inventory where org_id='northline' and product_id='dew-lip-drop' and location_id='SF-STORE'),
    'receiptCount',(select count(*) from public.action_receipts where org_id='northline')
  );`));
  const assertBlockedPurchase = (attempt, label, before) => {
    const order = dataOf(attempt, label);
    check(attempt.response.status === 202 && order.run?.state === 'needs_human' && !order.receipt,
      `${label} did not fail closed without a completion receipt.`);
    check(order.humanCase?.customerId === 'maya' && order.humanCase?.productId === 'dew-lip-drop'
      && order.humanCase?.failureCode === 'STORE_FULFILLMENT_RULE_MISSING', `${label} returned the wrong governed human case.`);
    const after = commerceSnapshot();
    check(JSON.stringify(after) === JSON.stringify(before), `${label} changed SF stock or action-receipt count.`);
    return order;
  };
  const resolve = async (caseId, suffix) => {
    const result = await call(`/cases/${caseId}/resolve`, staffHeaders, {
      operatorId: 'operator_demo', storeId: 'SF-STORE',
      resolution: 'Complete this consented fictional store order under the existing standing policy.',
      evidence: 'Verified the fictional SF-STORE stock, exact order value and current customer consent.',
      idempotencyKey: `${marker}-resolve-${suffix}`,
    });
    check(result.response.status === 200 && dataOf(result, 'governed store resolution').state === 'resolved', 'The governed source case did not resolve.');
    const page = dataOf(await call(`/playbooks/page?sourceCaseId=${encodeURIComponent(caseId)}&limit=2`, staffHeaders), 'source playbook page');
    check(page.total === 1 && page.items.length === 1 && page.items[0].sourceCaseId === caseId, 'The resolution did not propose exactly one source-bound version.');
    return page.items[0].id;
  };
  const approve = async (id, suffix, sourceCaseId) => {
    const result = await call(`/playbooks/${id}/approve`, managerHeaders, {
      approverId: 'manager_demo', decision: 'approve',
      notes: 'Reviewed the exact fictional policy revision and all positive and negative policy vectors.',
      idempotencyKey: `${marker}-approve-${suffix}`,
    });
    const playbook = dataOf(result, 'Manager stage approval');
    check(result.response.status === 200 && playbook.status === 'approved' && playbook.enabled === false, 'Approval must stage the version without enabling automatic fulfillment.');
    const detail = await read(id);
    const evaluation = detail.evaluation;
    const rollout = detail.rollout;
    const vectorNames = evaluation?.vectors.map(vector => vector.name) ?? [];
    check(detail.playbook.id === id && detail.playbook.sourceCaseId === sourceCaseId && Number.isSafeInteger(detail.revision) && detail.revision > 0
      && /^[a-f0-9]{64}$/.test(detail.policyDigest), 'The staged detail lost its source ID, revision, or policy digest binding.');
    check(rollout?.state === 'staged' && rollout.playbookId === id && rollout.playbookRevision === detail.revision
      && rollout.policyDigest === detail.policyDigest && evaluation?.id && rollout.evaluationId === evaluation.id
      && evaluation.policyDigest === detail.policyDigest && evaluation.status === 'passed'
      && evaluation.vectors.length === 6 && new Set(vectorNames).size === 6
      && evaluation.vectors.every(vector => vector.passed && vector.expectedAllowed === vector.actualAllowed), 'The staged version did not retain a bound six-vector evaluation.');
    return detail;
  };
  const action = async (detail, kind, suffix, targetPlaybookId, targetDetail) => {
    const input = {
      action: kind, expectedActorId: 'manager_demo', expectedVersion: detail.rollout.version,
      policyDigest: detail.policyDigest, idempotencyKey: `${marker}-${suffix}`,
      ...(targetPlaybookId ? { targetPlaybookId } : {}),
    };
    const result = await call(`/playbooks/${detail.playbook.id}/rollout`, managerHeaders, input);
    check(result.response.status === 200, `The governed ${kind} command failed.`);
    const receipt = dataOf(result, `playbook ${kind}`);
    check(typeof receipt.id === 'string' && receipt.id && receipt.action === kind && typeof receipt.createdAt === 'string', `The ${kind} receipt was not identified or labelled.`);
    if (kind === 'rollback') {
      check(targetDetail?.rollout && receipt.playbookId === detail.playbook.id && receipt.rollout.playbookId === detail.playbook.id
        && receipt.rollout.playbookRevision === detail.revision && receipt.rollout.version === detail.rollout.version + 1
        && receipt.rollout.evaluationId === detail.evaluation.id && receipt.rollout.policyDigest === detail.policyDigest
        && receipt.rollout.state === 'rolled_back' && receipt.activeVersion?.playbookId === targetPlaybookId
        && receipt.activeVersion.revision === targetDetail.revision && receipt.activeVersion.rolloutId === targetDetail.rollout.id,
      'The rollback receipt did not coherently identify the previously active target.');
    } else {
      const expectedState = kind === 'activate' ? 'active' : 'paused';
      check(receipt.playbookId === detail.playbook.id && receipt.rollout.playbookId === detail.playbook.id
        && receipt.rollout.playbookRevision === detail.revision && receipt.rollout.version === detail.rollout.version + 1
        && receipt.rollout.evaluationId === detail.evaluation.id && receipt.rollout.policyDigest === detail.policyDigest
        && receipt.rollout.state === expectedState, `The ${kind} receipt did not retain source revision, evaluation, or digest coherence.`);
      if (kind === 'activate') {
        check(receipt.activeVersion?.playbookId === detail.playbook.id && receipt.activeVersion.revision === detail.revision
          && receipt.activeVersion.rolloutId === receipt.rollout.id, 'Activation receipt did not identify its active source version.');
      } else check(receipt.activeVersion === null, 'Pause receipt retained active authority.');
    }
    return { receipt, input };
  };
  const purchase = async suffix => {
    const consent = dataOf(await call('/consents', customerHeaders, {
      customerId: 'maya', productId: 'dew-lip-drop', maxPriceCents: 2400,
      idempotencyKey: `${marker}-consent-${suffix}`,
    }), 'governed rollout purchase consent');
    return call('/orders', customerHeaders, {
      customerId: 'maya', productId: 'dew-lip-drop', qty: 1,
      authorizationToken: consent.authorizationToken, idempotencyKey: `${marker}-order-${suffix}`,
    });
  };

  const initialCases = dataOf(await call(`/cases/page?id=${encodeURIComponent(initialCaseId)}&limit=1`, staffHeaders), 'initial Maya case page');
  check(initialCases.total === 1 && initialCases.items.length === 1 && initialCases.items[0].id === initialCaseId
    && initialCases.items[0].customerId === 'maya' && initialCases.items[0].productId === 'dew-lip-drop'
    && ['pending', 'in_progress'].includes(initialCases.items[0].state)
    && initialCases.items[0].failureCode === 'STORE_FULFILLMENT_RULE_MISSING', 'The rollout proof did not start from the canonical Maya lip-drop fulfillment case.');
  const firstId = await resolve(initialCaseId, 'first');
  let first = await approve(firstId, 'first', initialCaseId);
  check(first.activeVersion === null, 'Staging unexpectedly created an active version.');
  const stagedBefore = commerceSnapshot();
  const stagedOrder = assertBlockedPurchase(await purchase('staged'), 'purchase while staged', stagedBefore);

  const baseInput = { action: 'activate', expectedActorId: 'manager_demo', expectedVersion: first.rollout.version, policyDigest: first.policyDigest, idempotencyKey: `${marker}-denied-operator` };
  const deniedOperator = await call(`/playbooks/${firstId}/rollout`, staffHeaders, baseInput);
  check(deniedOperator.response.status === 403, 'An Operator activated a playbook.');
  const deniedCustomer = await call(`/playbooks/${firstId}/version/page`, customerHeaders);
  check(deniedCustomer.response.status === 403, 'A customer read staff playbook evidence.');
  for (const [suffix, changes] of [['digest', { policyDigest: '0'.repeat(64) }], ['version', { expectedVersion: first.rollout.version + 1 }]]) {
    const before = await read(firstId);
    const denied = await call(`/playbooks/${firstId}/rollout`, managerHeaders, { ...baseInput, ...changes, idempotencyKey: `${marker}-stale-${suffix}` });
    await expectConflict(denied, firstId, before, `stale ${suffix} rollout command`);
  }
  const activated = await action(first, 'activate', 'activate-first');
  check(activated.receipt.rollout.state === 'active' && activated.receipt.activeVersion?.playbookId === firstId, 'Explicit activation did not select the approved version.');
  const replay = dataOf(await call(`/playbooks/${firstId}/rollout`, managerHeaders, activated.input), 'exact activation replay');
  check(JSON.stringify(replay) === JSON.stringify(activated.receipt), 'Activation replay changed its persisted command receipt.');
  const beforeReusedKey = await read(firstId);
  const reusedKey = await call(`/playbooks/${firstId}/rollout`, managerHeaders, { ...activated.input, action: 'pause' });
  await expectConflict(reusedKey, firstId, beforeReusedKey, 'reused rollout idempotency key');

  const secondId = await resolve(stagedOrder.humanCase.id, 'second');
  let second = await approve(secondId, 'second', stagedOrder.humanCase.id);
  first = await read(firstId);
  check(second.revision > first.revision && second.activeVersion?.playbookId === firstId, 'The second policy revision lost the current active version.');
  const beforeConflictingActivation = await read(secondId);
  const conflicting = await call(`/playbooks/${secondId}/rollout`, managerHeaders, {
    ...baseInput, expectedVersion: second.rollout.version, policyDigest: second.policyDigest,
    idempotencyKey: `${marker}-conflicting-activation`,
  });
  await expectConflict(conflicting, secondId, beforeConflictingActivation, 'activation with another revision already active');
  const paused = await action(first, 'pause', 'pause-first');
  check(paused.receipt.rollout.state === 'paused' && paused.receipt.activeVersion === null, 'Pause retained implicit active authority.');
  first = await read(firstId);
  const activatedSecond = await action(second, 'activate', 'activate-second');
  check(activatedSecond.receipt.activeVersion?.playbookId === secondId, 'The second activation did not become the current active version.');
  second = await read(secondId);
  const defaultTargets = dataOf(await call(`/playbooks/${secondId}/rollback-targets/page`, managerHeaders), 'default bounded rollback targets');
  check(defaultTargets.targets.limit === 20 && defaultTargets.targets.total === 1 && defaultTargets.targets.items.length === 1
    && defaultTargets.targets.nextCursor === null, 'Rollback targets did not expose the exact default bound and total.');
  const target = defaultTargets.targets.items[0];
  check(target.playbookId === firstId && target.revision === first.revision && target.policyDigest === first.policyDigest
    && target.rolloutVersion === first.rollout.version, 'The rollback target lost its prior revision, digest, or rollout version.');
  const maxTargets = dataOf(await call(`/playbooks/${secondId}/rollback-targets/page?limit=50`, managerHeaders), 'maximum bounded rollback targets');
  check(maxTargets.targets.limit === 50 && maxTargets.targets.total === 1 && maxTargets.targets.items.length === 1 && maxTargets.targets.nextCursor === null
    && maxTargets.targets.items[0].playbookId === firstId, 'Rollback target maximum bound changed the exact one-target fixture.');
  for (const invalidLimit of ['0', '51']) {
    const invalid = await call(`/playbooks/${secondId}/rollback-targets/page?limit=${invalidLimit}`, managerHeaders);
    check(invalid.response.status === 400 && invalid.body?.ok === false && invalid.body?.error?.code === 'INVALID_INPUT', `Rollback target limit ${invalidLimit} was not rejected structurally.`);
  }
  const rolledBack = await action(second, 'rollback', 'rollback-second', firstId, first);
  check(rolledBack.receipt.rollout.state === 'rolled_back' && rolledBack.receipt.activeVersion?.playbookId === firstId, 'Rollback did not atomically restore the named prior version.');
  const secondAfterRollback = await read(secondId);
  const firstAfterRollback = await read(firstId);
  check(secondAfterRollback.rollout?.state === 'rolled_back' && secondAfterRollback.rollout.version === second.rollout.version + 1
    && secondAfterRollback.rollout.policyDigest === second.policyDigest && secondAfterRollback.activeVersion?.playbookId === firstId
    && firstAfterRollback.rollout?.state === 'active' && firstAfterRollback.rollout.version === first.rollout.version + 1
    && firstAfterRollback.rollout.policyDigest === first.policyDigest && firstAfterRollback.activeVersion?.playbookId === firstId,
  'Rollback did not advance the source version and restore a coherent current active version.');
  first = firstAfterRollback;
  second = secondAfterRollback;

  const activeBefore = commerceSnapshot();
  const activeAttempt = await purchase('restored');
  const activeOrder = dataOf(activeAttempt, 'purchase after explicit rollback');
  const activeAfter = commerceSnapshot();
  check(activeAttempt.response.status === 200 && activeOrder.run.state === 'completed' && activeOrder.receipt?.kind === 'simulated_store_fulfillment'
    && activeOrder.receipt.productId === 'dew-lip-drop' && activeOrder.receipt.totalCents === 2400
    && activeOrder.receipt.runId === activeOrder.run.id && activeOrder.receipt.simulated === true && activeOrder.receipt.status === 'completed'
    && activeAfter.sfStock === activeBefore.sfStock - 1 && activeAfter.receiptCount === activeBefore.receiptCount + 1,
  'The explicitly restored policy did not govern one canonical simulated SF fulfillment with its receipt and stock effect.');
  const provenance = JSON.parse(sql(`select redacted_data from public.agent_events where org_id='northline' and run_id=${quoteLiteral(activeOrder.run.id)}::uuid and event_type='playbook_reused' order by created_at desc,id desc limit 1;`));
  first = await read(firstId);
  check(provenance.playbookId === firstId && provenance.revision === first.revision
    && provenance.rolloutId === first.rollout.id && provenance.evaluationId === first.evaluation.id
    && provenance.policyDigest === first.policyDigest, 'Automatic reuse did not retain the exact evaluated policy/rollout provenance.');
  await action(first, 'pause', 'pause-restored');
  first = await read(firstId);
  const pausedBefore = commerceSnapshot();
  assertBlockedPurchase(await purchase('paused'), 'purchase while paused', pausedBefore);

  const auditIds = [];
  let cursor;
  let expectedTotal;
  for (let pageNumber = 0; pageNumber < 20; pageNumber += 1) {
    const page = dataOf(await call(`/playbooks/${firstId}/version/page?limit=1${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`, staffHeaders), 'rollout audit page');
    expectedTotal ??= page.audit.total;
    check(page.audit.limit === 1 && page.audit.items.length <= 1 && page.audit.total === expectedTotal, 'Rollout audit paging lost its exact count or bound.');
    auditIds.push(...page.audit.items.map(item => item.id));
    cursor = page.audit.nextCursor;
    if (!cursor) break;
  }
  check(!cursor && auditIds.length === expectedTotal && new Set(auditIds).size === expectedTotal && expectedTotal >= 5, 'Rollout audit pages lost or duplicated transitions.');
  const serialized = JSON.stringify({ first: await read(firstId), second: await read(secondId), targets: defaultTargets });
  for (const field of ['authorizationToken', 'contactDigest', 'providerPayload', 'token_hash']) check(!serialized.includes(field), 'Playbook detail exposed private execution data.');
  check(Number(sql('select count(*) from ambassadors_sms_private.outbox;')) === 0, 'The rollout proof admitted SMS work.');
  return {
    status: 'PASS_PLAYBOOK_ROLLOUT_HTTP', stagedDoesNotExecute: true, pausedDoesNotExecute: true, explicitActivation: true,
    exactCommandReplay: true, staleVersionAndDigestDenied: true, singleActiveVersion: true,
    explicitRollback: true, pauseHasNoFallback: true, exactReuseProvenance: true, actionReceiptCoherence: true,
    conflictSnapshotsUnchanged: true, boundedRollbackTargets: true, canonicalStoreFulfillment: true,
    boundedAudit: true, privacyRedacted: true, realMoney: false, providerSend: false,
    ownership: { operatorMutationStatus: deniedOperator.response.status, customerReadStatus: deniedCustomer.response.status },
    firstPlaybookId: firstId, secondPlaybookId: secondId,
  };
}
