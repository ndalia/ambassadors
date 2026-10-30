import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('scripts/local-workflow-proposal-decisions.sql', 'utf8');
const verifier = readFileSync('scripts/verify-local-workflow-proposal-decisions.mjs', 'utf8');
function definition(name: string) {
  const start = sql.indexOf(`create or replace function ${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf('$$;', start) + 3);
}

describe('workflow proposal SQL ownership and freshness boundaries', () => {
  it('serializes fresh decisions with the existing activation rule, then derives only necessary evidence', () => {
    const decide = definition('public.ambassadors_local_workflow_proposal_decide');
    const replay = decide.indexOf('ambassadors_mutation_replay');
    const isolation = decide.indexOf("current_setting('transaction_isolation')");
    const lock = decide.indexOf('where id=p_id for update');
    const evidence = decide.indexOf('with anchor as materialized(select clock_timestamp() as as_of)');
    expect(replay).toBeLessThan(isolation);
    expect(isolation).toBeLessThan(lock);
    expect(lock).toBeLessThan(evidence);
    expect(decide).not.toMatch(/statement_timestamp|accepted_workflows|failed_workflows|update ambassadors_local_workflows|insert into ambassadors_local_workflow_jobs/);
    expect(decide).toContain("rule.enabled or rule.revision<>p_expected_revision");
    expect(decide).toContain('v_purchases<1 or v_permitting<1');
    expect(decide).toContain("'workflow_proposal_keep_paused'");
  });

  it('keeps requested revision matches independent of bounded history and current rule state', () => {
    const read = definition('public.ambassadors_local_workflow_proposal_decisions');
    const matching = read.slice(read.indexOf('matching as('), read.indexOf('history as('));
    expect(matching).toContain('jsonb_array_elements(p_revisions)');
    expect(matching).toContain("d.expected_revision=(requested->>'revision')::numeric::integer");
    expect(matching).not.toMatch(/limit|ambassadors_local_workflows.rules/);
    expect(read).toContain('limit 20');
    expect(read).toContain('jsonb_array_length(p_revisions)>2');
    expect(read).toContain("(item->>'id')=any(seen)");
    expect(read).toContain('v_revision<>trunc(v_revision)');
  });

  it('restricts immutable private facts and every RPC to the service role', () => {
    expect(sql).toContain("inet_server_addr() is distinct from '127.0.0.1'::inet");
    expect(sql).toContain('inet_server_port() is distinct from 54329');
    expect(sql).toContain('references public.organizations(id) on delete cascade');
    expect(sql).toContain('unique(org_id,workflow_id,expected_revision,decision)');
    expect(sql).toContain('enable row level security');
    expect(sql).toContain('grant select,insert on ambassadors_local_workflow_proposals.decisions to service_role');
    expect(sql).toContain('before update or delete on ambassadors_local_workflow_proposals.decisions');
    for (const signature of ['ambassadors_local_workflow_proposal_decide(text,text,text,integer,text)', 'ambassadors_local_workflow_proposal_decisions(text,jsonb)']) {
      expect(sql).toContain(`revoke all on function public.${signature} from public,anon,authenticated`);
    }
    expect(sql).not.toContain('security definer');
  });

  it('runs a pinned old installation and actual lock-wait races only in an absent disposable database', () => {
    expect(verifier).toContain("const baseline = '21be3dc69b4d08594a8c5164b0acc13c4037985a'");
    expect(verifier).toContain('Disposable database must be absent');
    expect(verifier).toContain("PGPASSFILE: empty, PGSERVICEFILE: empty");
    expect(verifier).toContain("wait_event_type='Lock'");
    expect(verifier).toContain('composeLocalCheckoutInstall(scratch)');
    expect(verifier).toContain('drop database ${database} with(force)');
  });
});
