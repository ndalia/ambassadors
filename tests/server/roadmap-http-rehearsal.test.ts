import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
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

it('requires all restart tools before creating a cluster or accessing the shared database', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'ambassadors-restart-tool-check-'));
  const postgrest = join(temporary, 'postgrest');
  writeFileSync(postgrest, '#!/bin/sh\nprintf "PostgREST 16.5\\n"\n');
  chmodSync(postgrest, 0o700);
  try {
    execFileSync(process.execPath, [script, '--restart-drill'], { env: { NODE_ENV: 'test', PATH: '/nonexistent', AMBASSADORS_POSTGREST_BIN: postgrest, AMBASSADORS_POSTGRES_BIN_DIR: '/nonexistent', SUPABASE_SERVICE_ROLE_KEY: 'private-environment-canary' }, stdio: 'pipe' });
    expect.fail('Missing PostgreSQL tools must fail closed');
  } catch (error) {
    const text = (error as { stderr: Buffer }).stderr.toString();
    expect(text).toContain('BLOCKED: PostgreSQL tool initdb is unavailable; no cluster was created.');
    expect(text).not.toContain('PostgreSQL rehearsal command failed');
    expect(text).not.toContain('private-environment-canary');
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});
