import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';

// Callers own creation/cleanup; installation refuses every other connection.
export function installRelationshipKnowledgeFixture(sql, root, database) {
  assert.equal(database, 'ambassadors_relationship_knowledge_test');
  assert.equal(sql("select current_database()='ambassadors_relationship_knowledge_test' and inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet) and inet_server_port()=54329;"), 't');
  const target = `'${database}'`;
  sql('create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));'
    + readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort().map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n'));
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  const boot = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
  const installers = [...boot.matchAll(/install\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|install\(composeLocalCheckoutInstall\(root\)\);/g)].map(match => match[1] || 'checkout-bundle');
  assert.equal(installers.filter(name => name === 'checkout-bundle').length, 1);
  assert.ok(installers.includes('local-skincare.sql'));
  for (const name of ['local-relationship-objectives.sql', 'local-relationship-planning.sql', 'local-relationship-knowledge.sql']) {
    if (!installers.includes(name)) installers.push(name);
  }
  assert.ok(installers.indexOf('local-relationship-knowledge.sql') > installers.indexOf('local-relationship-planning.sql'));
  for (const name of installers) {
    const body = name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : readFileSync(`${root}/scripts/${name}`, 'utf8');
    try { sql(body.replaceAll("'ambassadors_demo_20261028'", target).replaceAll("'ambassadors_skincare_demo'", target)); }
    catch (error) { throw new Error(`${name}: ${error.message}`); }
  }
  sql(readFileSync(`${root}/scripts/seed-skincare.sql`, 'utf8').replaceAll("'ambassadors_skincare_demo'", target));
  sql('set role service_role;select public.ambassadors_relationship_planner_configure(true);');
}
