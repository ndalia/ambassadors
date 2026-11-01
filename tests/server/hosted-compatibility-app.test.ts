import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/hosted-compatibility-app.mjs', import.meta.url));
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test' };
it.each([[], ['--origin', 'https://unselected.example'], ['--confirm-invited-hosted']].map(args => ({ args })))
  ('hosted app compatibility verifier requires an exact app/project/private-credential confirmation before any I/O: $args', ({ args }) => {
    expect(() => execFileSync(process.execPath, [script, ...args], { env, stdio: 'pipe', timeout: 5000 })).toThrow(/Usage: node scripts\/hosted-compatibility-app/);
  });
it.each(['http://public.example', 'https://user:private@selected.example', 'https://selected.example/path', 'https://selected.example?token=private'])
  ('rejects an unsafe app origin before reading credentials or sending requests: %s', origin => {
    expect(() => execFileSync(process.execPath, [script, '--origin', origin, '--project-ref', 'abcdefghijklmnopqrst', '--credentials', '/does-not-exist', '--confirm-invited-hosted'], { env, stdio: 'pipe', timeout: 5000 }))
      .toThrow(/Use an exact HTTPS app origin or loopback HTTP origin/);
  });
