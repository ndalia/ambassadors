import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
// Test-only source planner is plain ESM, like the existing queue harness.
import { plan, main, executionTarget, TARGET } from '../../scripts/verify-sms-candidate.mjs';

const sql = readFileSync(new URL('../../supabase/proposed_migrations/sms_notification_outbox.sql', import.meta.url), 'utf8');
const managed = readFileSync(new URL('../../supabase/migrations/20261103233945_sms_notification_outbox.sql', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sms-outbox-regression.sql', import.meta.url), 'utf8');
describe('SMS candidate source review and execution gates (no SQL execution)', () => {
  it('prints only source hashes by default without starting a process', () => {
    const run = vi.fn(); const result = main([], { NODE_ENV: 'test' }, run); expect(run).not.toHaveBeenCalled();
    expect(result.status).toBe('PREPARED_NOT_APPLIED_OR_EXECUTED'); expect(result.files).toHaveLength(5);
    expect(result.files.every((f: any) => /^[a-f0-9]{64}$/.test(f.sha256))).toBe(true); expect(plan().target).toBe(TARGET);
  });
  it.each([undefined, 'postgresql://neha@127.0.0.1:54329/ambassadors_a2a_worker_queue_test',
    'postgresql://neha@127.0.0.1:54329/ambassadors_a2a_grant_binding_test', 'postgresql://neha@localhost:54329/ambassadors_sms_outbox_test',
    TARGET + '?application_name=changed', TARGET.replace('54329', '5432')])('refuses target %s before I/O', target => {
    const run = vi.fn(); expect(() => main(['--execute', '--approved-local-fixtures'], { NODE_ENV: 'test', AMBASSADORS_SMS_FIXTURES_APPROVED: 'true', AMBASSADORS_SMS_TEST_DATABASE_URL: target }, run)).toThrow(); expect(run).not.toHaveBeenCalled();
  });
  it('requires both explicit flags and approval environment; flags are not human authorization', () => {
    expect(() => executionTarget(['--execute'], { NODE_ENV: 'test', AMBASSADORS_SMS_TEST_DATABASE_URL: TARGET, AMBASSADORS_SMS_FIXTURES_APPROVED: 'true' })).toThrow();
    expect(() => executionTarget(['--execute', '--approved-local-fixtures'], { NODE_ENV: 'test', AMBASSADORS_SMS_TEST_DATABASE_URL: TARGET })).toThrow();
  });
  it('can invoke only the regression fixture, never schema/application/reset commands', () => {
    const run = vi.fn(() => ({ status: 0, stdout: JSON.stringify({ status: 'PASSED', database: 'ambassadors_sms_outbox_test', assertions: 33, rolledBack: true, otherSessions: 0 }) }));
    const receipt = main(['--execute', '--approved-local-fixtures'], { NODE_ENV: 'test', AMBASSADORS_SMS_TEST_DATABASE_URL: TARGET, AMBASSADORS_SMS_FIXTURES_APPROVED: 'true' }, run);
    expect(receipt.scope).toMatch(/LOCAL_SQL_ONLY/); const args = run.mock.calls[0] as any;
    expect(args[1].at(-1)).toMatch(/sms-outbox-regression.sql$/); expect(JSON.stringify(args)).not.toMatch(/sms_notification_outbox.sql|sms-candidate-auth.sql/);
  });
  it('sanitizes process errors and refuses an absent rollback audit receipt', () => {
    const env = { NODE_ENV: 'test', AMBASSADORS_SMS_TEST_DATABASE_URL: TARGET, AMBASSADORS_SMS_FIXTURES_APPROVED: 'true' };
    expect(() => main(['--execute', '--approved-local-fixtures'], env, () => ({ status: 1, stderr: 'untrusted private details' }))).toThrow('SMS_FIXTURE_FAILED_CONNECTION_ROLLBACK_EXPECTED_AUDIT_REQUIRED');
    expect(() => main(['--execute', '--approved-local-fixtures'], env, () => ({ status: 0, stdout: '{}' }))).toThrow();
  });
  it('keeps tables private/RLS and functions invoker with explicit PUBLIC revoke before backend grant', () => {
    expect(sql).toMatch(/begin;[\s\S]*create schema ambassadors_sms_private;/); expect(sql.trim()).toMatch(/commit;$/);
    expect(managed).not.toMatch(/^\s*(?:begin|commit|rollback)\s*;/im); expect(managed).toContain('create schema if not exists ambassadors_sms_private;');
    expect(managed).not.toMatch(/CANDIDATE ONLY:\s*NOT APPLIED/i);
    expect(managed).toContain('create table if not exists ambassadors_sms_private.contacts');
    expect(managed).toContain('create unique index if not exists sms_one_current_consent');
    expect(managed).toContain('create index if not exists sms_outbox_due');
    expect(managed).toContain('create or replace function ambassadors_sms_private.immutable_outbox()');
    expect(managed).toContain('drop trigger if exists sms_immutable_outbox on ambassadors_sms_private.outbox;');
    expect(managed).toContain("pg_catalog.pg_policies where schemaname='ambassadors_sms_private'");
    expect(sql).not.toMatch(/security\s+definer/i); expect(sql).not.toMatch(/create table public\./i);
    for (const table of ['contacts', 'consents', 'outbox', 'callbacks']) expect(sql).toContain(`alter table ambassadors_sms_private.${table} enable row level security;`);
    expect(sql).toMatch(/revoke all on function %s from public,anon,authenticated[\s\S]*grant execute on function %s to service_role/);
    expect(sql).toContain('revoke all on all tables in schema ambassadors_sms_private from public,anon,authenticated,service_role;');
  });
  it('contains every repository RPC with no external provider or task-completion SQL', () => {
    for (const name of ['register_contact', 'grant_consent', 'revoke_consent', 'load_contact', 'enqueue', 'get_receipt', 'claim', 'begin_send', 'suppress', 'settle', 'apply_status', 'opt_out', 'scrub_expired']) {
      expect(sql).toContain(`create function public.ambassadors_sms_${name}(`);
    }
    expect(sql).not.toMatch(/update\s+public\.agent_tasks|insert\s+into\s+public\.(orders|action_receipts|agent_messages)/i);
    expect(sql).not.toMatch(/net\.http|http_post|dblink|cron\./i);
    expect(sql).toContain("state not in ('ready','retry','claimed')"); expect(sql).toContain("kind='unknown'");
  });
  it('quarantines signed callbacks contradicting either definitive HTTP rejection without reopening unsent work', () => {
    const status = sql.split('create function ambassadors_sms_private.record_status')[1].split('create function public.ambassadors_sms_settle')[0];
    expect(status).toContain("p.result_kind in ('retry_safe','rejected')");
    expect(status).toMatch(/decision:='conflict'[\s\S]*if decision='conflict' then[\s\S]*set state='delivery_conflict'/);
    const callback = sql.split('create function public.ambassadors_sms_apply_status')[1].split('create function public.ambassadors_sms_opt_out')[0];
    expect(callback).toContain("r.state in ('retry','suppressed') and coalesce(r.result_kind,'') not in ('retry_safe','rejected')");
    expect(fixture).toContain('for scenario in 1..4 loop');
    for (const marker of ['HTTP_CALLBACK_REJECTION_ORDER_CONFLICT_LOST', 'REJECTION_CONFLICT_CALLBACK_REPLAY_EVENT', 'REJECTION_CONFLICT_REGRESSED', 'REJECTION_CONFLICT_RECLAIMED', 'REJECTION_SETTLEMENT_REPLAY_REGRESSED']) expect(fixture).toContain(marker);
  });
  it('takes every customer lock in fixed order before retention replay or UUID/limit batch selection', () => {
    const retention = sql.split('create function public.ambassadors_sms_scrub_expired')[1];
    const lockLoop = retention.indexOf("pg_catalog.unnest(array['maya','jordan','priya'])");
    const replay = retention.indexOf('public.ambassadors_mutation_replay');
    const batch = retention.indexOf('from ambassadors_sms_private.contacts');
    expect(lockLoop).toBeGreaterThan(0); expect(lockLoop).toBeLessThan(replay); expect(replay).toBeLessThan(batch);
    expect(retention.slice(lockLoop, replay)).toContain('order by customer_id collate "C"');
    expect(retention.slice(lockLoop, replay)).not.toMatch(/limit p_limit|order by id/);
    expect(retention.match(/perform ambassadors_sms_private.guard/g)).toHaveLength(1);
  });
  it('prepares rollback-only identity, baseline, ACL, ambiguity, STOP, retry and retention checks', () => {
    expect(fixture).not.toMatch(/^\s*(create|alter|grant|drop|truncate|commit)\s/im);
    expect(fixture).toContain("current_database()<>'ambassadors_sms_outbox_test'"); expect(fixture).toContain('FRESH_EMPTY_FIXTURE_BASELINE_REQUIRED_NO_RESET');
    for (const marker of ['ENQUEUE_REPLAY_CHANGED', 'TWO_CLAIM_WINNERS', 'AMBIGUOUS_SEND_RECLAIMED', 'DUPLICATE_CALLBACK_EVENT', 'CALLBACK_REGRESSION', 'STOP_DEDUP_OR_SUPPRESSION_FAILED', 'RETRY_DID_NOT_FENCE_ATTEMPT', 'BOUNDED_RETENTION_FAILED']) expect(fixture).toContain(marker);
    expect(fixture).not.toMatch(/pg_sleep|set_config\('.*clock/);
    expect(fixture).toContain("set not_before=expires_at-interval '10 seconds'");
    expect(fixture).toContain("'rolledBack',true"); expect(fixture).toContain('rollback;');
  });
});
