import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha256 = content => createHash('sha256').update(content).digest('hex');

export function createReleaseManifest(root) {
  const read = path => readFileSync(resolve(root, path));
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const tests = {};
  for (const name of ['unit', 'integration']) {
    const content = read(`output/release/${name}-tests.json`);
    const result = JSON.parse(content);
    assert.equal(result.success, true, `${name} checks did not pass.`);
    assert.equal(result.numFailedTests, 0, `${name} checks include failures.`);
    assert.ok(result.numPassedTests > 0, `${name} checks ran no passing tests.`);
    if (name === 'integration') assert.equal(result.numPendingTests + (result.numTodoTests ?? 0), 0, 'Required integration checks must not be skipped.');
    tests[name] = { passed: result.numPassedTests, skipped: result.numPendingTests,
      todo: result.numTodoTests ?? 0, reportSha256: sha256(content) };
  }
  const migrations = readdirSync(resolve(root, 'supabase/migrations')).filter(name => name.endsWith('.sql')).sort()
    .map(name => ({ name, sha256: sha256(read(`supabase/migrations/${name}`)) }));
  assert.ok(migrations.length > 0, 'No migration evidence found.');
  const buildId = read('.next/BUILD_ID').toString().trim();
  assert.ok(buildId.length > 0, 'No production build ID found.');
  const workingTreeClean = git(['status', '--porcelain']).length === 0;
  return { schemaVersion: 1, createdAt: new Date().toISOString(), commit: git(['rev-parse', 'HEAD']),
    workingTreeClean, releasable: workingTreeClean, node: process.version, buildId,
    integrationDatabaseImage: process.env.AMBASSADORS_TEST_POSTGRES_IMAGE ?? null,
    lockfileSha256: sha256(read('package-lock.json')), migrationVersion: migrations.at(-1).name.split('_')[0],
    migrations, tests, ciRunUrl: process.env.GITHUB_ACTIONS === 'true'
      ? `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = createReleaseManifest(process.cwd());
  mkdirSync('output/release', { recursive: true });
  writeFileSync('output/release/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Release evidence saved: ${manifest.commit}; releasable=${manifest.releasable}.`);
  if (!manifest.releasable) process.exitCode = 1;
}
