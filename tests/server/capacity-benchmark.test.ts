import { expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/benchmark-capacity.mjs', import.meta.url));
const confirmation = '--confirm-disposable-db=ambassadors_capacity_test';
const run = (args: string[], extra: Record<string, string> = {}) => execFileSync(process.execPath, [script, ...args], { env: { PATH: '/nonexistent', NODE_ENV: 'test', ...extra }, stdio: 'pipe', encoding: 'utf8' });

it.each([
  [], ['--confirm-disposable-db=production'], [confirmation, '--unknown'],
  [confirmation, '--duration-seconds=0'], [confirmation, '--duration-seconds=1801'],
  [confirmation, '--concurrency=0'], [confirmation, '--concurrency=51'],
  [confirmation, '--concurrency=2', '--concurrency=3'],
].map(args => ({ args })))('rejects unsafe or ambiguous options before executing a database command: $args', ({ args }) => {
  try { run(args); expect.fail('Expected benchmark option rejection'); }
  catch (error) {
    expect(String(error)).toContain('AssertionError');
    expect(String(error)).not.toContain('spawnSync psql');
  }
});
it.each(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'])('rejects inherited hosted configuration %s before database access', name => {
  expect(() => run([confirmation], { [name]: 'private-canary' })).toThrow(/Hosted Supabase/);
});
