import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';

const database = process.env.AMBASSADORS_PROTOCOL_TEST_DATABASE_URL;
const psql = process.env.AMBASSADORS_PSQL || 'psql';
const safeTestDatabases = new Set(['ambassadors_protocol_test']);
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
    throw new Error(stderr.match(/ERROR:\s+([^\n]+)/)?.[1] || 'Protocol database test query failed');
  }
}

function consent(productId = 'tee-black-01', key = 'protocol-consent-001', maxPriceCents = 15000) {
  return sql<{ authorizationToken: string }>(`select public.ambassadors_consent(
    'northline','maya',${json({ customerId: 'maya', productId, maxPriceCents, idempotencyKey: key })}
  );`);
}

function agentOrder(token: string, key = 'protocol-order-001', payloadExtras: Record<string, unknown> = {}) {
  return sql<any>(`select public.ambassadors_agent_order(
    'northline','maya','personal_agent_demo',
    ${json({ customerId: 'maya', productId: 'tee-black-01', qty: 2, authorizationToken: token, idempotencyKey: key, ...payloadExtras })},
    false
  );`);
}

function firstPartyOrder(token: string, key = 'protocol-order-001') {
  return sql<any>(`select public.ambassadors_order(
    'northline','maya',
    ${json({ customerId: 'maya', productId: 'tee-black-01', qty: 2, authorizationToken: token, idempotencyKey: key })},
    false
  );`);
}

const a2aRequest = (extra: Record<string, unknown> = {}) => ({
  intent: 'recommend_and_prepare_cart',
  budgetCents: 12000,
  preferredStyles: ['minimal'],
  ...extra,
});
const a2aResponse = {
  proposals: [{ productId: 'tee-black-01', priceCents: 3200, rationale: 'Matches the minimal style preference.' }],
  requiresCustomerApproval: true,
  simulated: true,
};

function recordA2A(task: string, request = a2aRequest(), response = a2aResponse, customer = 'maya', principal = 'personal_agent_demo', org = 'northline') {
  return sql<string>(`select to_json(public.ambassadors_record_a2a(
    ${literal(org)},${literal(customer)},${literal(principal)},${literal(task)},${json(request)},${json(response)}
  ));`);
}

function count(table: string, predicate = '') {
  return sql<number>(`select count(*) from public.${table} where org_id='northline' ${predicate};`);
}

describe.skipIf(!database)('persisted protocol workflows', () => {
  beforeEach(() => {
    if (sql<string>('select to_json(current_database());') !== 'ambassadors_protocol_test') {
      throw new Error('Refusing to reset a database outside the explicit protocol test database.');
    }
    if (!safeTestDatabases.has(sql<string>('select to_json(current_database());'))) {
      throw new Error('Refusing to reset a database outside the explicit Ambassadors test allowlist.');
    }
    sql(readFileSync(new URL('../../scripts/seed.sql', import.meta.url), 'utf8'));
  });

  it('persists a server-priced agent purchase, attributes its run, and consumes consent once', () => {
    const approval = consent('tee-black-01', 'agent-consent-price-001', 15000);
    const first = agentOrder(approval.authorizationToken, 'agent-order-price-001', { priceCents: 1, untrusted: 'ignored-by-server' });
    const replay = agentOrder(approval.authorizationToken, 'agent-order-price-001', { priceCents: 1, untrusted: 'ignored-by-server' });

    expect(first).toEqual(replay);
    expect(first.run).toMatchObject({ state: 'completed' });
    expect(sql<number>(`select count(*) from public.orders where org_id='northline' and idempotency_key='agent-order-price-001'
      and quantity=2 and unit_price_cents=3200 and total_cents=6400 and status='simulated_completed';`)).toBe(1);
    expect(sql<number>("select qty from public.inventory where org_id='northline' and product_id='tee-black-01' and location_id='ONLINE';")).toBe(10);
    expect(sql<string>(`select to_json(initiator) from public.agent_runs where org_id='northline' and id=${literal(first.run.id)}::uuid;`)).toBe('personal_agent');
    expect(count('agent_events', "and run_id='" + first.run.id + "'::uuid and event_type='tool_called' and actor_type='personal_agent' and tool_name='create_simulated_order'")).toBe(1);
    expect(sql<number>("select count(*) from public.agent_events where org_id='northline' and redacted_data::text like '%authorizationToken%';")).toBe(0);
    expect(() => agentOrder(approval.authorizationToken, 'agent-order-price-new-key')).toThrow('CONSENT_REQUIRED');
    expect(count('orders')).toBe(1);
  });

  it('rejects cross-transport replay in both directions', () => {
    const agentApproval = consent('tee-black-01', 'agent-transport-consent-001');
    const agentResult = agentOrder(agentApproval.authorizationToken, 'cross-transport-agent-first');
    expect(agentResult.run.state).toBe('completed');
    expect(() => firstPartyOrder(agentApproval.authorizationToken, 'cross-transport-agent-first')).toThrow('CONFLICT');

    const customerApproval = consent('tee-black-01', 'customer-transport-consent-001');
    const customerResult = firstPartyOrder(customerApproval.authorizationToken, 'cross-transport-customer-first');
    expect(customerResult.run.state).toBe('completed');
    expect(() => agentOrder(customerApproval.authorizationToken, 'cross-transport-customer-first')).toThrow('CONFLICT');
    expect(count('orders')).toBe(2);
    expect(count('agent_runs')).toBe(2);
  });

  it('rejects forged organization, customer, and personal-agent principal before creating an order', () => {
    const approval = consent();
    const payload = { customerId: 'maya', productId: 'tee-black-01', qty: 1, authorizationToken: approval.authorizationToken, idempotencyKey: 'forged-agent-order-001' };
    expect(() => sql(`select public.ambassadors_agent_order('other-org','maya','personal_agent_demo',${json(payload)},false);`)).toThrow('UNAUTHORIZED');
    expect(() => sql(`select public.ambassadors_agent_order('northline','maya','forged_agent',${json(payload)},false);`)).toThrow('UNAUTHORIZED');
    expect(() => sql(`select public.ambassadors_agent_order('northline','jordan','personal_agent_demo',${json(payload)},false);`)).toThrow('UNAUTHORIZED');
    expect(count('orders')).toBe(0);
    expect(count('agent_runs')).toBe(0);
  });

  it('persists an A2A message and exactly two events, filters request secrets, and counts metrics', () => {
    const messageId = recordA2A('a2a-task-persist-001', a2aRequest({ authorizationToken: 'must-not-persist', internalNote: 'discard this key' }));
    expect(count('agent_messages')).toBe(1);
    expect(count('agent_events')).toBe(2);
    expect(sql<any>(`select jsonb_build_object(
      'request', request_redacted,
      'response', response_redacted,
      'principal', external_principal,
      'kind', request_kind,
      'status', status
    ) from public.agent_messages where id=${literal(messageId)}::uuid;`)).toEqual({
      request: { intent: 'recommend_and_prepare_cart', budgetCents: 12000, preferredStyles: ['minimal'], taskId: 'a2a-task-persist-001' },
      response: a2aResponse,
      principal: 'personal_agent_demo',
      kind: 'a2a_recommend_and_prepare_cart',
      status: 'completed',
    });
    expect(sql<number>(`select count(*) from public.agent_events where org_id='northline'
      and redacted_data->>'messageId'=${literal(messageId)} and event_type in ('a2a_requested','a2a_completed');`)).toBe(2);
    expect(sql<number>("select public.ambassadors_dashboard_metrics('northline')->>'a2aRequests';")).toBe(1);
    expect(sql<number>("select count(*) from public.agent_messages where org_id='northline' and (request_redacted::text like '%must-not-persist%' or request_redacted::text like '%internalNote%');")).toBe(0);
    expect(sql<number>("select count(*) from public.agent_events where org_id='northline' and redacted_data::text like '%must-not-persist%';")).toBe(0);
  });

  it('replays an A2A task key exactly and rejects changed content under that key', () => {
    const first = recordA2A('a2a-task-replay-001');
    const replay = recordA2A('a2a-task-replay-001');
    expect(replay).toBe(first);
    expect(() => recordA2A('a2a-task-replay-001', a2aRequest({ budgetCents: 11000 }))).toThrow('CONFLICT');
    expect(count('agent_messages')).toBe(1);
    expect(count('agent_events')).toBe(2);
    expect(sql<number>("select public.ambassadors_dashboard_metrics('northline')->>'a2aRequests';")).toBe(1);
  });

  it('rejects unauthorized A2A organization or principal and revoked customer consent', () => {
    expect(() => recordA2A('a2a-forged-org-001', a2aRequest(), a2aResponse, 'maya', 'personal_agent_demo', 'other-org')).toThrow('UNAUTHORIZED');
    expect(() => recordA2A('a2a-forged-principal-001', a2aRequest(), a2aResponse, 'maya', 'forged_agent')).toThrow('UNAUTHORIZED');
    sql("update public.customers set consented=false where org_id='northline' and id='maya';");
    expect(() => recordA2A('a2a-revoked-customer-001')).toThrow('UNAUTHORIZED');
    expect(count('agent_messages')).toBe(0);
    expect(count('agent_events')).toBe(0);
  });
});
