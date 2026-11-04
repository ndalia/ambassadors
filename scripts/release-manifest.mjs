import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBuildEvidence, assertSourceEvidence, readSourceEvidence } from './source-evidence.mjs';

const sha256 = content => createHash('sha256').update(content).digest('hex');

export function createReleaseManifest(root) {
  const read = path => readFileSync(resolve(root, path));
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const sourceEvidence = readSourceEvidence(root);
  const tests = {};
  for (const name of ['unit', 'integration']) {
    const content = read(`output/release/${name}-tests.json`);
    const result = JSON.parse(content);
    assertSourceEvidence(root, result.ambassadorsEvidence);
    assert.equal(result.success, true, `${name} checks did not pass.`);
    assert.equal(result.numFailedTests, 0, `${name} checks include failures.`);
    assert.ok(result.numPassedTests > 0, `${name} checks ran no passing tests.`);
    if (name === 'integration') assert.equal(result.numPendingTests + (result.numTodoTests ?? 0), 0, 'Required integration checks must not be skipped.');
    tests[name] = { passed: result.numPassedTests, skipped: result.numPendingTests,
      todo: result.numTodoTests ?? 0, reportSha256: sha256(content) };
  }
  const migrations = readdirSync(resolve(root, 'supabase/migrations')).filter(name => name.endsWith('.sql')).sort()
    .map(name => ({ name, sha256: sha256(read(`supabase/migrations/${name}`)) }));
  assert.ok(migrations.length > 0, 'No migration evidence found.');
  const buildId = read('.next/BUILD_ID').toString().trim();
  assert.ok(buildId.length > 0, 'No production build ID found.');
  assertBuildEvidence(root, buildId);
  const commit = git(['rev-parse', 'HEAD']);
  const httpContent = read('output/release/roadmap-http-rehearsal.json');
  const http = JSON.parse(httpContent);
  assert.equal(http.status, 'PASS_PROVIDER_FREE_HTTP_REHEARSAL', 'The required HTTP rehearsal did not pass.');
  assert.equal(http.sourceCommit, commit, 'HTTP evidence belongs to another commit.');
  assertSourceEvidence(root, http.sourceEvidence);
  assert.equal(http.buildId, buildId, 'HTTP evidence belongs to another production build.');
  assert.equal(http.recoveryDrill?.apiRecovered, true, 'The owned database restart was not verified.');
  assert.equal(http.recoveryDrill?.fixtureCountsAndReceiptPreserved, true, 'The fictional backup restore was not verified.');
  const operations = http.operations;
  assert.equal(operations?.simulatedPurchaseRace?.attempts, 10, 'The parallel purchase proof is missing.');
  for (const field of ['distinctRuns', 'distinctOrders', 'distinctCases']) assert.equal(operations.simulatedPurchaseRace[field], 1, 'The purchase proof includes duplicate effects.');
  assert.equal(operations.simulatedPurchaseRace.foreignCustomerStatus, 403, 'The purchase ownership denial was not verified.');
  for (const field of ['claimPersisted', 'handoffPersisted', 'triagePersisted', 'exactReceiptReplay']) assert.equal(operations.caseWork?.[field], true, 'The case-work proof is incomplete.');
  assert.equal(operations.caseWork.staleVersionStatus, 409, 'The stale case-work denial was not verified.');
  assert.equal(operations.caseWork.customerAuditStatus, 403, 'The internal audit privacy denial was not verified.');
  for (const field of ['persistedFilters', 'auditNotesExcluded']) assert.equal(operations.triageQueue?.[field], true, 'The triage queue proof is incomplete.');
  assert.equal(operations.triageQueue.customerStatus, 403, 'The staff triage privacy denial was not verified.');
  assert(operations.portalHistory?.traversedOrders >= 2 && operations.portalHistory.exactOrderAndNoDuplicates === true, 'Historical order traversal was not verified.');
  assert.equal(operations.portalHistory.foreignCustomerStatus, 403, 'The historical order ownership denial was not verified.');
  for (const field of ['boundedSummary', 'exactMicrosecondTies', 'customerReviewEvidenceRedacted']) assert.equal(operations.runHistory?.[field], true, 'The bounded run-history proof is incomplete.');
  assert.equal(operations.runHistory.foreignCustomerStatus, 403, 'The run-history ownership denial was not verified.');
  assert.equal(operations.syntheticCampaign?.acceptedFakeReceipts, 3, 'The synthetic campaign proof is missing.');
  assert.equal(operations.syntheticCampaign.exactLaunchAndTickReplay, true, 'The campaign replay proof is missing.');
  assert.equal(operations.syntheticCampaign.operatorLaunchStatus, 403, 'The campaign approval denial was not verified.');
  assert.equal(operations.syntheticCampaign.unstartedCancellation, true, 'The campaign cancellation proof is missing.');
  assert.equal(operations.syntheticCampaign.liveDelivery, false, 'The synthetic rehearsal must not claim live delivery.');
  assert.equal(operations.recoveryWorkflow?.status, 'PASS_RECOVERY_WORKFLOW_HTTP', 'The recovery workflow proof is missing.');
  for (const field of ['executionDisabled', 'privacyRedacted', 'readsDoNotMutate']) assert.equal(operations.recoveryWorkflow[field], true, 'Recovery workflow historical-read proof is incomplete.');
  assert.equal(operations.recoveryWorkflow.providerSend, false, 'The recovery workflow rehearsal must not send to a provider.');
  assert.equal(operations.recoveryWorkflow.ownership?.customerStatus, 403, 'Recovery workflow staff privacy was not verified.');
  assert.equal(operations.recoveryWorkflow.ownership?.foreignJobStatus, 404, 'Recovery workflow job binding was not verified.');
  assert.equal(operations.recoveryWorkflow.ownership?.foreignTenantDenied, true, 'Recovery workflow tenant binding was not verified.');
  assert.equal(operations.analytics?.status, 'PASS_SKINCARE_ANALYTICS_HTTP', 'The bounded analytics proof is missing.');
  for (const field of ['totalsIndependentOfPage', 'sevenUtcDays', 'receiptTraversal', 'privacyRedacted', 'readsDoNotMutate']) assert.equal(operations.analytics[field], true, 'The bounded analytics proof is incomplete.');
  assert.equal(operations.analytics.simulatedPurchases, 3, 'The analytics proof requires governed simulated checkout receipts.');
  assert.equal(operations.analytics.realMoney, false, 'The analytics rehearsal must keep commerce simulated.');
  assert.equal(operations.analytics.providerSend, false, 'The analytics rehearsal must not send to a provider.');
  assert.equal(operations.analytics.ownership?.customerStatus, 403, 'Analytics staff privacy was not verified.');
  assert.equal(operations.promotionOverview?.status, 'PASS_BOUNDED_PROMOTION_OVERVIEW_HTTP', 'The bounded promotion overview proof is missing.');
  for (const field of ['boundedPreviews', 'noOutcomeHistory', 'readsDoNotMutate']) assert.equal(operations.promotionOverview[field], true, 'The bounded promotion overview proof is incomplete.');
  assert.equal(operations.promotionOverview.ownership?.customerStatus, 403, 'Promotion overview staff privacy was not verified.');
  assert.equal(operations.playbookRollout?.status, 'PASS_PLAYBOOK_ROLLOUT_HTTP', 'The playbook rollout proof is missing.');
  for (const field of ['stagedDoesNotExecute', 'pausedDoesNotExecute', 'explicitActivation', 'exactCommandReplay', 'staleVersionAndDigestDenied', 'singleActiveVersion', 'explicitRollback', 'pauseHasNoFallback', 'exactReuseProvenance', 'actionReceiptCoherence', 'conflictSnapshotsUnchanged', 'boundedRollbackTargets', 'canonicalStoreFulfillment', 'boundedAudit', 'privacyRedacted']) assert.equal(operations.playbookRollout[field], true, 'The playbook rollout proof is incomplete.');
  assert.equal(operations.playbookRollout.realMoney, false, 'The rollout rehearsal must keep commerce simulated.');
  assert.equal(operations.playbookRollout.providerSend, false, 'The rollout rehearsal must not send to a provider.');
  assert.equal(operations.playbookRollout.ownership?.operatorMutationStatus, 403, 'Rollout Manager authority was not verified.');
  assert.equal(operations.playbookRollout.ownership?.customerReadStatus, 403, 'Rollout staff privacy was not verified.');
  assert.equal(operations.catalogSearch?.status, 'PASS_CATALOG_SEARCH_HTTP', 'The bounded catalog MCP proof is missing.');
  for (const field of ['emptyQueryExactTotal', 'stableNameIdOrdering', 'literalPercent', 'literalUnderscore', 'javascriptWhitespaceNormalization', 'unauthorizedRequestRejected', 'crossOriginRejected', 'readTelemetryRecorded', 'commerceUnchanged']) assert.equal(operations.catalogSearch[field], true, 'The bounded catalog MCP proof is incomplete.');
  assert.equal(operations.sourcePages?.status, 'PASS_SOURCE_PAGES_HTTP', 'The bounded source-pages HTTP proof is missing.');
  for (const field of ['boundedCatalogPages', 'boundedStockPages', 'exactFilteredCounts', 'stableNameIdOrdering', 'literalPercent', 'literalUnderscore', 'locationFilters', 'outOfStockFilter', 'cursorScoped', 'metadataAndReceiptsPreserved', 'catalogRevisionZeroPreserved', 'stockUnmappedExcluded', 'templateMetadata', 'privacyRedacted', 'noStore', 'readsDoNotMutate']) assert.equal(operations.sourcePages[field], true, 'The bounded source-pages proof is incomplete.');
  assert(operations.sourcePages.totalCatalogRows >= 1003 && operations.sourcePages.totalStockRows >= 1000, 'The source-pages proof did not exercise its large fixture.');
  assert.equal(operations.sourcePages.ownership?.customerCatalogStatus, 403, 'Source catalog page customer privacy was not verified.');
  assert.equal(operations.sourcePages.ownership?.customerStockStatus, 403, 'Source stock page customer privacy was not verified.');
  assert.equal(operations.integrationSetup?.status, 'PASS_INTEGRATION_SETUP_HTTP', 'The integration configuration proof is missing.');
  for (const field of ['staffRead', 'managerOnlyEndpointTemplates', 'exactCapabilities', 'configurationOnly', 'providerCapabilityNotChecked', 'smsDisabled', 'refreshReadOnly', 'credentialsRedacted', 'persistedStateUnchanged']) assert.equal(operations.integrationSetup[field], true, 'The integration configuration proof is incomplete.');
  assert.equal(operations.integrationSetup.customerStatus, 403, 'Integration setup staff privacy was not verified.');
  assert.equal(operations.smsControls?.status, 'PASS_SMS_CONTROLS_HTTP', 'The customer SMS controls proof is missing.');
  for (const field of ['maskedContact', 'grantPersisted', 'grantReplay', 'ownerReceipt', 'revokePersisted', 'revokeReplay', 'unsentSuppressed', 'privacyRedacted', 'readsDoNotMutate']) assert.equal(operations.smsControls[field], true, 'The customer SMS controls proof is incomplete.');
  assert.equal(operations.smsControls.providerSend, false, 'The SMS controls rehearsal must not send to a provider.');
  assert.equal(operations.smsControls.realTwilio, false, 'The SMS controls rehearsal must identify its synthetic Twilio configuration.');
  assert.equal(operations.smsControls.ownership?.foreignCustomerGrantStatus, 403, 'SMS foreign-customer grant denial was not verified.');
  assert([403, 404].includes(operations.smsControls.ownership?.foreignCustomerReceiptStatus), 'SMS foreign-customer receipt denial was not verified.');
  assert.equal(operations.smsControls.ownership?.staffPreferencesStatus, 403, 'SMS staff preferences denial was not verified.');
  assert([403, 404].includes(operations.smsControls.ownership?.staffReceiptStatus), 'SMS staff receipt denial was not verified.');
  assert.equal(operations.teamAccess?.status, 'PASS_TEAM_ACCESS_HTTP', 'The team access HTTP proof is missing.');
  for (const field of ['hostedMode', 'managerOnly', 'sameOrigin', 'exactVersion', 'exactReplay', 'conflictingReplayDenied', 'selfDisableDenied', 'authUserIdsRedacted', 'nextAuthorizationDenied']) assert.equal(operations.teamAccess[field], true, 'The team access proof is incomplete.');
  assert.equal(operations.teamAccess.realSupabaseAuth, false, 'The team rehearsal must identify its fake Auth provider.');
  assert.equal(operations.teamAccess.providerSessionsDeleted, false, 'Workspace offboarding must not claim global provider logout.');
  assert.equal(operations.commerceUnchanged, true, 'Case work unexpectedly changed commercial state.');
  const workingTreeClean = git(['status', '--porcelain']).length === 0;
  return { schemaVersion: 1, createdAt: new Date().toISOString(), commit,
    workingTreeClean, releasable: workingTreeClean, node: process.version, buildId, sourceEvidence,
    integrationDatabaseImage: process.env.AMBASSADORS_TEST_POSTGRES_IMAGE ?? null,
    lockfileSha256: sha256(read('package-lock.json')), migrationVersion: migrations.at(-1).name.split('_')[0],
    migrations, tests, http: { reportSha256: sha256(httpContent), postgresVersion: http.postgresVersion, postgrestVersion: http.postgrest, restartAndRestoreVerified: true }, ciRunUrl: process.env.GITHUB_ACTIONS === 'true'
      ? `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = createReleaseManifest(process.cwd());
  mkdirSync('output/release', { recursive: true });
  writeFileSync('output/release/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Release evidence saved: ${manifest.commit}; releasable=${manifest.releasable}.`);
  if (!manifest.releasable) process.exitCode = 1;
}
