import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const sql=readFileSync('scripts/local-workflow-proposal-activations.sql','utf8');
const verifier=readFileSync('scripts/verify-local-workflow-proposal-activations.mjs','utf8');
function definition(name:string) {
  const start=sql.indexOf(`create or replace function ${name}(`);expect(start).toBeGreaterThanOrEqual(0);
  return sql.slice(start,sql.indexOf('$$;',start)+3);
}
describe('proposal activation command storage boundaries',()=>{
  it('checks exact command replay before all current domain conditions and fresh evidence after the activation lock',()=>{
    const activate=definition('public.ambassadors_local_workflow_proposal_activate');
    const replay=activate.indexOf('ambassadors_mutation_replay');
    const isolation=activate.indexOf("current_setting('transaction_isolation')");
    const lock=activate.indexOf('where id=p_id for update');
    const existing=activate.indexOf('select * into saved');
    const changed=activate.indexOf("reason:='RULE_CHANGED'");
    const evidence=activate.indexOf('with anchor as materialized(select clock_timestamp() as as_of)');
    expect(replay).toBeLessThan(isolation);expect(isolation).toBeLessThan(lock);expect(lock).toBeLessThan(existing);expect(existing).toBeLessThan(changed);expect(changed).toBeLessThan(evidence);
    expect(activate).toContain("reason:='KEPT_PAUSED'");expect(activate).toContain("reason:='INSUFFICIENT_EVIDENCE'");
    expect(activate).toContain("'idempotencyKey',p_key");
    expect(activate).toContain("'workflow_proposal_activate'");
    expect(activate).not.toMatch(/statement_timestamp|accepted_workflows|failed_workflows|insert into ambassadors_local_workflow_jobs/);
  });
  it('stores terminal denials and successes through the same mutation receipt owner',()=>{
    const activate=definition('public.ambassadors_local_workflow_proposal_activate');
    expect(activate.match(/ambassadors_save_mutation/g)).toHaveLength(1);
    expect(activate).toContain("case when reason is null then 'activated' else 'not_applied' end");
    expect(activate).toContain("v_event:='workflow_updated'");
    expect(activate).toContain("v_event:='workflow_proposal_activation_not_applied'");
    expect(activate).toContain("v_event:='workflow_proposal_activation_recovered'");
    expect(sql.match(/create table if not exists/g)).toHaveLength(1);
    expect(sql).toContain('unique(org_id,workflow_id,expected_revision)');
    expect(sql).toContain('references public.organizations(id) on delete cascade');
    expect(sql).toContain('before update or delete on ambassadors_local_workflow_proposals.activations');
  });
  it('reads exact command identity without locks or writes and keeps logical positive history separate',()=>{
    const outcome=definition('public.ambassadors_local_workflow_proposal_activation_outcome');
    expect(outcome).toContain("action='workflow_proposal_activate' and idempotency_key=p_key");
    expect(outcome).toContain("'actorId','manager_demo'");
    expect(outcome).toContain("encode(public.digest(request::text,'sha256'),'hex')");
    expect(outcome).toContain("saved.request_fingerprint<>fingerprint");
    expect(outcome).toContain("jsonb_build_object('command',null)");
    expect(outcome).not.toMatch(/ambassadors_mutation_replay|advisory|for update|insert into|update ambassadors|activation_json/);
    const history=definition('public.ambassadors_local_workflow_proposal_activations');
    const matching=history.slice(history.indexOf('matching as('),history.indexOf('history as('));
    expect(matching).toContain("a.expected_revision=(requested->>'revision')::numeric::integer");
    expect(matching).not.toMatch(/limit|ambassadors_local_workflows.rules/);expect(history).toContain('limit 20');
  });
  it('adds only private bounded functions and keeps the canonical verifier isolated and pinned',()=>{
    expect(sql).toContain("inet_server_addr() is distinct from '127.0.0.1'::inet");expect(sql).toContain('inet_server_port() is distinct from 54329');
    expect(sql).toContain('p_expected_revision not between 1 and 2147483646');
    expect(sql).toContain('enable row level security');expect(sql).not.toContain('security definer');
    for(const signature of ['ambassadors_local_workflow_proposal_activate(text,text,text,integer,text)','ambassadors_local_workflow_proposal_activations(text,jsonb)','ambassadors_local_workflow_proposal_activation_outcome(text,text,integer,text)']) expect(sql).toContain(`revoke all on function public.${signature} from public,anon,authenticated`);
    expect(verifier).toContain("const baseline = '5d92ef398b5fbda360e9fb94273f6da2d17ff05e'");expect(verifier).toContain('Disposable database must be absent');
    expect(verifier).toContain("PGPASSFILE: empty, PGSERVICEFILE: empty");expect(verifier).toContain("wait_event_type='Lock'");
    expect(verifier).toContain('An existing positive receipt cannot replace an earlier command denial');
  });
});
