import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
const script = resolve('scripts/configure-hosted-scheduler.mjs');
const folders: string[] = [];
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test' };
afterEach(() => { for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true }); });
function folder() { const path = mkdtempSync(`${tmpdir()}/hosted-scheduler-tool-`); folders.push(path); return path; }
describe('explicit database scheduler configuration artifact', () => {
  it.each([[], ['--project-ref', 'foreign', '--enable'], ['--project-ref', 'swvvnbnatmxuzfptufkc', '--enable', '--disable'], ['--unknown']].map(args => ({ args })))('refuses invalid intent before writing any artifact %#', ({ args }) => {
    const path = folder(); expect(() => execFileSync(process.execPath, [script, ...args], { cwd: path, env, stdio: 'pipe' })).toThrow(); expect(readdirSync(path)).toEqual([]);
  });
  it('writes an owner-only replay-bound enable artifact without touching a database or allowing overwrite', () => {
    const path = folder(); const output = `${path}/enable.sql`;
    const args = [script, '--project-ref', 'swvvnbnatmxuzfptufkc', '--enable', '--execution-enabled', '--output', output];
    execFileSync(process.execPath, args, { cwd: path, env, stdio: 'pipe' });
    const sql = readFileSync(output, 'utf8'); expect(statSync(output).mode & 0o077).toBe(0);
    expect(sql.indexOf('if found then')).toBeLessThan(sql.indexOf('create extension'));
    expect(sql).toContain("'ambassadors-relationship-observer','* * * * *'");
    expect(sql).toContain("'ambassadors-relationship-execution','* * * * *'");
    expect(sql).not.toContain('net.http'); expect(sql).not.toContain('https://');
    expect(() => execFileSync(process.execPath, args, { cwd: path, env, stdio: 'pipe' })).toThrow();
  });
  it('writes a cleanup artifact for only the owned jobs without installing or dropping cron', () => {
    const path = folder(); const output = `${path}/disable.sql`;
    execFileSync(process.execPath, [script, '--project-ref', 'swvvnbnatmxuzfptufkc', '--disable', '--output', output], { cwd: path, env, stdio: 'pipe' });
    const sql = readFileSync(output, 'utf8');
    expect(sql).toContain('cron.unschedule(jobid)'); expect(sql).toContain("jobname in ('ambassadors-relationship-observer','ambassadors-relationship-execution')");
    expect(sql).not.toMatch(/create extension|drop extension/i);
    expect(sql).toMatch(/scheduler_configure\(false,false,'scheduler-/);
  });
});
