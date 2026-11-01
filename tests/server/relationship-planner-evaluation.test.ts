import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { installRelationshipPlannerFixture } from '../../scripts/relationship-planner-fixture.mjs';

const script = fileURLToPath(new URL('../../scripts/verify-relationship-planner.mjs', import.meta.url));
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test' };
it('guards the reusable installer before any mutation or retained database access', () => {
  const sql = vi.fn(() => 'f');
  expect(() => installRelationshipPlannerFixture(sql, '/unused', 'ambassadors_skincare_demo')).toThrow(); expect(sql).not.toHaveBeenCalled();
  expect(() => installRelationshipPlannerFixture(sql, '/unused', 'ambassadors_relationship_planner_test')).toThrow(); expect(sql).toHaveBeenCalledOnce();
  expect(sql.mock.calls[0]).toEqual([expect.stringContaining("current_database()='ambassadors_relationship_planner_test'")]);
});
it.each([[], ['--confirm-disposable-db', 'ambassadors_skincare_demo'], ['--confirm-disposable-db', 'ambassadors_relationship_agent_test']].map(args => ({ args })))
  ('planner evaluator rejects an unconfirmed or foreign target before connecting: $args', ({ args }) => {
    expect(() => execFileSync(process.execPath, [script, ...args], { env, encoding: 'utf8', stdio: 'pipe', timeout: 5000 })).toThrow(/Usage: node scripts\/verify-relationship-planner/);
  });
describe.skipIf(process.env.AMBASSADORS_RELATIONSHIP_PLANNER_EVALUATION !== 'true')('canonical bounded model planner evaluation', () => {
  it('passes two fresh persisted budget, choice, replay, restart, authority and concurrency trials', () => {
    const output = execFileSync(process.execPath, [script, '--confirm-disposable-db', 'ambassadors_relationship_planner_test'],
      { env, encoding: 'utf8', stdio: 'pipe', timeout: 180000 });
    const report = JSON.parse(output.trim().split('\n').at(-1)!);
    expect(report.status).toBe('PASSED'); expect(report.actualProviderCalls).toBe(0); expect(report.trials).toHaveLength(2);
    for (const trial of report.trials) {
      expect(trial.cases).toContain('model_selects_second_case_not_first'); expect(trial.clientRestart).toBe(true);
      expect(trial.concurrentReserveAndClaim).toBe(true); expect(trial.cases.length).toBeGreaterThanOrEqual(12);
      expect(trial.workerRestart).toBe(true);
    }
  }, 180000);
});
