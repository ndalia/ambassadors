import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSourceEvidence, buildEvidencePath, buildIdPath, readSourceEvidence, SOURCE_EVIDENCE_SCHEMA_VERSION } from './source-evidence.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const nextDistDir = process.env.AMBASSADORS_NEXT_DIST_DIR?.trim() || '.next';
const buildMarker = buildEvidencePath(projectRoot, nextDistDir);
const buildIdFile = buildIdPath(projectRoot, nextDistDir);
const nextCli = join(projectRoot, 'node_modules', 'next', 'dist', 'bin', 'next');

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

try {
  const sourceEvidence = readSourceEvidence(projectRoot);
  if (existsSync(buildMarker)) unlinkSync(buildMarker);
  const result = spawnSync(process.execPath, [nextCli, 'build', '--webpack', ...process.argv.slice(2)], {
    cwd: projectRoot,
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error || result.status !== 0) {
    console.error(result.error ? 'The production build could not be started.' : 'The production build failed.');
    process.exitCode = result.status ?? 1;
  } else {
    assertSourceEvidence(projectRoot, sourceEvidence);
    const buildId = readFileSync(buildIdFile, 'utf8').trim();
    if (!buildId) throw new Error('The production build did not produce a build ID.');
    writeFileSync(buildMarker, `${JSON.stringify({ schemaVersion: SOURCE_EVIDENCE_SCHEMA_VERSION, buildId, ...sourceEvidence }, null, 2)}\n`, { mode: 0o600 });
  }
} catch (error) {
  fail(error instanceof Error ? error.message : 'The production build evidence could not be recorded.');
}
