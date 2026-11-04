import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { userInfo } from 'node:os';
import { assertSourceEvidence, readSourceEvidence, stampTestReport } from './source-evidence.mjs';
import './check-runtime.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

// These suites create and remove their own allowlisted databases. They never use
// a hosted URL or the retained demo databases, and all providers are mocked.
const suites = [
  ['hosted-compatibility-migrations', 'AMBASSADORS_HOSTED_COMPATIBILITY_MIGRATIONS_EVALUATION'],
  ['hosted-compatibility-scheduler', 'AMBASSADORS_HOSTED_COMPATIBILITY_SCHEDULER_EVALUATION'],
  ['hosted-http-scheduler', 'AMBASSADORS_HOSTED_HTTP_SCHEDULER_EVALUATION'],
  ['hosted-telegram-sql', 'AMBASSADORS_HOSTED_TELEGRAM_SQL_EVALUATION'],
  ['relationship-agent-evaluation', 'AMBASSADORS_RELATIONSHIP_EVALUATION'],
  ['relationship-planner-evaluation', 'AMBASSADORS_RELATIONSHIP_PLANNER_EVALUATION'],
  ['relationship-knowledge-evaluation', 'AMBASSADORS_RELATIONSHIP_KNOWLEDGE_EVALUATION'],
  ['relationship-execution-evaluation', 'AMBASSADORS_RELATIONSHIP_EXECUTION_EVALUATION'],
  ['sms-managed-migration', 'AMBASSADORS_SMS_MANAGED_MIGRATION_EVALUATION'],
  ['sms-enqueue-replay-sql', 'AMBASSADORS_SMS_ENQUEUE_REPLAY_SQL'],
  ['sms-worker-sql', 'AMBASSADORS_SMS_WORKER_SQL'],
  ['customer-sms-controls-sql', 'AMBASSADORS_SMS_CONTROLS_SQL'],
  ['case-work-sql', 'AMBASSADORS_CASE_WORK_EVALUATION'],
  ['case-triage-sql', 'AMBASSADORS_CASE_TRIAGE_EVALUATION'],
  ['portal-order-history-page-sql', 'AMBASSADORS_PORTAL_ORDER_HISTORY_PAGE_SQL'],
  ['recovery-workflow-sql', 'AMBASSADORS_RECOVERY_WORKFLOW_SQL'],
  ['customer-page-sql', 'AMBASSADORS_CUSTOMER_PAGE_EVALUATION'],
  ['catalog-search-sql', 'AMBASSADORS_CATALOG_SEARCH_SQL'],
  ['skincare-analytics-sql', 'AMBASSADORS_SKINCARE_ANALYTICS_SQL'],
  ['playbook-rollout-sql', 'AMBASSADORS_PLAYBOOK_ROLLOUT_SQL'],
  ['team-access-sql', 'AMBASSADORS_TEAM_ACCESS_SQL'],
  ['source-pages-sql', 'AMBASSADORS_SOURCE_PAGES_SQL'],
  ['skincare-audience-sql', 'AMBASSADORS_SKINCARE_AUDIENCE_SQL'],
  ['campaign-batches-sql', 'AMBASSADORS_CAMPAIGN_BATCH_EVALUATION'],
];
const env = { PATH: process.env.PATH, NODE_ENV: 'test',
  PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username,
  PGDATABASE: 'postgres', PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable',
  ...Object.fromEntries(suites.map(([, flag]) => [flag, 'true'])) };
const ready = execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-c',
  "select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329 and (select count(*)=3 from pg_roles where rolname in ('anon','authenticated','service_role'));"],
{ env, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
assert.equal(ready, 't', 'Integration gate requires isolated loopback PostgreSQL:54329 and anon/authenticated/service_role fixture roles.');
mkdirSync(join(projectRoot, 'output/release'), { recursive: true });
const sourceEvidence = readSourceEvidence(projectRoot);
execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run',
  ...suites.map(([name]) => `tests/server/${name}.test.ts`), '--no-file-parallelism',
  '--reporter=default', '--reporter=json', '--outputFile=output/release/integration-tests.json'],
{ cwd: projectRoot, env, stdio: 'inherit', timeout: 1200000 });
assertSourceEvidence(projectRoot, sourceEvidence);
stampTestReport(projectRoot, 'output/release/integration-tests.json', sourceEvidence);
