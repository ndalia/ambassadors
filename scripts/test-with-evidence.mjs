import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSourceEvidence, readSourceEvidence, stampTestReport } from './source-evidence.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const vitestCli = resolve(projectRoot, 'node_modules/vitest/vitest.mjs');

export function reportTargets(args) {
  const reporters = new Set();
  const targets = new Map();
  const addReporter = value => {
    for (const reporter of String(value).split(',')) if (reporter.trim()) reporters.add(reporter.trim().toLowerCase());
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--reporter') {
      if (args[index + 1] && !args[index + 1].startsWith('-')) addReporter(args[++index]);
    } else if (argument.startsWith('--reporter=')) addReporter(argument.slice('--reporter='.length));
  }
  const addTarget = (path, reporter) => {
    if (!path || path.startsWith('-')) return;
    const isJson = reporter ? reporter.toLowerCase() === 'json' : reporters.has('json');
    targets.set(path, Boolean(targets.get(path)) || isJson);
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--outputFile') {
      const value = args[index + 1];
      if (value && !value.startsWith('-')) { addTarget(value); index += 1; }
    } else if (argument.startsWith('--outputFile=')) {
      addTarget(argument.slice('--outputFile='.length));
    } else if (argument.startsWith('--outputFile.')) {
      const value = argument.slice('--outputFile.'.length);
      const separator = value.indexOf('=');
      if (separator >= 0) addTarget(value.slice(separator + 1), value.slice(0, separator));
      else if (args[index + 1] && !args[index + 1].startsWith('-')) { addTarget(args[++index], value); }
    }
  }
  const allPaths = [...targets.keys()];
  return { allPaths, jsonPaths: allPaths.filter(path => targets.get(path)) };
}

function ownedReport(root, path) {
  if (!path || isAbsolute(path)) {
    const resolved = path ? resolve(path) : '';
    const rest = resolved ? relative(root, resolved) : '';
    if (!resolved || rest === '' || rest === '..' || rest.startsWith('../') || isAbsolute(rest)) throw new Error('The test report path must remain inside the repository.');
    return resolved;
  }
  const resolved = resolve(root, path);
  const rest = relative(root, resolved);
  if (rest === '' || rest === '..' || rest.startsWith('../') || isAbsolute(rest)) throw new Error('The test report path must remain inside the repository.');
  return resolved;
}

function removeStaleReport(path) {
  if (!existsSync(path)) return;
  if (lstatSync(path).isDirectory()) throw new Error('The test report target is a directory.');
  unlinkSync(path);
}

export function main(args = process.argv.slice(2)) {
  const parsedTargets = reportTargets(args);
  const targets = parsedTargets.allPaths.map(path => ownedReport(projectRoot, path));
  const jsonTargets = parsedTargets.jsonPaths.map(path => ownedReport(projectRoot, path));
  let exitCode = 1;
  try {
    for (const target of targets) removeStaleReport(target);
    const sourceEvidence = readSourceEvidence(projectRoot);
    const result = spawnSync(process.execPath, [vitestCli, 'run', ...args], {
      cwd: projectRoot,
      env: process.env,
      stdio: 'inherit',
    });
    if (result.error || result.status !== 0) {
      console.error(result.error ? 'The test command could not be started.' : 'The test command failed.');
      exitCode = result.status ?? 1;
    } else {
      assertSourceEvidence(projectRoot, sourceEvidence);
      for (const target of jsonTargets) stampTestReport(projectRoot, target, sourceEvidence);
      exitCode = 0;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'The test evidence could not be recorded.');
    exitCode = 1;
  }
  return exitCode;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
