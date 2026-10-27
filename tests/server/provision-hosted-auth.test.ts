import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const script = new URL('../../scripts/provision-hosted-auth.mjs', import.meta.url);
const projectRef = 'a'.repeat(20);

function isolatedEnv(extra: Partial<NodeJS.ProcessEnv> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.SUPABASE_URL;
  delete env.SUPABASE_SERVICE_ROLE_KEY;
  delete env.AMBASSADORS_AUTH_ALLOWED_PROJECT_REF;
  delete env.AMBASSADORS_AUTH_CREDENTIALS_FILE;
  Object.assign(env, extra);
  return env;
}

function run(args: string[], env: NodeJS.ProcessEnv = isolatedEnv()) {
  return spawnSync(process.execPath, [script.pathname, ...args], {
    env,
    encoding: 'utf8',
  });
}

describe('hosted auth provisioner safeguards', () => {
  it('requires the explicit target project confirmation before configuration or network access', () => {
    const result = run([]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('exact allowlisted project ref');
  });

  it('rejects a project URL that does not match the exact allowlisted and confirmed ref', () => {
    const privateSentinel = 'service-role-secret-must-not-print';
    const result = run(['--confirm-project-ref', projectRef], isolatedEnv({
      AMBASSADORS_AUTH_ALLOWED_PROJECT_REF: projectRef,
      SUPABASE_URL: `https://${'b'.repeat(20)}.supabase.co`,
      SUPABASE_SERVICE_ROLE_KEY: privateSentinel,
    }));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('does not match the allowlisted Ambassadors project ref');
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(privateSentinel);
  });

  it('rejects local, custom-domain, and unconfirmed project URLs before creating users', () => {
    const result = run(['--confirm-project-ref', projectRef], isolatedEnv({
      AMBASSADORS_AUTH_ALLOWED_PROJECT_REF: projectRef,
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_SERVICE_ROLE_KEY: 'test-only-key',
    }));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('exact hosted <project-ref>.supabase.co origin');
  });
});
