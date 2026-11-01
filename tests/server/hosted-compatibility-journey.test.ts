import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/hosted-compatibility-journey.mjs', import.meta.url));
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test' };
it.each([[], ['--confirm-simulated-story'], ['--origin', 'https://unselected.example', '--confirm-simulated-story']].map(args => ({ args })))
  ('hosted story requires an exact selected app/project/private manifest/new journal before any I/O: $args', ({ args }) => {
    expect(() => execFileSync(process.execPath, [script, ...args], { env, stdio: 'pipe', timeout: 5000 })).toThrow(/Usage: node scripts\/hosted-compatibility-journey/);
  });
it.each(['http://public.example', 'https://secret:private@selected.example', 'https://selected.example/path'])('refuses unsafe origin before any credentials or remote story actions: %s', origin => {
  expect(() => execFileSync(process.execPath, [script, '--origin', origin, '--project-ref', 'abcdefghijklmnopqrst', '--credentials', '/does-not-exist', '--journal', '/does-not-exist-story', '--confirm-simulated-story'], { env, stdio: 'pipe', timeout: 5000 }))
    .toThrow(/Use an exact HTTPS app origin or loopback HTTP origin/);
});
it('refuses an existing private run journal before login or any repeated story mutation', () => {
  const temporary = mkdtempSync(`${tmpdir()}/hosted-story-guard-`);
  try {
    const actors = ['maya', 'jordan', 'priya', ...Array.from({ length: 9 }, (_, index) => `customer-00000000-0000-4000-8000-${String(index + 4).padStart(12, '0')}`), 'operator_demo', 'manager_demo'];
    const manifest = `${temporary}/manifest.json`; const journal = `${temporary}/existing.json`;
    writeFileSync(manifest, JSON.stringify({ projectRef: 'abcdefghijklmnopqrst', supabaseUrl: 'https://abcdefghijklmnopqrst.supabase.co', status: 'complete', accounts: actors.map(actorId => ({ actorId, status: 'bound', userId: randomUUID(), email: `${actorId}@fixture.example`, password: 'fake-password-never-transmitted' })) }), { mode: 0o600 });
    writeFileSync(journal, 'EXISTING_STORY_CANARY', { mode: 0o600 });
    expect(() => execFileSync(process.execPath, [script, '--origin', 'http://127.0.0.1:1', '--project-ref', 'abcdefghijklmnopqrst', '--credentials', manifest, '--journal', journal, '--confirm-simulated-story'], { env, stdio: 'pipe', timeout: 5000 })).toThrow(/EEXIST/);
    expect(readFileSync(journal, 'utf8')).toBe('EXISTING_STORY_CANARY');
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});
