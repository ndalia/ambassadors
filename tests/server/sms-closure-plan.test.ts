import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const script = new URL('../../scripts/verify-sms-closure.py', import.meta.url).pathname;
const source = readFileSync(script, 'utf8');
const env: NodeJS.ProcessEnv = { PATH: '/opt/homebrew/bin:/usr/bin:/bin', HOME: '/Users/neha', NODE_ENV: 'test' };
describe('rollback-only SMS closure harness gates', () => {
  it('defaults to a source-only plan with the exact approved hashes', () => {
    const result = spawnSync('/opt/homebrew/bin/python3', [script], { env, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ status: 'PLAN_ONLY_NO_DB_IO', target: 'postgresql://neha@127.0.0.1:54329/ambassadors_sms_outbox_test', approvedHashesMatch: true });
  });
  it.each([{}, { AMBASSADORS_SMS_CLOSURE_APPROVED: 'true', AMBASSADORS_SMS_TEST_DATABASE_URL: 'postgresql://neha@127.0.0.1:54329/ambassadors_a2a_worker_queue_test' }])('refuses missing approval or another target before connection', extra => {
    const result = spawnSync('/opt/homebrew/bin/python3', [script, '--execute'], { env: { ...env, ...extra }, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr)).toEqual({ status: 'FAILED', code: 'EXACT_TARGET_AND_APPROVAL_REQUIRED' });
  });
  it('has no schema/reset/provider path and binds termination to owned backend identity', () => {
    expect(source).not.toMatch(/\b(?:create database|drop|truncate|alter table|grant |revoke |commit;)\b/i);
    expect(source).toContain("where pid=%d and application_name=%s and backend_start=%s::timestamptz and datname='ambassadors_sms_outbox_test' and usename='neha'");
    expect(source).toContain('pg_blocking_pids'); expect(source).toContain("locktype='advisory' and not granted");
    expect(source).toContain("'No shared committed notification race or durable crash recovery proof'");
  });
});
