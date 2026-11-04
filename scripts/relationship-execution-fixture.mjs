import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';
import { managedMigrations } from './hosted-compatibility-fixture.mjs';

const databaseName = 'ambassadors_relationship_execution_test';
function guard(sql, database) {
  assert.equal(database, databaseName);
  assert.equal(sql(`select current_database()='${databaseName}' and inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet) and inet_server_port()=54329;`), 't');
}

// Callers refuse/create/drop their owned database. Neither helper manages databases.
export function installRelationshipExecutionFixture(sql, root, database) {
  guard(sql, database);
  sql('create schema auth;create table auth.users(id uuid primary key,email text);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz);');
  for (const migration of managedMigrations(root)) sql(`begin;\n${migration.body}\ncommit;`);
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  const boot = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
  const installers = [...boot.matchAll(/install\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|install\(composeLocalCheckoutInstall\(root\)\);/g)].map(match => match[1] || 'checkout-bundle');
  assert.equal(installers.filter(name => name === 'checkout-bundle').length, 1);
  assert.ok(installers.includes('local-skincare.sql'));
  for (const name of ['local-relationship-objectives.sql', 'local-relationship-planning.sql', 'local-relationship-knowledge.sql', 'local-relationship-execution.sql']) if (!installers.includes(name)) installers.push(name);
  assert.ok(installers.indexOf('local-relationship-execution.sql') > installers.indexOf('local-relationship-knowledge.sql'));
  for (const name of installers) {
    const body = name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : readFileSync(`${root}/scripts/${name}`, 'utf8');
    try { sql(body.replaceAll("'ambassadors_demo_20261028'", `'${database}'`).replaceAll("'ambassadors_skincare_demo'", `'${database}'`)); }
    catch (error) { throw new Error(`${name}: ${error.message}`); }
  }
  sql(readFileSync(`${root}/scripts/seed-skincare.sql`, 'utf8').replaceAll("'ambassadors_skincare_demo'", `'${database}'`));
}

// The browser rehearsal starts here: saved receipt-backed orders, delay reports,
// observed proposals. It must still authorize, execute, approve and purchase live.
export function prepareRelationshipExecutionJourneys(sql, database) {
  guard(sql, database);
  assert.equal(sql('select not exists(select 1 from ambassadors_local_relationship_objectives.objectives) and not exists(select 1 from ambassadors_local_recovery.cases);'), 't');
  return JSON.parse(sql(`set role service_role;do $$declare customer_key text;order_key uuid;result jsonb;workspace jsonb;journeys jsonb:='[]';begin
    foreach customer_key in array array['maya','jordan'] loop
      select o.id into strict order_key from public.orders o join public.action_receipts r on r.order_id=o.id and r.run_id=o.run_id and r.org_id=o.org_id
        where o.org_id='northline' and o.customer_id=customer_key and o.status='simulated_completed' order by o.created_at limit 1;
      result:=public.ambassadors_local_recovery_case_report('northline','operator_demo',order_key,'Fictional carrier evidence: this saved parcel is delayed and the customer requested help.','execution-fixture-report-'||customer_key);
      perform public.ambassadors_relationship_command('northline','operator_demo',customer_key,'start',null,null,null,'execution-fixture-start-'||customer_key);
      workspace:=public.ambassadors_relationship_workspace('northline','operator_demo',customer_key);
      perform public.ambassadors_relationship_command('northline','operator_demo',customer_key,'check',(workspace->'objective'->>'id')::uuid,(workspace->'objective'->>'version')::integer,null,'execution-fixture-check-'||customer_key);
      workspace:=public.ambassadors_relationship_workspace('northline','operator_demo',customer_key);
      if workspace->'proposal'->>'kind' is distinct from 'delivery_recovery_review' then raise exception 'Expected a canonical delivery recovery proposal';end if;
      journeys:=journeys||jsonb_build_array(jsonb_build_object('customerId',customer_key,'orderId',order_key,'caseId',result->>'id','objectiveId',workspace->'objective'->>'id','proposalId',workspace->'proposal'->>'id'));
    end loop;
    perform set_config('relationship_execution_fixture.journeys',journeys::text,false);
  end $$;select current_setting('relationship_execution_fixture.journeys')::jsonb;`));
}
