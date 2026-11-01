import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, statSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
const root = resolve('.');
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function directory() { const dir = mkdtempSync(`${tmpdir()}/hosted-provision-test-`); dirs.push(dir); return dir; }
describe('explicit hosted provisioning tools', () => {
  it.each(['provision-hosted-skincare.mjs', 'provision-hosted-logins.mjs'])('refuses %s before creating artifacts or reading runtime credentials', script => {
    const dir = directory();
    expect(() => execFileSync(process.execPath, [`${root}/scripts/${script}`], { cwd: dir, env: { PATH: process.env.PATH, NODE_ENV: 'test' }, stdio: 'pipe' })).toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
  it('renders one owner-only reviewed SQL artifact without contacting any database', () => {
    const dir = directory(); const backup = `${dir}/backup.json`; const output = `${dir}/provision.sql`;
    writeFileSync(backup, '{}', { mode: 0o600 });
    const args = [`${root}/scripts/provision-hosted-skincare.mjs`, '--project-ref', 'swvvnbnatmxuzfptufkc', '--confirm-replace-fictional-northline', '--backup-file', backup, '--output', output];
    execFileSync(process.execPath, args, { cwd: dir, env: { PATH: process.env.PATH, NODE_ENV: 'test' }, stdio: 'pipe' });
    expect(statSync(output).mode & 0o077).toBe(0);
    const sql = readFileSync(output, 'utf8');
    expect(sql).toContain('Refusing unknown customer records'); expect(sql).toContain('Refusing unknown product records');
    expect(sql).toContain('select * into prior from ambassadors_hosted.provision_commands');
    expect(sql).toContain('if found then if prior.fingerprint');
    expect(sql).toContain('execute $seed$');
    expect(sql).not.toContain('current_database()'); expect(sql).not.toContain('truncate table auth.users');
    expect(sql.indexOf('insert into public.auth_bindings select * from saved_auth_bindings')).toBeGreaterThan(sql.indexOf('Cloud Comfort Travel'));
    expect(() => execFileSync(process.execPath, args, { cwd: dir, env: { PATH: process.env.PATH, NODE_ENV: 'test' }, stdio: 'pipe' })).toThrow();
  });
});
