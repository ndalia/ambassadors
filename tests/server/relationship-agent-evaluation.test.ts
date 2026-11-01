import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/verify-relationship-agent.mjs', import.meta.url));
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test' };
describe('relationship-agent evaluation safety', () => {
  it.each([[], ['--confirm-disposable-db', 'ambassadors_skincare_demo'], ['--confirm-disposable-db', 'ambassadors_demo_20261028']].map(args => ({ args })))
    ('rejects missing or retained-database confirmation before connecting: $args', ({ args }) => {
      expect(() => execFileSync(process.execPath, [script, ...args], { env, encoding: 'utf8', stdio: 'pipe', timeout: 5000 }))
        .toThrow(/Usage: node scripts\/verify-relationship-agent/);
    });
});

describe.skipIf(process.env.AMBASSADORS_RELATIONSHIP_EVALUATION !== 'true')('canonical SQL relationship-agent evaluation', () => {
  it('passes two clean persisted lifecycle, policy, concurrency and worker-restart rehearsals without providers', () => {
    const output = execFileSync(process.execPath, [script, '--confirm-disposable-db', 'ambassadors_relationship_agent_test'],
      { env, encoding: 'utf8', stdio: 'pipe', timeout: 180000 });
    const report = JSON.parse(output.trim().split('\n').at(-1)!);
    expect(report.status).toBe('PASSED'); expect(report.providers).toBe(0); expect(report.modelCalls).toBe(0);
    expect(report.trials).toHaveLength(2);
    for (const trial of report.trials) {
      expect(trial.cases.length).toBeGreaterThanOrEqual(15);
      expect(trial.concurrentTicks).toBe(true); expect(trial.workerProcessRestart).toBe(true);
      expect(trial.lockWaitExpiry).toBe(true);
    }
  }, 180000);
});
