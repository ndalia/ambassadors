import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('scripts/local-automation-reviews.sql', 'utf8');
const definition = (name: string) => {
  const start = sql.indexOf(`create or replace function ${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf('$$;', start) + 3);
};

describe('global blocked recommendation request SQL boundaries', () => {
  it('adds read-only metadata without changing the shared source signature or legacy issuer', () => {
    const sources = definition('ambassadors_local_automation_reviews.sources');
    expect(sources).toContain('returns table(source_kind text,source_id uuid,source_version integer,customer_id text,workflow_id text,state text,step text,attempt integer,reason_code text,task_id uuid,task_version integer,reasoning_receipt_id uuid,delivery_receipt_id uuid,created_at timestamptz,updated_at timestamptz,effective_outcome text)');
    expect(sources).not.toContain('freshRequest');
    const items = definition('ambassadors_local_automation_reviews.items');
    expect(items).toContain('language plpgsql stable security invoker set search_path=pg_catalog');
    expect(items).toContain("s.source_kind='telegram_refresh' and fresh.id=s.source_id");
    expect(items).toContain("fresh.org_id=p_org and fresh.customer_id=s.customer_id and fresh.origin='fresh_request'");
    expect(items).toContain('disposition.command_id=fresh.id');
    expect(items).toContain('d.org_id is distinct from r.org_id or d.customer_id is distinct from r.customer_id');
    expect(items).toContain("d.actor_id is distinct from 'manager_demo' or d.original_version>=r.version");
    expect(items).toContain("raise exception 'Invalid fresh request disposition'");
    expect(items).toContain('ambassadors_local_telegram_feedback.disposition_dto(disposition)');
    expect(items).not.toMatch(/\b(insert into|update\s+\w|delete from|for update|for share|pg_advisory)\b/i);
    expect(items).not.toMatch(/fresh\.expires_at\s*[<>]/);
    expect(items).not.toContain('refresh_release');
    expect(sql).toContain('revoke all on all functions in schema ambassadors_local_automation_reviews from public,anon,authenticated');
  });

  it('counts and filters the full scoped projection before applying the shared fifty-row limit', () => {
    const list = definition('public.ambassadors_local_automation_reviews_list');
    expect(list).toContain('with rows as materialized');
    expect(list).toContain('ambassadors_local_automation_reviews.items(p_org,p_actor,p_customer)');
    const predicate = list.slice(list.indexOf("jsonb_typeof(x->'freshRequest')"), list.indexOf(' blocked from'));
    expect(predicate).toContain("x->>'state'='needs_attention'");
    expect(predicate).toContain("x->'freshRequest'->'disposition'='null'::jsonb");
    expect(predicate).toContain("x->>'effectiveOutcome' is distinct from 'accepted'");
    expect(predicate).not.toMatch(/review|canRelease|lease|expires/);
    expect(list).toContain("p_filter='blocked_requests' and blocked");
    expect(list).toContain("'blockedRequests',(select count(*) from rows where blocked)");
    expect(list).toContain("'total',(select count(*) from matching)");
    expect(list).toContain("limited as(select item from matching order by (item->>'createdAt')::timestamptz,item->>'sourceKind',item->>'sourceId' limit 50)");
    expect(list).toContain("p_org is distinct from 'northline'");
    expect(list).toContain('where org_id=p_org and id=p_customer');
  });
});
