import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

export const hostedCompatibilityDatabase = 'ambassadors_hosted_compatibility_test';
export const managedBaseline = '20261027014839_durable_a2a_checkpoints.sql';
export const invitedHostedBaseline = '20261026205347_hosted_agent_delegations.sql';

export function assertHostedCompatibilityDatabase(sql, database) {
  assert.equal(database, hostedCompatibilityDatabase);
  assert.equal(sql(`select current_database()='${hostedCompatibilityDatabase}' and inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet) and inet_server_port()=54329;`), 't');
}

export function managedMigrations(root) {
  const names = readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort();
  assert.ok(names.includes(managedBaseline));
  assert.equal(new Set(names.map(name => name.split('_', 1)[0])).size, names.length, 'Supabase migration versions must be unique.');
  return names.map(name => {
    assert.match(name, /^\d+_[a-z0-9_]+\.sql$/);
    const body = readFileSync(`${root}/supabase/migrations/${name}`, 'utf8');
    assert.ok(!/^\s*(?:begin|commit|rollback)\s*;/im.test(body), 'Managed migration transaction boundaries belong to the migration runner.');
    return { name, body, sha256: createHash('sha256').update(body).digest('hex') };
  });
}

// A SQL prerequisite fixture is not Supabase Auth: it tests FK/session authority
// with local rows only. Real hosted login is verified separately against Auth.
export function prepareHostedCompatibilityAuthFixture(sql, database) {
  assertHostedCompatibilityDatabase(sql, database);
  assert.equal(sql("select count(*)=3 from pg_roles where rolname in ('anon','authenticated','service_role');"), 't');
  sql('create schema auth;create table auth.users(id uuid primary key,email text);create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);'
    + 'create schema extensions;create extension pgcrypto with schema extensions;grant usage on schema extensions to service_role;grant execute on all functions in schema extensions to service_role;');
}

// Application schema comes exclusively from managed migrations. No local SQL
// installer, guard rewrite, reset seed, or application service is called here.
export function applyHostedCompatibilityMigrations(sql, root, database, names) {
  assertHostedCompatibilityDatabase(sql, database);
  const available = new Map(managedMigrations(root).map(migration => [migration.name, migration]));
  assert.ok(Array.isArray(names) && names.length > 0);
  for (const name of names) {
    const migration = available.get(name); assert.ok(migration, 'Only repository managed migrations may be installed.');
    try { sql(`begin;\n${migration.body}\ncommit;`); }
    catch (error) { throw new Error(`${name}: ${error.message}`); }
  }
  return names.map(name => ({ name, sha256: available.get(name).sha256 }));
}

export function seedHostedCompatibilityCanonicalRecords(sql, database) {
  assertHostedCompatibilityDatabase(sql, database);
  sql(`insert into public.organizations(id,name) values('northline','Fictional hosted compatibility fixture');
    insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values
      ('maya','northline','Maya Fixture','loyal','N/A',8000,true),('jordan','northline','Jordan Fixture','high_value','N/A',6000,true),('priya','northline','Priya Fixture','new','N/A',4000,true);
    insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) values
      ('compat-original','northline','Original fictional moisturizer','Moisturizer','clear',array['minimal','hydration'],3000,false),
      ('compat-alternative','northline','Alternative fictional cleanser','Cleanser','clear',array['minimal','cleanse'],2000,false);
    insert into public.inventory(id,org_id,product_id,location_id,qty) values
      ('compat-original-online','northline','compat-original','ONLINE',20),('compat-alternative-online','northline','compat-alternative','ONLINE',20);`);
}
