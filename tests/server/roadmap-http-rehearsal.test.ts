import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/verify-roadmap-http.mjs', import.meta.url));
it('fails before database access if the explicit PostgREST binary is unavailable', () => {
  try {
    execFileSync(process.execPath, [script], { env: { NODE_ENV: 'test', PATH: '/nonexistent', AMBASSADORS_POSTGREST_BIN: '/nonexistent/postgrest' }, stdio: 'pipe' });
    expect.fail('The missing binary must fail closed');
  } catch (error) {
    const result = error as { stderr: Buffer };
    expect(result.stderr.toString()).toContain('BLOCKED: PostgREST is unavailable');
    expect(result.stderr.toString()).not.toContain('PostgreSQL rehearsal command failed');
  }
});
it('rejects unknown command arguments without echoing possible credential values', () => {
  try {
    execFileSync(process.execPath, [script, '--token=private-argument-canary'], { env: { NODE_ENV: 'test', PATH: '/nonexistent', TWILIO_AUTH_TOKEN: 'private-environment-canary' }, stdio: 'pipe' });
    expect.fail('Unknown arguments must fail closed');
  } catch (error) {
    const text = (error as { stderr: Buffer }).stderr.toString();
    expect(text).toContain('Usage:'); expect(text).not.toContain('private-argument-canary'); expect(text).not.toContain('private-environment-canary');
  }
});
