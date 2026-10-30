import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const jobs = readFileSync('scripts/local-workflow-jobs.sql', 'utf8');
const merchant = readFileSync('scripts/local-zapier-order-events.sql', 'utf8');
const health = readFileSync('scripts/local-worker-health.sql', 'utf8');
function definition(sql: string, name: string) {
  const start = sql.indexOf(`create or replace function ${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf('$$;', start) + 3);
}

describe('private workflow lane claim boundaries', () => {
  it.each([
    [jobs, 'ambassadors_local_workflow_jobs', 'ambassadors_local_workflow_jobs_claim', 3],
    [merchant, 'ambassadors_local_merchant', 'ambassadors_local_merchant_order_claim', 2],
  ] as const)('keeps claims in one implementation with filters before every locking scan', (sql, schema, rpc, scans) => {
    const common = definition(sql, `${schema}.claim`);
    expect(common).toContain("p_lane is null or p_lane not in ('all','transactional','recommendation')");
    expect(common).toContain('p_lease_seconds is null');
    const locks = common.split('\n').filter(line => /for (?:no key )?update skip locked/.test(line));
    // Recovery scans wrap onto a second line; count each lane predicate separately.
    expect(common.match(/p_lane='all'/g)).toHaveLength(scans);
    expect(locks.length).toBe(scans);
    expect(common).toContain("workflow_id in ('purchase_confirmation','shipment_delay_update')");
    const generic = definition(sql, `public.${rpc}`);
    expect(generic).toContain('(p_owner uuid,p_lease_seconds integer default 120)');
    expect(generic).toContain(`${schema}.claim(p_owner,p_lease_seconds,'all')`);
    expect(generic).not.toMatch(/for update|for no key update/);
    const lane = definition(sql, `public.${rpc}_lane`);
    expect(lane).toContain('(p_owner uuid,p_lease_seconds integer,p_lane text)');
    expect(lane).toContain("p_lane is null or p_lane not in ('transactional','recommendation')");
    expect(lane).toContain(`${schema}.claim(p_owner,p_lease_seconds,p_lane)`);
    expect(sql).toContain(`revoke all on all functions in schema ${schema} from public,anon,authenticated`);
  });

  it('adds dispatch observation names without splitting the five raw business health aggregates', () => {
    const heartbeat = definition(health, 'public.ambassadors_local_worker_heartbeat');
    for (const name of ['purchase_transactional', 'purchase_recommendation', 'merchant_transactional', 'merchant_recommendation']) expect(heartbeat).toContain(`'${name}'`);
    const aggregate = definition(health, 'public.ambassadors_local_worker_health');
    expect(aggregate).toContain("array['purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience']");
    expect(aggregate).not.toMatch(/purchase_transactional|purchase_recommendation|merchant_transactional|merchant_recommendation/);
  });
});
