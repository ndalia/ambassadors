import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

it('preserves each run and prior passing evidence while app.json remains the latest result', () => {
  const temporary = mkdtempSync(`${tmpdir()}/hosted-app-reports-`);
  try {
    const fixtureRoot = `${temporary}/app`;
    mkdirSync(`${fixtureRoot}/scripts`, { recursive: true });
    const fixtureScript = `${fixtureRoot}/scripts/hosted-compatibility-app.mjs`;
    copyFileSync(script, fixtureScript);
    const preload = `${temporary}/offline.mjs`;
    writeFileSync(preload, "globalThis.fetch = async () => { throw Object.assign(new TypeError('fixture-only-never-sent secret transport message'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }); };\n");
    const actors = ['maya', 'jordan', 'priya', ...Array.from({ length: 9 }, (_, index) => `customer-00000000-0000-4000-8000-${String(index+4).padStart(12,'0')}`), 'operator_demo', 'manager_demo'];
    const credentials = `${temporary}/credentials.json`;
    writeFileSync(credentials, JSON.stringify({ projectRef:'abcdefghijklmnopqrst', supabaseUrl:'https://abcdefghijklmnopqrst.supabase.co', status:'complete', runId:'11111111-1111-4111-8111-111111111111', accounts: actors.map(actorId => ({ actorId, status:'bound', role:actorId==='operator_demo'?'operator':actorId==='manager_demo'?'manager':'customer', email:`${actorId}@fixture.example`, password:'fixture-only-never-sent', userId:actorId })) }), { mode:0o600 });
    const directory = `${fixtureRoot}/output/hosted-compatibility`;
    mkdirSync(`${directory}/app-runs`, { recursive:true });
    const passing = JSON.stringify({ status:'PASSED', checks:['prior-success'] });
    writeFileSync(`${directory}/app-runs/prior-pass.json`, passing);
    writeFileSync(`${directory}/app.json`, passing);
    const reports: { path:string; content:string }[] = [];
    for (let run=0; run<2; run++) {
      if (run === 1) writeFileSync(preload, "globalThis.fetch = async () => new Response('private-response-body', { status: 502, headers: { 'content-type': 'text/html' } });\n");
      const result = spawnSync(process.execPath, ['--import',preload,fixtureScript,'--origin','https://selected.example','--project-ref','abcdefghijklmnopqrst','--credentials',credentials,'--confirm-invited-hosted'], { env, encoding:'utf8', timeout:5000 });
      expect(result.status).toBe(1);
      const summary = JSON.parse(result.stdout.trim());
      expect(summary.status).toBe('FAILED'); expect(summary.reportPath).toContain('/app-runs/');
      const content = readFileSync(summary.reportPath,'utf8');
      expect(JSON.parse(content).failure).toBe('The selected app request could not be verified.');
      expect(JSON.parse(content).failedRequest).toEqual(run === 0 ? { method:'GET', pathname:'/api/v1/auth/config', errorCode:'UND_ERR_CONNECT_TIMEOUT' } : { method:'GET', pathname:'/api/v1/auth/config', status:502, failureType:'NON_JSON_RESPONSE' });
      expect(content).not.toContain('fixture-only-never-sent');
      expect(content).not.toContain('secret transport message');
      expect(content).not.toContain('private-response-body');
      reports.push({ path:summary.reportPath, content });
    }
    expect(reports[0]!.path).not.toBe(reports[1]!.path);
    expect(readFileSync(reports[0]!.path,'utf8')).toBe(reports[0]!.content);
    expect(readFileSync(`${directory}/app-runs/prior-pass.json`,'utf8')).toBe(passing);
    expect(readFileSync(`${directory}/app.json`,'utf8')).toBe(reports[1]!.content);
    expect(readdirSync(`${directory}/app-runs`)).toHaveLength(3);
  } finally { rmSync(temporary,{ recursive:true, force:true }); }
});
