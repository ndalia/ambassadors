import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';

const database = process.env.AMBASSADORS_AUTH_TEST_DATABASE_URL;
const psql = process.env.AMBASSADORS_PSQL || 'psql';
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

function sql<T = unknown>(statement: string): T {
  try {
    const result = execFileSync(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
      input: statement,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    return (result ? JSON.parse(result) : undefined) as T;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr || '';
    throw new Error(stderr.match(/ERROR:\s+([^\n]+)/)?.[1] || 'Hosted auth test query failed');
  }
}

type Principal = { actor_id: string; role: string; customer_id: string | null; org_id: string };

function resolve(userId: string, sessionId: string): Principal[] {
  return sql<Principal[]>(`
    set role service_role;
    select coalesce(json_agg(json_build_object(
      'actor_id', actor_id,
      'role', role,
      'customer_id', customer_id,
      'org_id', org_id
    )), '[]'::json)::text
    from public.ambassadors_resolve_auth_session(${literal(userId)}::uuid, ${literal(sessionId)}::uuid);
    reset role;
  `);
}

function addBinding(actorId: string, role: string, customerId: string | null, userId = randomUUID(), sessionId = randomUUID()) {
  const customer = customerId === null ? 'null' : literal(customerId);
  sql(`
    insert into auth.users(id) values (${literal(userId)}::uuid);
    insert into auth.sessions(id, user_id) values (${literal(sessionId)}::uuid, ${literal(userId)}::uuid);
    insert into public.auth_bindings(auth_user_id, org_id, actor_id, role, customer_id, enabled)
    values (${literal(userId)}::uuid, 'northline', ${literal(actorId)}, ${literal(role)}, ${customer}, true);
  `);
  return { userId, sessionId };
}

describe.skipIf(!database)('hosted auth persistence', () => {
  beforeEach(() => {
    const name = sql<string>('select to_json(current_database());');
    if (name !== 'ambassadors_auth_test') throw new Error('Refusing auth fixture writes outside ambassadors_auth_test');
    sql('truncate auth.users cascade;');
  });

  it('grants bindings and the session resolver only to service_role', () => {
    const checks = sql<Record<string, boolean>>(`
      select json_build_object(
        'rlsEnabled', (select relrowsecurity from pg_class where oid='public.auth_bindings'::regclass),
        'invokerFunction', not (select prosecdef from pg_proc where oid='public.ambassadors_resolve_auth_session(uuid,uuid)'::regprocedure),
        'anonTableDenied', not has_table_privilege('anon', 'public.auth_bindings', 'select'),
        'authenticatedTableDenied', not has_table_privilege('authenticated', 'public.auth_bindings', 'select'),
        'anonRpcDenied', not has_function_privilege('anon', 'public.ambassadors_resolve_auth_session(uuid,uuid)', 'execute'),
        'authenticatedRpcDenied', not has_function_privilege('authenticated', 'public.ambassadors_resolve_auth_session(uuid,uuid)', 'execute'),
        'serviceRoleTableAllowed', has_table_privilege('service_role', 'public.auth_bindings', 'select'),
        'serviceRoleRpcAllowed', has_function_privilege('service_role', 'public.ambassadors_resolve_auth_session(uuid,uuid)', 'execute')
      )::text;
    `);

    expect(checks).toEqual({
      rlsEnabled: true,
      invokerFunction: true,
      anonTableDenied: true,
      authenticatedTableDenied: true,
      anonRpcDenied: true,
      authenticatedRpcDenied: true,
      serviceRoleTableAllowed: true,
      serviceRoleRpcAllowed: true,
    });
  });

  it('returns only the fixed bound principal for its active matching session', () => {
    const customer = addBinding('maya', 'customer', 'maya');
    const operator = addBinding('operator_demo', 'operator', null);
    const manager = addBinding('manager_demo', 'manager', null);

    expect(resolve(customer.userId, customer.sessionId)).toEqual([
      { actor_id: 'maya', role: 'customer', customer_id: 'maya', org_id: 'northline' },
    ]);
    expect(resolve(operator.userId, operator.sessionId)).toEqual([
      { actor_id: 'operator_demo', role: 'operator', customer_id: null, org_id: 'northline' },
    ]);
    expect(resolve(manager.userId, manager.sessionId)).toEqual([
      { actor_id: 'manager_demo', role: 'manager', customer_id: null, org_id: 'northline' },
    ]);

    const otherUser = randomUUID();
    const otherSession = randomUUID();
    sql(`
      insert into auth.users(id) values (${literal(otherUser)}::uuid);
      insert into auth.sessions(id, user_id) values (${literal(otherSession)}::uuid, ${literal(otherUser)}::uuid);
    `);
    expect(resolve(customer.userId, otherSession)).toEqual([]);
  });

  it('rejects revoked sessions, disabled bindings, and actor-map changes', () => {
    const customer = addBinding('jordan', 'customer', 'jordan');
    expect(resolve(customer.userId, customer.sessionId)).toHaveLength(1);

    sql(`delete from auth.sessions where id=${literal(customer.sessionId)}::uuid;`);
    expect(resolve(customer.userId, customer.sessionId)).toEqual([]);

    sql(`insert into auth.sessions(id, user_id) values (${literal(customer.sessionId)}::uuid, ${literal(customer.userId)}::uuid);`);
    sql(`update public.auth_bindings set enabled=false where auth_user_id=${literal(customer.userId)}::uuid;`);
    expect(resolve(customer.userId, customer.sessionId)).toEqual([]);

    expect(() => sql(`
      update public.auth_bindings
      set customer_id=null
      where auth_user_id=${literal(customer.userId)}::uuid;
    `)).toThrow();

    expect(() => sql(`
      update public.auth_bindings
      set actor_id='unapproved_actor'
      where auth_user_id=${literal(customer.userId)}::uuid;
    `)).toThrow();
  });
});
