import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

for (const filename of ['record-skincare-demo.mjs', 'verify-live-skincare-telegram.mjs']) {
  describe(`${filename} explicit execution guard`, () => {
    for (const args of [[], ['--unknown'], ['--confirm'], ['--help']]) {
      it(`refuses ${args.join(' ') || 'default invocation'} before creating artifacts`, () => {
        const directory = mkdtempSync(join(tmpdir(), 'ambassadors-mvp-tool-safety-')); directories.push(directory);
        const result = spawnSync(process.execPath, [fileURLToPath(new URL(`../../scripts/${filename}`, import.meta.url)), ...args], {
          cwd: directory, env: { ...process.env, AMBASSADORS_PLAYWRIGHT_RUNTIME: join(directory, 'must-not-load') }, timeout: 10000, encoding: 'utf8',
        });
        expect(result.error).toBeUndefined(); expect(result.status).not.toBe(0);
        expect(result.stderr).toMatch(/Usage:|Use --confirm-single-maya-experience/);
        expect(result.stderr).not.toMatch(/Cannot find module|The dedicated local skincare database read failed/);
        expect(readdirSync(directory)).toEqual([]);
      });
    }
  });
}

describe('recording origin guard', () => {
  for (const origin of ['https://example.com', 'http://example.com:3016', 'http://user:password@127.0.0.1:3016', 'http://127.0.0.1:3016/path', 'http://127.0.0.1:3016/?token=example']) {
    it(`rejects ${origin} before loading Playwright or writing output`, () => {
      const directory = mkdtempSync(join(tmpdir(), 'ambassadors-mvp-tool-safety-')); directories.push(directory);
      const result = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/record-skincare-demo.mjs', import.meta.url)), '--confirm-recording-mutations'], {
        cwd: directory, env: { ...process.env, AMBASSADORS_DEMO_URL: origin, AMBASSADORS_PLAYWRIGHT_RUNTIME: join(directory, 'must-not-load') }, timeout: 10000, encoding: 'utf8',
      });
      expect(result.error).toBeUndefined(); expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('An exact HTTP loopback origin is required.');
      expect(result.stderr).not.toContain('Cannot find module'); expect(readdirSync(directory)).toEqual([]);
    });
  }
});
