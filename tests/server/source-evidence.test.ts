import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertBuildEvidence,
  assertSourceEvidence,
  buildEvidencePath,
  readBuildEvidence,
  readSourceEvidence,
  stampTestReport,
} from '../../scripts/source-evidence.mjs';
import { reportTargets } from '../../scripts/test-with-evidence.mjs';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ambassadors-source-evidence-'));
  roots.push(root);
  writeFileSync(join(root, 'source.ts'), 'export const value = 1;\n');
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['add', 'source.ts'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture'], { cwd: root });
  return root;
}

function buildMarker(root: string, evidence: ReturnType<typeof readSourceEvidence>, buildId = 'fixture-build', distDir = '.next') {
  mkdirSync(join(root, distDir), { recursive: true });
  writeFileSync(join(root, distDir, 'BUILD_ID'), `${buildId}\n`);
  writeFileSync(join(root, distDir, 'ambassadors-source.json'), JSON.stringify({ ...evidence, buildId }));
}

describe('source-bound release evidence', () => {
  it('hashes tracked names and bytes, ignores untracked files, and rejects stale or changed source', () => {
    const root = fixture();
    const evidence = readSourceEvidence(root);
    writeFileSync(join(root, 'ignored-output.json'), 'generated\n');
    expect(readSourceEvidence(root)).toEqual(evidence);
    expect(() => assertSourceEvidence(root, { ...evidence, sourceCommit: '0'.repeat(40) })).toThrow(/source changed|commit/i);
    writeFileSync(join(root, 'source.ts'), 'export const value = 2;\n');
    expect(() => assertSourceEvidence(root, evidence)).toThrow(/source changed/i);
  });

  it('stamps only an existing passing report with current source evidence', () => {
    const root = fixture();
    const evidence = readSourceEvidence(root);
    const reportPath = join(root, 'output/release/unit-tests.json');
    mkdirSync(join(root, 'output/release'), { recursive: true });
    writeFileSync(reportPath, JSON.stringify({ success: true, numFailedTests: 0, numPassedTests: 2 }));
    stampTestReport(root, reportPath, evidence);
    expect(JSON.parse(readFileSync(reportPath, 'utf8')).ambassadorsEvidence).toEqual(evidence);
    expect(() => stampTestReport(root, join(root, 'output/release/missing.json'), evidence)).toThrow(/missing|invalid/i);
    writeFileSync(join(root, 'output/release/failed.json'), JSON.stringify({ success: false, numFailedTests: 1 }));
    expect(() => stampTestReport(root, join(root, 'output/release/failed.json'), evidence)).toThrow(/did not pass/i);
    writeFileSync(join(root, 'source.ts'), 'export const value = 3;\n');
    expect(() => stampTestReport(root, reportPath, evidence)).toThrow(/source changed/i);
  });

  it('requires build evidence to match both BUILD_ID and tracked source', () => {
    const root = fixture();
    const evidence = readSourceEvidence(root);
    buildMarker(root, evidence);
    expect(assertBuildEvidence(root)).toMatchObject({ buildId: 'fixture-build', sourceCommit: evidence.sourceCommit, trackedFilesSha256: evidence.trackedFilesSha256 });
    writeFileSync(join(root, '.next/BUILD_ID'), 'new-build\n');
    expect(() => assertBuildEvidence(root)).toThrow(/build/i);
    buildMarker(root, evidence, 'new-build');
    writeFileSync(join(root, 'source.ts'), 'export const value = 4;\n');
    expect(() => assertBuildEvidence(root)).toThrow(/source changed/i);
    rmSync(join(root, '.next/ambassadors-source.json'));
    expect(() => assertBuildEvidence(root)).toThrow(/missing|invalid/i);
  });

  it('stamps only JSON reporter outputs while preserving other reporter files', () => {
    expect(reportTargets(['--reporter=json', '--outputFile=output/release/unit.json'])).toEqual({
      allPaths: ['output/release/unit.json'], jsonPaths: ['output/release/unit.json'],
    });
    expect(reportTargets(['--reporter=junit', '--outputFile=output/release/unit.xml'])).toEqual({
      allPaths: ['output/release/unit.xml'], jsonPaths: [],
    });
    expect(reportTargets(['--outputFile.json=output/release/unit.json', '--outputFile.junit=output/release/unit.xml'])).toEqual({
      allPaths: ['output/release/unit.json', 'output/release/unit.xml'], jsonPaths: ['output/release/unit.json'],
    });
  });

  it('binds an alternate Next dist directory without permitting output outside the repository', () => {
    const root = fixture();
    const evidence = readSourceEvidence(root);
    const distDir = '.next-skincare-build';
    buildMarker(root, evidence, 'skincare-build', distDir);
    expect(readBuildEvidence(root, distDir)).toMatchObject({ buildId: 'skincare-build' });
    expect(assertBuildEvidence(root, 'skincare-build', distDir)).toMatchObject({ buildId: 'skincare-build' });
    expect(buildEvidencePath(root, distDir)).toBe(join(root, distDir, 'ambassadors-source.json'));
    expect(() => assertBuildEvidence(root, 'skincare-build')).toThrow(/missing|invalid/i);
    expect(() => buildEvidencePath(root, '../outside')).toThrow(/outside/i);
  });
});
