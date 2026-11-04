import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

export const SOURCE_EVIDENCE_SCHEMA_VERSION = 1;
export const DEFAULT_NEXT_DIST_DIR = '.next';

const commitPattern = /^[0-9a-f]{40,64}$/;
const hashPattern = /^[0-9a-f]{64}$/;

function repoRoot(root) {
  const value = resolve(root ?? process.cwd());
  if (!value) throw new Error('A repository root is required for source evidence.');
  return value;
}

function git(root, args, encoding = 'utf8') {
  try {
    return execFileSync('git', args, { cwd: root, encoding, maxBuffer: 32 * 1024 * 1024 });
  } catch {
    throw new Error('Could not read the repository source evidence.');
  }
}

function trackedPath(root, name) {
  if (!name || isAbsolute(name)) throw new Error('The repository contains an invalid tracked path.');
  const target = resolve(root, name);
  const rest = relative(root, target);
  if (rest === '' || rest === '..' || rest.startsWith('../') || isAbsolute(rest)) {
    throw new Error('The repository contains an unsafe tracked path.');
  }
  return target;
}

function trackedBytes(root, name) {
  const target = trackedPath(root, name);
  try {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) return Buffer.from(readlinkSync(target), 'utf8');
    if (!stat.isFile()) throw new Error('not a regular file');
    return readFileSync(target);
  } catch {
    throw new Error('A tracked source file could not be read.');
  }
}

function trackedFiles(root) {
  const raw = git(root, ['ls-files', '-z'], 'buffer');
  return raw.toString('utf8').split('\0').filter(Boolean).sort((left, right) => Buffer.from(left).compare(Buffer.from(right)));
}

function validateEvidence(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.schemaVersion !== SOURCE_EVIDENCE_SCHEMA_VERSION
    || typeof value.sourceCommit !== 'string' || !commitPattern.test(value.sourceCommit)
    || typeof value.trackedFilesSha256 !== 'string' || !hashPattern.test(value.trackedFilesSha256)) {
    throw new Error('The source evidence is invalid.');
  }
  return {
    schemaVersion: SOURCE_EVIDENCE_SCHEMA_VERSION,
    sourceCommit: value.sourceCommit,
    trackedFilesSha256: value.trackedFilesSha256,
  };
}

function sourceHash(root, files) {
  const hash = createHash('sha256');
  hash.update(`ambassadors-source-evidence-v${SOURCE_EVIDENCE_SCHEMA_VERSION}\0${files.length}\0`, 'utf8');
  for (const name of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    const bytes = trackedBytes(root, name);
    hash.update(`${nameBytes.byteLength}:`, 'ascii');
    hash.update(nameBytes);
    hash.update('\0', 'ascii');
    hash.update(`${bytes.byteLength}:`, 'ascii');
    hash.update(bytes);
    hash.update('\0', 'ascii');
  }
  return hash.digest('hex');
}

export function readSourceEvidence(root = process.cwd()) {
  const resolvedRoot = repoRoot(root);
  const sourceCommit = git(resolvedRoot, ['rev-parse', 'HEAD']).trim();
  if (!commitPattern.test(sourceCommit)) throw new Error('The repository source commit could not be verified.');
  const files = trackedFiles(resolvedRoot);
  return {
    schemaVersion: SOURCE_EVIDENCE_SCHEMA_VERSION,
    sourceCommit,
    trackedFilesSha256: sourceHash(resolvedRoot, files),
  };
}

export function assertSourceEvidence(root, evidence) {
  const expected = validateEvidence(evidence);
  const actual = readSourceEvidence(root);
  if (actual.sourceCommit !== expected.sourceCommit || actual.trackedFilesSha256 !== expected.trackedFilesSha256) {
    throw new Error('Tracked source changed while the evidence-bound command was running.');
  }
  return actual;
}

function ownedFile(root, path) {
  const resolvedRoot = repoRoot(root);
  if (typeof path !== 'string' || path.length === 0) throw new Error('The generated evidence path is invalid.');
  const target = resolve(resolvedRoot, path);
  const rest = relative(resolvedRoot, target);
  if (!path || rest === '' || rest === '..' || rest.startsWith('../') || isAbsolute(rest)) {
    throw new Error('The generated evidence path is outside the repository.');
  }
  return target;
}

export function stampTestReport(root, reportPath, evidence) {
  const resolvedRoot = repoRoot(root);
  const target = ownedFile(resolvedRoot, reportPath);
  const expected = validateEvidence(evidence);
  assertSourceEvidence(resolvedRoot, expected);
  let report;
  try {
    report = JSON.parse(readFileSync(target, 'utf8'));
  } catch {
    throw new Error('The produced test report is missing or invalid.');
  }
  if (!report || typeof report !== 'object' || Array.isArray(report) || report.success !== true || report.numFailedTests !== 0) {
    throw new Error('The produced test report did not pass.');
  }
  const stamped = { ...report, ambassadorsEvidence: expected };
  const text = `${JSON.stringify(stamped, null, 2)}\n`;
  try {
    if (lstatSync(target).isSymbolicLink()) throw new Error('symlink target');
    mkdirSync(resolve(target, '..'), { recursive: true });
    writeFileSync(target, text, { mode: 0o600 });
  } catch {
    throw new Error('The produced test report could not be stamped.');
  }
  return stamped;
}

export function readBuildEvidence(root = process.cwd(), distDir = DEFAULT_NEXT_DIST_DIR) {
  const resolvedRoot = repoRoot(root);
  const markerPath = buildEvidencePath(resolvedRoot, distDir);
  let marker;
  try {
    marker = JSON.parse(readFileSync(markerPath, 'utf8'));
  } catch {
    throw new Error('The production build source evidence is missing or invalid.');
  }
  const source = validateEvidence(marker);
  if (typeof marker.buildId !== 'string' || marker.buildId.trim() === '') throw new Error('The production build source evidence is invalid.');
  return { ...source, buildId: marker.buildId };
}

export function assertBuildEvidence(root = process.cwd(), expectedBuildId, distDir = DEFAULT_NEXT_DIST_DIR) {
  const resolvedRoot = repoRoot(root);
  const marker = readBuildEvidence(resolvedRoot, distDir);
  let buildId;
  try { buildId = readFileSync(buildIdPath(resolvedRoot, distDir), 'utf8').trim(); }
  catch { throw new Error('The production build ID is missing or invalid.'); }
  if (!buildId || marker.buildId !== buildId || expectedBuildId !== undefined && marker.buildId !== expectedBuildId) {
    throw new Error('The production build source evidence does not match the build.');
  }
  assertSourceEvidence(resolvedRoot, marker);
  return marker;
}

export function buildEvidencePath(root = process.cwd(), distDir = DEFAULT_NEXT_DIST_DIR) {
  return ownedFile(repoRoot(root), `${distDir || DEFAULT_NEXT_DIST_DIR}/ambassadors-source.json`);
}

export function buildIdPath(root = process.cwd(), distDir = DEFAULT_NEXT_DIST_DIR) {
  return ownedFile(repoRoot(root), `${distDir || DEFAULT_NEXT_DIST_DIR}/BUILD_ID`);
}
