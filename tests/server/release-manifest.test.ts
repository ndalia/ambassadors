import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createReleaseManifest } from '../../scripts/release-manifest.mjs';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ambassadors-release-')); directories.push(root);
  for (const path of ['output/release', 'supabase/migrations', '.next']) mkdirSync(join(root, path), { recursive: true });
  const write = (path: string, content: string) => writeFileSync(join(root, path), content);
  write('.gitignore', '.next/\noutput/\n'); write('package-lock.json', '{}'); write('.next/BUILD_ID', 'fixture-build');
  write('supabase/migrations/20261103000000_fixture.sql', 'select 1;');
  const report = { success: true, numFailedTests: 0, numPassedTests: 3, numPendingTests: 0, numTodoTests: 0 };
  write('output/release/unit-tests.json', JSON.stringify({ ...report, numPendingTests: 2 }));
  write('output/release/integration-tests.json', JSON.stringify(report));
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git(['init', '--quiet']); git(['add', '.']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture']);
  return { root, write, report };
}

it('binds passing reports, migration hashes and production build to the exact clean commit, retaining optional skips', () => {
  const f = fixture(); const manifest = createReleaseManifest(f.root);
  expect(manifest).toMatchObject({ releasable: true, workingTreeClean: true, buildId: 'fixture-build', migrationVersion: '20261103000000',
    tests: { unit: { passed: 3, skipped: 2 }, integration: { passed: 3, skipped: 0 } } });
  expect(manifest.commit).toMatch(/^[a-f0-9]{40}$/); expect(manifest.migrations[0].sha256).toMatch(/^[a-f0-9]{64}$/);
  f.write('untracked-source.ts', 'export const changed = true;');
  expect(createReleaseManifest(f.root).releasable).toBe(false);
});

it.each([{ numPendingTests: 1 }, { numFailedTests: 1 }, { success: false }, { numPassedTests: 0 }])('rejects incomplete required integration evidence: %o', change => {
  const f = fixture(); f.write('output/release/integration-tests.json', JSON.stringify({ ...f.report, ...change }));
  expect(() => createReleaseManifest(f.root)).toThrow();
});
