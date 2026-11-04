import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createReleaseManifest } from '../../scripts/release-manifest.mjs';
import { readSourceEvidence, stampTestReport } from '../../scripts/source-evidence.mjs';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ambassadors-release-')); directories.push(root);
  for (const path of ['output/release', 'supabase/migrations', '.next']) mkdirSync(join(root, path), { recursive: true });
  const write = (path: string, content: string) => writeFileSync(join(root, path), content);
  write('.gitignore', '.next/\noutput/\n'); write('package-lock.json', '{}'); write('.next/BUILD_ID', 'fixture-build');
  write('supabase/migrations/20261103000000_fixture.sql', 'select 1;');
  const report = { success: true, numFailedTests: 0, numPassedTests: 3, numPendingTests: 0, numTodoTests: 0 };
  write('output/release/unit-tests.json', JSON.stringify({ ...report, numPendingTests: 2 }));
  write('output/release/integration-tests.json', JSON.stringify(report));
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git(['init', '--quiet']); git(['add', '.']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture']);
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const evidence = readSourceEvidence(root);
  stampTestReport(root, 'output/release/unit-tests.json', evidence);
  stampTestReport(root, 'output/release/integration-tests.json', evidence);
  write('.next/ambassadors-source.json', JSON.stringify({ ...evidence, buildId: 'fixture-build' }));
  const http = { status: 'PASS_PROVIDER_FREE_HTTP_REHEARSAL', sourceCommit: commit, sourceEvidence: evidence, buildId: 'fixture-build', postgresVersion: '17.10', postgrest: 'PostgREST 16.5', recoveryDrill: { apiRecovered: true, fixtureCountsAndReceiptPreserved: true },
    operations: { sourcePages: { status: 'PASS_SOURCE_PAGES_HTTP', boundedCatalogPages: true, boundedStockPages: true, exactFilteredCounts: true, stableNameIdOrdering: true, literalPercent: true, literalUnderscore: true, locationFilters: true, outOfStockFilter: true, cursorScoped: true, metadataAndReceiptsPreserved: true, catalogRevisionZeroPreserved: true, stockUnmappedExcluded: true, templateMetadata: true, privacyRedacted: true, noStore: true, readsDoNotMutate: true, totalCatalogRows: 1003, totalStockRows: 1005, ownership: { customerCatalogStatus: 403, customerStockStatus: 403 } }, teamAccess: { status: 'PASS_TEAM_ACCESS_HTTP', hostedMode: true, managerOnly: true, sameOrigin: true, exactVersion: true, exactReplay: true, conflictingReplayDenied: true, selfDisableDenied: true, authUserIdsRedacted: true, nextAuthorizationDenied: true, realSupabaseAuth: false, providerSessionsDeleted: false }, catalogSearch: { status: 'PASS_CATALOG_SEARCH_HTTP', emptyQueryExactTotal: true, stableNameIdOrdering: true, literalPercent: true, literalUnderscore: true, javascriptWhitespaceNormalization: true, unauthorizedRequestRejected: true, crossOriginRejected: true, readTelemetryRecorded: true, commerceUnchanged: true }, integrationSetup: { status: 'PASS_INTEGRATION_SETUP_HTTP', staffRead: true, managerOnlyEndpointTemplates: true, exactCapabilities: true, configurationOnly: true, providerCapabilityNotChecked: true, smsDisabled: true, refreshReadOnly: true, credentialsRedacted: true, persistedStateUnchanged: true, customerStatus: 403 }, smsControls: { status: 'PASS_SMS_CONTROLS_HTTP', configuration: 'server_configured', maskedContact: true, grantPersisted: true, grantReplay: true, ownerReceipt: true, revokePersisted: true, revokeReplay: true, unsentSuppressed: true, privacyRedacted: true, readsDoNotMutate: true, providerSend: false, realTwilio: false, ownership: { foreignCustomerGrantStatus: 403, foreignCustomerReceiptStatus: 404, staffPreferencesStatus: 403, staffReceiptStatus: 404 } }, playbookRollout: { status: 'PASS_PLAYBOOK_ROLLOUT_HTTP', stagedDoesNotExecute: true, pausedDoesNotExecute: true, explicitActivation: true, exactCommandReplay: true, staleVersionAndDigestDenied: true, singleActiveVersion: true, explicitRollback: true, pauseHasNoFallback: true, exactReuseProvenance: true, actionReceiptCoherence: true, conflictSnapshotsUnchanged: true, boundedRollbackTargets: true, canonicalStoreFulfillment: true, boundedAudit: true, privacyRedacted: true, realMoney: false, providerSend: false, ownership: { operatorMutationStatus: 403, customerReadStatus: 403 } }, promotionOverview: { status: 'PASS_BOUNDED_PROMOTION_OVERVIEW_HTTP', boundedPreviews: true, noOutcomeHistory: true, readsDoNotMutate: true, ownership: { customerStatus: 403 } }, analytics: { status: 'PASS_SKINCARE_ANALYTICS_HTTP', simulatedPurchases: 3, realMoney: false, providerSend: false, totalsIndependentOfPage: true, sevenUtcDays: true, receiptTraversal: true, privacyRedacted: true, readsDoNotMutate: true, ownership: { customerStatus: 403 } }, recoveryWorkflow: { status: 'PASS_RECOVERY_WORKFLOW_HTTP', executionDisabled: true, privacyRedacted: true, readsDoNotMutate: true, providerSend: false, ownership: { customerStatus: 403, foreignJobStatus: 404, foreignTenantDenied: true } }, triageQueue: { persistedFilters: true, auditNotesExcluded: true, customerStatus: 403 }, portalHistory: { traversedOrders: 2, exactOrderAndNoDuplicates: true, foreignCustomerStatus: 403 }, simulatedPurchaseRace: { attempts: 10, distinctRuns: 1, distinctOrders: 1, distinctCases: 1, foreignCustomerStatus: 403 }, caseWork: { claimPersisted: true, handoffPersisted: true, triagePersisted: true, exactReceiptReplay: true, staleVersionStatus: 409, customerAuditStatus: 403 }, runHistory: { boundedSummary: true, exactMicrosecondTies: true, customerReviewEvidenceRedacted: true, foreignCustomerStatus: 403 }, syntheticCampaign: { acceptedFakeReceipts: 3, exactLaunchAndTickReplay: true, operatorLaunchStatus: 403, unstartedCancellation: true, liveDelivery: false }, commerceUnchanged: true } };
  write('output/release/roadmap-http-rehearsal.json', JSON.stringify(http));
  return { root, write, report: { ...report, ambassadorsEvidence: evidence }, http };
}

it('binds passing reports, migration hashes and production build to the exact clean commit, retaining optional skips', () => {
  const f = fixture(); const manifest = createReleaseManifest(f.root);
  expect(manifest).toMatchObject({ releasable: true, workingTreeClean: true, buildId: 'fixture-build', migrationVersion: '20261103000000',
    tests: { unit: { passed: 3, skipped: 2 }, integration: { passed: 3, skipped: 0 } } });
  expect(manifest.commit).toMatch(/^[a-f0-9]{40}$/); expect(manifest.migrations[0].sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(manifest.http).toMatchObject({ restartAndRestoreVerified: true, postgresVersion: '17.10' });
  expect(manifest.http.reportSha256).toMatch(/^[a-f0-9]{64}$/);
  f.write('untracked-source.ts', 'export const changed = true;');
  expect(createReleaseManifest(f.root).releasable).toBe(false);
});

it.each([{ sourceCommit: '0'.repeat(40) }, { buildId: 'stale-build' }, { recoveryDrill: { apiRecovered: false, fixtureCountsAndReceiptPreserved: true } }, { status: 'FAILED' }, { operations: undefined }])('rejects stale or incomplete HTTP recovery evidence: %o', change => {
  const f = fixture(); f.write('output/release/roadmap-http-rehearsal.json', JSON.stringify({ ...f.http, ...change }));
  expect(() => createReleaseManifest(f.root)).toThrow();
});

it.each(['triageQueue', 'portalHistory', 'recoveryWorkflow', 'analytics', 'promotionOverview', 'playbookRollout', 'catalogSearch', 'sourcePages', 'integrationSetup', 'smsControls', 'teamAccess'] as const)('requires the %s HTTP proof', field => {
  const f = fixture();
  f.write('output/release/roadmap-http-rehearsal.json', JSON.stringify({ ...f.http, operations: { ...f.http.operations, [field]: undefined } }));
  expect(() => createReleaseManifest(f.root)).toThrow();
});

it.each([{ providerSend: true }, { realMoney: true }, { simulatedPurchases: 0 }, { readsDoNotMutate: false }, { totalsIndependentOfPage: false }])('rejects incomplete or unsafe analytics evidence: %o', change => {
  const f = fixture();
  f.write('output/release/roadmap-http-rehearsal.json', JSON.stringify({ ...f.http, operations: { ...f.http.operations, analytics: { ...f.http.operations.analytics, ...change } } }));
  expect(() => createReleaseManifest(f.root)).toThrow();
});

it.each([{ nextAuthorizationDenied: false }, { exactReplay: false }, { realSupabaseAuth: true }, { providerSessionsDeleted: true }])('rejects incomplete or overstated offboarding evidence: %o', change => {
  const f = fixture();
  f.write('output/release/roadmap-http-rehearsal.json', JSON.stringify({ ...f.http, operations: { ...f.http.operations, teamAccess: { ...f.http.operations.teamAccess, ...change } } }));
  expect(() => createReleaseManifest(f.root)).toThrow();
});

it.each([{ numPendingTests: 1 }, { numFailedTests: 1 }, { success: false }, { numPassedTests: 0 }])('rejects incomplete required integration evidence: %o', change => {
  const f = fixture(); f.write('output/release/integration-tests.json', JSON.stringify({ ...f.report, ...change }));
  expect(() => createReleaseManifest(f.root)).toThrow();
});

it.each(['unit', 'integration'])('rejects a %s report from a different source commit', name => {
  const f = fixture();
  f.write(`output/release/${name}-tests.json`, JSON.stringify({ ...f.report, ambassadorsEvidence: { ...f.report.ambassadorsEvidence, sourceCommit: '0'.repeat(40) } }));
  expect(() => createReleaseManifest(f.root)).toThrow();
});

it('rejects source files changed after the build and tests were recorded', () => {
  const f = fixture();
  f.write('package-lock.json', '{"changed":true}');
  expect(() => createReleaseManifest(f.root)).toThrow();
});
