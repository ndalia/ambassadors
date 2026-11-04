import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { userInfo } from 'node:os';

// Local mock identities only; this boot path never connects to a hosted database.
const root = fileURLToPath(new URL('../', import.meta.url));
if (existsSync(`${root}/.env.local`)) process.loadEnvFile(`${root}/.env.local`);
const args = process.argv.slice(2);
const scenarioArgs = args.filter(arg => arg.startsWith('--scenario='));
const scenario = scenarioArgs[0]?.slice('--scenario='.length) || 'apparel';
const production = args.includes('--production');
const nextDistDir = scenario === 'skincare' ? (production ? '.next-skincare-build' : '.next-skincare') : '.next';
const database = scenario === 'skincare' ? 'ambassadors_skincare_demo' : 'ambassadors_demo_20261028';
const pgPort = process.env.AMBASSADORS_LOCAL_PGPORT || '54329';
const port = process.env.AMBASSADORS_LOCAL_PORT || (scenario === 'skincare' ? '3016' : '3000');
const postgrestPort = process.env.AMBASSADORS_POSTGREST_PORT || (scenario === 'skincare' ? '55442' : '55432');
const proxyPort = process.env.AMBASSADORS_PROXY_PORT || (scenario === 'skincare' ? '55443' : '55433');
const localEnv = { ...process.env };
for (const key of Object.keys(localEnv)) if (key.startsWith('PG')) delete localEnv[key];
const pgEnv = { ...localEnv, PGHOST: '127.0.0.1', PGPORT: pgPort, PGUSER: userInfo().username, PGDATABASE: database, PGCONNECT_TIMEOUT: '5' };
const children = [];
let stopping = false;
let workflowWorkerRestartTimer;
let workflowWorkerRestartAttempt = 0;

function sql(input, target = database) {
  const result = spawnSync('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input, encoding: 'utf8', env: { ...pgEnv, PGDATABASE: target } });
  if (result.error || result.status !== 0) throw new Error(result.stderr?.trim() || 'Local PostgreSQL is unavailable. Start PostgreSQL and set AMBASSADORS_LOCAL_PGPORT if needed.');
  return result.stdout.trim();
}

function install(input) {
  // The scenario has a fixed isolated target; retain every installer guard.
  return sql(input.replaceAll("'ambassadors_demo_20261028'", `'${database}'`));
}

function stop() {
  stopping = true;
  if (workflowWorkerRestartTimer) clearTimeout(workflowWorkerRestartTimer);
  for (const child of children) child.kill('SIGTERM');
}

function launch(command, args, env, policy = {}) {
  const child = spawn(command, args, { cwd: root, env, stdio: 'inherit' });
  children.push(child);
  child.on('error', error => {
    if (policy.onError) policy.onError(error);
    else { console.error(error.message); stop(); process.exitCode = 1; }
  });
  child.on('exit', code => {
    if (policy.onExit) policy.onExit(code);
    else if (code && !process.exitCode) { process.exitCode = code; stop(); }
  });
  return child;
}

function restartWorkflowWorker(env) {
  if (stopping || workflowWorkerRestartTimer) return;
  const delay = Math.min(1_000 * (2 ** workflowWorkerRestartAttempt), 8_000);
  workflowWorkerRestartAttempt += 1;
  workflowWorkerRestartTimer = setTimeout(() => {
    workflowWorkerRestartTimer = undefined;
    if (!stopping) launchWorkflowWorker(env);
  }, delay);
}

function launchWorkflowWorker(env) {
  if (stopping) return;
  launch(process.execPath, ['scripts/workflow-worker.mjs'], env, {
    onError: error => { console.error(`Workflow worker unavailable: ${error.message}`); restartWorkflowWorker(env); },
    onExit: () => { restartWorkflowWorker(env); },
  });
}

async function discoverTelegramBot(env) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED !== 'true' || !token || !/^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(token)) return null;
  const tokenBotId = token.slice(0, token.indexOf(':'));
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5_000),
    });
    const payload = await response.json();
    const id = payload?.result?.id;
    const username = payload?.result?.username;
    if (!response.ok || payload?.ok !== true || !Number.isSafeInteger(id) || String(id) !== tokenBotId
      || typeof username !== 'string' || !/^[A-Za-z0-9_]{5,32}$/.test(username)) {
      throw new Error('invalid Telegram bot identity');
    }
    return { username, botId: String(id) };
  } catch {
    throw new Error('Telegram bot identity verification failed; check the local bot token and network.');
  }
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 80; attempt++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Local service did not become ready: ${url}`);
}

try {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Use Node.js 24: PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo');
  if (args.some(arg => !['--reset', '--reset-only', '--production', '--scenario=apparel', '--scenario=skincare'].includes(arg)) || scenarioArgs.length > 1)
    throw new Error('Usage: node scripts/start-local-demo.mjs [--scenario=apparel|skincare] [--production] [--reset | --reset-only]');
  if (![pgPort, port, postgrestPort, proxyPort].every(value => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535)) throw new Error('Local ports must be numeric and between 1 and 65535.');
  if (new Set([Number(port), Number(postgrestPort), Number(proxyPort)]).size !== 3) throw new Error('App, PostgREST and proxy ports must be different.');
  if (production && !args.includes('--reset-only') && !existsSync(`${root}/${nextDistDir}/BUILD_ID`))
    throw new Error(`Production build is missing. Run AMBASSADORS_NEXT_DIST_DIR=${nextDistDir} npm run build first.`);
  const postgrest = process.env.AMBASSADORS_POSTGREST_BIN || (existsSync('/private/tmp/ambassadors-postgrest/postgrest') ? '/private/tmp/ambassadors-postgrest/postgrest' : 'postgrest');
  if (spawnSync(postgrest, ['--version'], { stdio: 'ignore' }).status !== 0) throw new Error('Install PostgREST or set AMBASSADORS_POSTGREST_BIN to its executable.');
  const exists = sql(`select exists(select 1 from pg_database where datname='${database}');`, 'postgres') === 't';
  if (!exists) sql(`create database ${database};`, 'postgres');
  const bootstrapped = sql("select to_regclass('ambassadors_local_boot.migrations') is not null;") === 't';
  const migrations = readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort();
  if (!bootstrapped) {
    if (sql("select count(*) from pg_tables where schemaname='public';") !== '0') throw new Error('Refusing to initialize an existing database without the local demo marker.');
    const roles = `do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
      if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
    end $$;`;
    // These two tables satisfy migration foreign keys, not hosted Supabase Auth.
    const fixture = 'create schema auth; create table auth.users(id uuid primary key); create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id));';
    sql(`begin; ${roles} ${fixture}\n${migrations.map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n')}\ncreate schema ambassadors_local_boot; create table ambassadors_local_boot.migrations(name text primary key); ${migrations.map(name => `insert into ambassadors_local_boot.migrations values('${name}');`).join('\n')}\ncommit;`);
    sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
    console.log('Initialized isolated local demo database.');
  } else {
    const applied = new Set(JSON.parse(sql("select coalesce(jsonb_agg(name),'[]'::jsonb) from ambassadors_local_boot.migrations;")));
    if ([...applied].some(name => !migrations.includes(name))) throw new Error('The local database includes migrations missing from this checkout; use its matching source revision.');
    for (const name of migrations.filter(name => !applied.has(name))) {
      if (!/^[0-9]+_[a-z0-9_]+\.sql$/.test(name)) throw new Error('The local migration filename is invalid.');
      sql(`begin;\n${readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')}\ninsert into ambassadors_local_boot.migrations(name) values('${name}');\ncommit;`);
      console.log(`Applied pending isolated local migration: ${name}`);
    }
  }
  install(readFileSync(`${root}/scripts/local-customer-context.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-recommendation-feedback.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-zapier-customer-updates.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-zapier-catalog-updates.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-zapier-stock-adjustments.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-stock-ingress-diagnostics.sql`, 'utf8'));
  const zapierCustomerUpdatesEnabled = localEnv.AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED === 'true'
    && typeof localEnv.AMBASSADORS_ZAPIER_TOKEN === 'string' && localEnv.AMBASSADORS_ZAPIER_TOKEN.length >= 32
    && localEnv.AMBASSADORS_ZAPIER_TOKEN.trim() === localEnv.AMBASSADORS_ZAPIER_TOKEN;
  const zapierOrderEventsEnabled = localEnv.AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED === 'true'
    && typeof localEnv.AMBASSADORS_ZAPIER_TOKEN === 'string' && localEnv.AMBASSADORS_ZAPIER_TOKEN.length >= 32
    && localEnv.AMBASSADORS_ZAPIER_TOKEN.trim() === localEnv.AMBASSADORS_ZAPIER_TOKEN;
  const zapierShipmentDelaysEnabled = localEnv.AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED === 'true'
    && typeof localEnv.AMBASSADORS_ZAPIER_TOKEN === 'string' && localEnv.AMBASSADORS_ZAPIER_TOKEN.length >= 32
    && localEnv.AMBASSADORS_ZAPIER_TOKEN.trim() === localEnv.AMBASSADORS_ZAPIER_TOKEN;
  const zapierCatalogUpdatesEnabled = localEnv.AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED === 'true'
    && typeof localEnv.AMBASSADORS_ZAPIER_TOKEN === 'string' && localEnv.AMBASSADORS_ZAPIER_TOKEN.length >= 32
    && localEnv.AMBASSADORS_ZAPIER_TOKEN.trim() === localEnv.AMBASSADORS_ZAPIER_TOKEN;
  const zapierStockAdjustmentsEnabled = localEnv.AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED === 'true'
    && typeof localEnv.AMBASSADORS_ZAPIER_TOKEN === 'string' && localEnv.AMBASSADORS_ZAPIER_TOKEN.length >= 32
    && localEnv.AMBASSADORS_ZAPIER_TOKEN.trim() === localEnv.AMBASSADORS_ZAPIER_TOKEN;
  install(readFileSync(`${root}/scripts/local-staff-agent.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-telegram-contacts.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-workflows.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-task-reasoning.sql`, 'utf8'));
  const configuredChat = /^[1-9][0-9]{0,19}$/.test(localEnv.TELEGRAM_CHAT_ID ?? '') ? localEnv.TELEGRAM_CHAT_ID : null;
  const configuredToken = localEnv.TELEGRAM_BOT_TOKEN?.trim();
  const configuredTokenValid = Boolean(configuredToken && /^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(configuredToken));
  const configuredBotDigest = configuredTokenValid ? createHash('sha256').update(configuredToken).digest('hex') : null;
  // These private Telegram tables are installed even when polling is disabled because durable job functions reference them.
  install(readFileSync(`${root}/scripts/local-outreach-telegram.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-telegram-shopping.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-telegram-preferences.sql`, 'utf8'));
  const relationshipPlannerEnabled = localEnv.AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED === 'true' && Boolean(localEnv.OPENAI_API_KEY?.trim());
  const relationshipExecutionEnabled = localEnv.AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED === 'true';
  const relationshipAgentEnabled = localEnv.AMBASSADORS_RELATIONSHIP_AGENT_ENABLED === 'true';
  const durableWorkflowsEnabled = localEnv.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED?.trim().toLowerCase() !== 'false';
  const recoveryOffersEnabled = localEnv.AMBASSADORS_RECOVERY_OFFERS_ENABLED?.trim().toLowerCase() !== 'false';
  install(composeLocalCheckoutInstall(root));
  install(readFileSync(`${root}/scripts/local-portal-order-history.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-workflow-jobs.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-telegram-feedback.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-customer-replies.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-reply-context.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-zapier-order-events.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-recommendation-preview.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-customer-experiences.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-queued-campaigns.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-automation-reviews.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-fulfillment-approvals.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-relationship-outcomes.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-workflow-proposal-decisions.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-workflow-proposal-activations.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-worker-health.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-relationship-objectives.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-relationship-planning.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-relationship-knowledge.sql`, 'utf8'));
  install(readFileSync(`${root}/scripts/local-relationship-execution.sql`, 'utf8'));
  // Rollout selection is the final local override: it must follow every
  // relationship evidence reader and the checkout composer.
  install(readFileSync(`${root}/scripts/local-playbook-rollout.sql`, 'utf8'));
  sql(`select public.ambassadors_relationship_planner_configure(${relationshipPlannerEnabled});`);
  const customerRepliesEnabled = localEnv.AMBASSADORS_CUSTOMER_REPLIES_ENABLED?.trim().toLowerCase() !== 'false';
  const operatorRepliesEnabled = customerRepliesEnabled && durableWorkflowsEnabled && localEnv.AMBASSADORS_LOCAL_TELEGRAM_ENABLED === 'true'
    && localEnv.AMBASSADORS_OPERATOR_REPLIES_ENABLED?.trim().toLowerCase() !== 'false';
  sql(`update ambassadors_local_workflow_jobs.config set enabled=${durableWorkflowsEnabled ? 'true' : 'false'},bot_digest=${configuredBotDigest ? `'${configuredBotDigest}'` : 'null'} where id=true;`);
  if (scenario === 'skincare') {
    install(readFileSync(`${root}/scripts/local-skincare.sql`, 'utf8'));
    sql('create table if not exists ambassadors_local_boot.scenario(id boolean primary key default true check(id), name text not null);');
    const savedScenario = sql('select name from ambassadors_local_boot.scenario where id=true;');
    if (savedScenario && savedScenario !== 'skincare') throw new Error('Refusing to replace another local scenario.');
    if (!savedScenario || args.includes('--reset') || args.includes('--reset-only')) {
      if (sql("select count(*) from public.organizations where id<>'northline' or name not in ('Northline Apparel (Demo)','Dew Edit (Fictional Demo)');") !== '0') throw new Error('Refusing to reset an unrelated skincare tenant.');
      sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
      sql(readFileSync(`${root}/scripts/seed-skincare.sql`, 'utf8'));
      sql("insert into ambassadors_local_boot.scenario(id,name) values(true,'skincare') on conflict(id) do nothing;");
      console.log('Dew Edit skincare scenario is ready in its isolated database.');
    }
  } else if (args.includes('--reset') || args.includes('--reset-only')) {
    const reset = spawnSync(process.execPath, ['scripts/reset-demo.mjs', '--confirm-demo-reset'], { cwd: root, env: { ...localEnv, AMBASSADORS_DEMO_DATABASE_URL: `postgresql://${encodeURIComponent(pgEnv.PGUSER)}@127.0.0.1:${pgPort}/${database}` }, stdio: 'inherit' });
    if (reset.status !== 0) throw new Error('Local demo reset failed.');
  }
  if (configuredChat && configuredBotDigest) {
    sql(`select public.ambassadors_local_telegram_contact_seed_demo('northline','${configuredBotDigest}','${configuredChat}');`);
  }
  if (!args.includes('--reset-only')) {
    const telegramBot = await discoverTelegramBot(localEnv);
    const secret = randomBytes(48).toString('base64url');
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ role: 'service_role', exp: Math.floor(Date.now() / 1000) + 86400 })).toString('base64url');
    const unsigned = `${header}.${payload}`;
    const serviceToken = `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
    const env = { ...localEnv, AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_CONTEXT_LAYER_ENABLED: 'true', AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED: String(zapierCustomerUpdatesEnabled), AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED: String(zapierOrderEventsEnabled), AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED: String(zapierShipmentDelaysEnabled), AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED: String(zapierCatalogUpdatesEnabled), AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED: String(zapierStockAdjustmentsEnabled), AMBASSADORS_DURABLE_WORKFLOWS_ENABLED: String(durableWorkflowsEnabled), AMBASSADORS_RELATIONSHIP_AGENT_ENABLED: String(relationshipAgentEnabled), AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED: String(relationshipExecutionEnabled), AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED: String(relationshipPlannerEnabled), AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN: randomBytes(48).toString('hex'), AMBASSADORS_RECOVERY_OFFERS_ENABLED: String(recoveryOffersEnabled), AMBASSADORS_CUSTOMER_REPLIES_ENABLED: String(customerRepliesEnabled), AMBASSADORS_OPERATOR_REPLIES_ENABLED: String(operatorRepliesEnabled), AMBASSADORS_APP_ORIGIN: `http://127.0.0.1:${port}`, AMBASSADORS_SESSION_SECRET: randomBytes(48).toString('hex'), SUPABASE_URL: `http://127.0.0.1:${proxyPort}`, SUPABASE_SERVICE_ROLE_KEY: serviceToken, AMBASSADORS_AGENT_TOKEN: randomBytes(48).toString('hex'), AMBASSADORS_AGENT_CUSTOMER_ID: 'maya', AMBASSADORS_AGENT_EXPIRES_AT: new Date(Date.now() + 86400000).toISOString(), AMBASSADORS_AGENT_ALLOW_PURCHASES: 'false', AMBASSADORS_POSTGREST_PORT: postgrestPort, AMBASSADORS_PROXY_PORT: proxyPort, AMBASSADORS_DEMO_SCENARIO: scenario, AMBASSADORS_NEXT_DIST_DIR: nextDistDir, AMBASSADORS_TELEGRAM_WORKER_TOKEN: randomBytes(48).toString('hex'), AMBASSADORS_WORKFLOW_WORKER_TOKEN: randomBytes(48).toString('hex') };
    delete env.TELEGRAM_BOT_USERNAME;
    delete env.TELEGRAM_BOT_ID;
    if (telegramBot) Object.assign(env, { TELEGRAM_BOT_USERNAME: telegramBot.username, TELEGRAM_BOT_ID: telegramBot.botId });
    launch(postgrest, [], { ...env, PGRST_DB_URI: `postgresql://${encodeURIComponent(pgEnv.PGUSER)}@127.0.0.1:${pgPort}/${database}`, PGRST_DB_SCHEMAS: 'public', PGRST_JWT_SECRET: secret, PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: postgrestPort, PGRST_DB_POOL: '5' });
    launch(process.execPath, ['scripts/local-postgrest-proxy.mjs'], env);
    // PostgREST needs an authenticated check because no anonymous role is enabled.
    for (let attempt = 0; attempt < 80; attempt++) {
      try { if ((await fetch(`http://127.0.0.1:${proxyPort}/rest/v1/organizations?select=id`, { headers: { Authorization: `Bearer ${serviceToken}` } })).ok) break; } catch {}
      if (attempt === 79) throw new Error('PostgREST did not become ready.');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    launch(process.execPath, ['node_modules/next/dist/bin/next', ...(production ? ['start'] : ['dev', '--webpack']), '--hostname', '127.0.0.1', '--port', port], env);
    await waitFor(`http://127.0.0.1:${port}/api/health`);
    if (durableWorkflowsEnabled) launchWorkflowWorker(env);
    if (relationshipAgentEnabled) launch(process.execPath, ['scripts/relationship-agent-worker.mjs'], env);
    if (env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED === 'true' && env.TELEGRAM_BOT_TOKEN) {
      launch(process.execPath, ['scripts/telegram-poll.mjs'], env);
    }
    console.log(`\nAmbassadors is ready: http://127.0.0.1:${port}\nAll purchases are simulated. Database state persists between restarts.\nReset: npm run demo -- ${scenario === 'skincare' ? '--scenario=skincare ' : ''}--reset-only\n`);
  }
} catch (error) {
  console.error(error.message);
  stop();
  process.exitCode = 1;
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
