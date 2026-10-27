import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';

const database = process.env.AMBASSADORS_EXTENSION_TEST_DATABASE_URL;
const psql = process.env.AMBASSADORS_PSQL || 'psql';
const safeTestDatabases = new Set(['ambassadors_extension_test']);
const literal = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value: unknown) => `${literal(JSON.stringify(value))}::jsonb`;

function sql<T = unknown>(statement: string): T {
  try {
    const result = execFileSync(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
      input: statement,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    return (result === 't' ? true : result === 'f' ? false : result ? JSON.parse(result) : undefined) as T;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr || '';
    throw new Error(stderr.match(/ERROR:\s+([^\n]+)/)?.[1] || 'Extension compatibility database query failed');
  }
}

function serviceRole<T = unknown>(statement: string): T {
  return sql<T>(`set role service_role; ${statement}`);
}

function consent(key: string) {
  return serviceRole<{ authorizationToken: string }>(`select public.ambassadors_consent(
    'northline','maya',${json({ customerId: 'maya', productId: 'tee-black-01', maxPriceCents: 15000, idempotencyKey: key })}
  );`);
}

function order(token: string, key: string) {
  return serviceRole<any>(`select public.ambassadors_order(
    'northline','maya',${json({
      customerId: 'maya',
      productId: 'tee-black-01',
      qty: 2,
      priceCents: 1,
      authorizationToken: token,
      idempotencyKey: key,
    })},false
  );`);
}

describe.skipIf(!database)('pgcrypto extension schema compatibility', () => {
  beforeEach(() => {
    const actualDatabase = sql<string>('select to_json(current_database());');
    if (!safeTestDatabases.has(actualDatabase)) {
      throw new Error('Refusing to seed a database outside the explicit extension compatibility test database.');
    }
    const extensionSchema = sql<string>(`select to_json(n.nspname)
      from pg_extension e join pg_namespace n on n.oid=e.extnamespace
      where e.extname='pgcrypto';`);
    if (extensionSchema !== 'extensions') {
      throw new Error('The compatibility test requires pgcrypto installed in the extensions schema.');
    }
    sql('grant usage on schema extensions to service_role;');
    if (!sql<boolean>(`select to_json(has_schema_privilege('service_role','extensions','USAGE'));`)) {
      throw new Error('The service_role must have USAGE on extensions for the compatibility test.');
    }
    sql(readFileSync(new URL('../../scripts/seed.sql', import.meta.url), 'utf8'));
  });

  it('supports one-time credential delivery and server-priced one-use order RPCs', () => {
    const approval = consent('extension-consent-001');
    expect(() => consent('extension-consent-001')).toThrow('CONFLICT');

    const first = order(approval.authorizationToken, 'extension-order-001');
    expect(order(approval.authorizationToken, 'extension-order-001')).toEqual(first);
    expect(sql<number>(`select to_json(unit_price_cents) from public.orders
      where org_id='northline' and idempotency_key='extension-order-001';`)).toBe(3200);
    expect(sql<number>(`select to_json(total_cents) from public.orders
      where org_id='northline' and idempotency_key='extension-order-001';`)).toBe(6400);
    expect(sql<number>(`select to_json(qty) from public.inventory
      where org_id='northline' and product_id='tee-black-01' and location_id='ONLINE';`)).toBe(10);
    expect(() => order(approval.authorizationToken, 'extension-order-new-key')).toThrow('CONSENT_REQUIRED');
    expect(sql<number>(`select to_json(count(*)) from public.orders
      where org_id='northline' and idempotency_key='extension-order-001';`)).toBe(1);
  });
});
