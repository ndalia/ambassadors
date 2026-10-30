import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('scripts/local-worker-health.sql', 'utf8');
function definition(name: string) {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf('$$;', start) + 3);
}

const legacyHeartbeat = definition('ambassadors_local_worker_heartbeat');
const heartbeat = definition('ambassadors_local_worker_heartbeat_v2');
const legacyHealth = definition('ambassadors_local_worker_health');
const health = definition('ambassadors_local_worker_health_v2');

describe('additive per-dispatch worker observation SQL', () => {
  it('keeps both heartbeat signatures explicit and fixes the observation mode per process', () => {
    expect(legacyHeartbeat).toContain('(p_process uuid,p_sequence bigint,p_stopped boolean,p_dispatch_sequence bigint,p_dispatch jsonb)');
    expect(heartbeat).toContain('(p_process uuid,p_sequence bigint,p_stopped boolean,p_dispatch_sequence bigint,p_dispatch jsonb,p_observations jsonb)');
    expect(legacyHeartbeat).not.toMatch(/\bdefault\b/);
    expect(heartbeat).not.toMatch(/\bdefault\b/);
    expect(sql).toContain('add column if not exists dispatch_observations jsonb;');
    expect(sql).not.toMatch(/update[^;]+dispatch_observations\s*=\s*'\[\]'/);
    expect(legacyHeartbeat).toContain("if r.dispatch_observations is not null then raise exception 'CONFLICT'");
    expect(heartbeat).toContain("if r.dispatch_observations is null then raise exception 'CONFLICT'");
    expect(heartbeat).toContain("values(p_process,'[]') on conflict do nothing");
  });

  it('validates bounded exact input before locking and uses the prior global completion fence', () => {
    expect(heartbeat).toContain('jsonb_array_length(p_observations)>9');
    expect(heartbeat).toContain("jsonb_object_keys(v_entry))<>4");
    expect(heartbeat).toContain("array['queue','sequence','outcome','errorCode']");
    expect(heartbeat).toContain("jsonb_typeof(v_entry->'sequence')<>'number'");
    expect(heartbeat).toContain('trunc((v_entry->>\'sequence\')::numeric)');
    expect(heartbeat).toContain('count(distinct value->>\'queue\')');
    expect(heartbeat).toContain("count(distinct (value->>'sequence')::bigint)");
    expect(heartbeat).toContain("p_dispatch is distinct from (v_max-'sequence')");
    expect(heartbeat.indexOf('for update')).toBeGreaterThan(heartbeat.indexOf('INVALID_INPUT'));
    expect(heartbeat).toContain("(v_entry->>'sequence')::bigint<=r.dispatch_sequence");
    expect(heartbeat).toContain("v_entry is distinct from (v_old-'observedAt')");
    expect(heartbeat).toContain('v_saved:=v_saved||jsonb_build_array(v_old)');
    expect(heartbeat).toContain('p_sequence<=r.sequence or r.stopped');
  });

  it('does not refresh replay timestamps and derives observation time only on the server', () => {
    const replay = heartbeat.slice(heartbeat.indexOf('if p_sequence=r.sequence'), heartbeat.indexOf('if p_sequence<=r.sequence'));
    expect(replay).toContain("return jsonb_build_object('recorded',true)");
    expect(replay).not.toMatch(/clock_timestamp|update /);
    expect(heartbeat).toContain("jsonb_agg(value order by value->>'queue')");
    expect(heartbeat).toContain("v_entry||jsonb_build_object('observedAt',v_now)");
    expect(heartbeat).toContain('v_now:=clock_timestamp()');
    expect(heartbeat).not.toMatch(/v_entry->>?'observedAt'/);
  });

  it('keeps legacy health shape and selects one process for every v2 display field', () => {
    expect(legacyHealth).not.toContain('selectedProcess');
    expect(legacyHealth).not.toContain('observationMode');
    expect(health).toContain('selected as materialized(');
    expect(health.match(/order by last_seen_at desc,id limit 1/g)).toHaveLength(1);
    expect(health).toContain("'lastSeenAt',(select last_seen_at from selected)");
    expect(health).toContain("'selectedProcess',(select jsonb_build_object('id',id,'stopped',stopped,'lastSeenAt',last_seen_at,'dispatchSequence',dispatch_sequence");
    expect(health).toContain("case when dispatch_observations is null then 'legacy' else 'per_dispatch' end");
    expect(health).toContain("'observations',dispatch_observations) from selected)");
    for (const body of [legacyHealth, health]) {
      expect(body).toContain("array['purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience']");
      expect(body).toContain("'activeProcesses',(select count(*) from ambassadors_local_worker_health.processes where not stopped and last_seen_at>m.ts-interval '45 seconds')");
    }
  });

  it('keeps the isolated database guard and service-only observation access', () => {
    expect(sql).toContain("current_database()<>'ambassadors_demo_20261028'");
    expect(sql).toContain('inet_server_port() is distinct from 54329');
    expect(sql).toContain('enable row level security');
    expect(sql).toContain('revoke all on all tables in schema ambassadors_local_worker_health from public,anon,authenticated');
    for (const signature of ['ambassadors_local_worker_heartbeat_v2(uuid,bigint,boolean,bigint,jsonb,jsonb)', 'ambassadors_local_worker_health_v2()']) {
      expect(sql.split('\n').find(line => line.startsWith('revoke all on function'))).toContain(signature);
      expect(sql.split('\n').find(line => line.startsWith('grant execute on function'))).toContain(signature);
    }
    for (const body of [heartbeat, health]) expect(body).toContain('security invoker set search_path=pg_catalog');
    expect(sql).not.toMatch(/grant[^;]+to (?:public|anon|authenticated)/);
  });
});
