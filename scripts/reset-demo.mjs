import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const confirmation = '--confirm-demo-reset';
const canonicalRelations = [
  'action_receipts',
  'a2a_task_messages',
  'a2a_task_snapshots',
  'agent_events',
  'agent_delegations',
  'auth_bindings',
  'agent_memories',
  'agent_memory_consents',
  'customer_agent_receipts',
  'agent_messages',
  'agent_runs',
  'agent_tasks',
  'campaigns',
  'customers',
  'customer_agents',
  'demo_consents',
  'human_cases',
  'human_interventions',
  'inventory',
  'mutation_receipts',
  'organizations',
  'orders',
  'playbooks',
  'playbook_evaluations',
  'playbook_rollout_audit',
  'playbook_rollouts',
  'products',
  'recommendation_sets',
];

const verifyTargetSql = `
select jsonb_build_object(
  'databaseName', current_database(),
  'organizationRows', coalesce((
    select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by id)
    from public.organizations
  ), '[]'::jsonb),
  'organizationComment', obj_description('public.organizations'::regclass, 'pg_class'),
  'publicRelations', coalesce((
    select jsonb_agg(c.relname order by c.relname)
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
  ), '[]'::jsonb)
)::text;
`;

function invalidRequest(message) {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

function isLocalHost(host) {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function connectionEnvironment(databaseUrl) {
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('AMBASSADORS_DEMO_DATABASE_URL must be a valid PostgreSQL URL.');
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || url.hash) {
    throw new Error('AMBASSADORS_DEMO_DATABASE_URL must identify a PostgreSQL host, user, and database.');
  }

  let username;
  let password;
  let databaseName;
  try {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
    databaseName = decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new Error('AMBASSADORS_DEMO_DATABASE_URL contains invalid encoding.');
  }
  if (!username || !databaseName || databaseName.includes('/') || url.port && (Number(url.port) < 1 || Number(url.port) > 65535)) {
    throw new Error('AMBASSADORS_DEMO_DATABASE_URL must identify a valid PostgreSQL database.');
  }

  const allowedParameters = new Set(['sslmode', 'connect_timeout']);
  for (const key of url.searchParams.keys()) {
    if (!allowedParameters.has(key) || url.searchParams.getAll(key).length !== 1) {
      throw new Error('AMBASSADORS_DEMO_DATABASE_URL contains an unsupported connection option.');
    }
  }

  const sslMode = url.searchParams.get('sslmode');
  const knownSslModes = new Set(['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']);
  if (sslMode && !knownSslModes.has(sslMode)) {
    throw new Error('AMBASSADORS_DEMO_DATABASE_URL contains an invalid sslmode.');
  }
  if (!isLocalHost(url.hostname) && ['disable', 'allow', 'prefer'].includes(sslMode)) {
    throw new Error('Remote demo database connections must require TLS.');
  }

  const connectTimeout = url.searchParams.get('connect_timeout');
  if (connectTimeout && (!/^\d+$/.test(connectTimeout) || Number(connectTimeout) < 1 || Number(connectTimeout) > 120)) {
    throw new Error('AMBASSADORS_DEMO_DATABASE_URL contains an invalid connect_timeout.');
  }

  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('PG')) delete env[key];
  }
  delete env.AMBASSADORS_DEMO_DATABASE_URL;
  env.PGHOST = url.hostname.replace(/^\[|\]$/g, '');
  env.PGPORT = url.port || '5432';
  env.PGDATABASE = databaseName;
  env.PGUSER = username;
  env.PGAPPNAME = 'ambassadors-demo-reset';
  env.PGCONNECT_TIMEOUT = connectTimeout || '10';
  env.PGSSLMODE = sslMode || (isLocalHost(url.hostname) ? 'prefer' : 'require');
  if (password) env.PGPASSWORD = password;
  return env;
}

function runPsql(input, env) {
  const result = spawnSync('psql', ['-X', '--set=ON_ERROR_STOP=1', '--tuples-only', '--no-align', '--quiet'], {
    input,
    encoding: 'utf8',
    env,
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error('PostgreSQL command failed. Verify the database connection and migrations.');
  }
  return result.stdout.trim();
}

function verifyTarget(snapshotText) {
  let snapshot;
  try {
    snapshot = JSON.parse(snapshotText);
  } catch {
    throw new Error('Could not verify this as the isolated Ambassadors demo database.');
  }

  const relations = snapshot?.publicRelations;
  const orgs = snapshot?.organizationRows;
  const sortedRelations = Array.isArray(relations) ? [...relations].sort() : [];
  const sortedCanonicalRelations = [...canonicalRelations].sort();
  if (typeof snapshot.databaseName !== 'string' || snapshot.databaseName.length === 0
    || !Array.isArray(relations) || !Array.isArray(orgs)
    || relations.length !== canonicalRelations.length
    || sortedRelations.some((name, index) => name !== sortedCanonicalRelations[index])
    || orgs.length > 1) {
    throw new Error('Refusing to reset a database without the exact Ambassadors demo schema.');
  }

  if (orgs.length === 1 && (orgs[0]?.id !== 'northline' || orgs[0]?.name !== 'Northline Apparel (Demo)')) {
    throw new Error('Refusing to reset a database without the Northline Apparel (Demo) tenant.');
  }

  // An empty canonical schema can bootstrap; a populated database needs the exact tenant row.
  const comment = snapshot.organizationComment;
  if (comment && !comment.includes('Northline Apparel (Demo)')) {
    throw new Error('Refusing to reset a database with a different organization marker.');
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0] !== confirmation) {
    invalidRequest(`Refusing to reset without the explicit ${confirmation} flag.`);
    return;
  }

  const databaseUrl = process.env.AMBASSADORS_DEMO_DATABASE_URL?.trim();
  if (!databaseUrl) {
    invalidRequest('Set the server-only AMBASSADORS_DEMO_DATABASE_URL to an isolated demo database.');
    return;
  }

  try {
    const env = connectionEnvironment(databaseUrl);
    const target = runPsql(verifyTargetSql, env);
    verifyTarget(target);
    const seedSql = readFileSync(fileURLToPath(new URL('./seed.sql', import.meta.url)), 'utf8');
    runPsql(seedSql, env);
    process.stdout.write('Northline Apparel demo data was reset successfully.\n');
  } catch (error) {
    invalidRequest(error instanceof Error ? error.message : 'Demo reset failed.');
  }
}

main();
