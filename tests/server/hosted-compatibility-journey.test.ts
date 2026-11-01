import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
it.each([
  { mode: 'transport', stage: 'transport_unknown', errorName: 'TypeError', causeCode: 'ECONNRESET' },
  { mode: 'html', stage: 'response_body_unknown', errorName: 'SyntaxError', status: 503, contentType: 'text/html' },
  { mode: 'malformed', stage: 'response_body_unknown', errorName: 'SyntaxError', status: 200, contentType: 'application/json' },
  { mode: 'envelope', stage: 'invalid_envelope', errorName: 'TypeError', status: 200, contentType: 'application/json' },
])('records safe $mode diagnostics before parsing and never retries business work', fixture => {
  const temporary = mkdtempSync(`${tmpdir()}/hosted-story-diagnostic-`);
  try {
    mkdirSync(`${temporary}/app/scripts`, { recursive: true }); const isolatedScript = `${temporary}/app/scripts/hosted-compatibility-journey.mjs`; copyFileSync(script, isolatedScript);
    const actors = ['maya', 'jordan', 'priya', ...Array.from({ length: 9 }, (_, index) => `customer-00000000-0000-4000-8000-${String(index + 4).padStart(12, '0')}`), 'operator_demo', 'manager_demo'];
    const manifest = `${temporary}/manifest.json`; const journal = `${temporary}/story.json`; const preload = `${temporary}/transport.mjs`;
    writeFileSync(manifest, JSON.stringify({ projectRef: 'abcdefghijklmnopqrst', supabaseUrl: 'https://abcdefghijklmnopqrst.supabase.co', status: 'complete', accounts: actors.map(actorId => ({ actorId, status: 'bound', userId: randomUUID(), email: `${actorId}@fixture.example`, password: 'SECRET_PASSWORD_CANARY' })) }), { mode: 0o600 });
    const transport = fixture.mode === 'transport'
      ? "globalThis.fetch=async()=>{throw new TypeError('SECRET_TRANSPORT_CANARY',{cause:{code:'ECONNRESET',message:'SECRET_TRANSPORT_CANARY'}})};"
      : `globalThis.fetch=async()=>new Response(${JSON.stringify(fixture.mode === 'html' ? '<html>SECRET_RESPONSE_CANARY</html>' : fixture.mode === 'malformed' ? '{"secret":"SECRET_RESPONSE_CANARY",' : '{"secret":"SECRET_RESPONSE_CANARY"}')},{status:${fixture.status},headers:{'content-type':${JSON.stringify(fixture.contentType)}}});`;
    writeFileSync(preload, transport); let output = '';
    try { execFileSync(process.execPath, ['--import', preload, isolatedScript, '--origin', 'http://127.0.0.1:1', '--project-ref', 'abcdefghijklmnopqrst', '--credentials', manifest, '--journal', journal, '--confirm-simulated-story'], { env, stdio: 'pipe', timeout: 5000 }); throw new Error('Expected the unknown request to stop the script.'); }
    catch (error) { const result = error as { stdout?: Buffer; stderr?: Buffer; status?: number }; expect(result.status).toBe(1); output = (result.stdout?.toString() ?? '') + (result.stderr?.toString() ?? ''); }
    const saved = JSON.parse(readFileSync(journal, 'utf8')); expect(saved.status).toBe('needs_attention'); expect(saved.businessMutationsAttempted).toBe(0); expect(saved.requests).toHaveLength(1);
    expect(saved.unknownStage).toMatchObject({ path: '/api/v1/auth/login', method: 'POST', effect: 'authentication', stage: fixture.stage, errorName: fixture.errorName });
    if (fixture.mode === 'transport') expect(saved.unknownStage.causeCode).toBe('ECONNRESET');
    else { expect(saved.requests[0].httpStatus).toBe(fixture.status); expect(saved.requests[0].contentType).toBe(fixture.contentType); }
    const all = output + JSON.stringify(saved) + readFileSync(`${temporary}/app/output/hosted-compatibility/journey.json`, 'utf8');
    for (const secret of ['SECRET_PASSWORD_CANARY', 'SECRET_RESPONSE_CANARY', 'SECRET_TRANSPORT_CANARY']) expect(all).not.toContain(secret);
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});
