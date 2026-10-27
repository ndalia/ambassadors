import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/verify-customer-agent.mjs', import.meta.url));
const fixtures: string[] = [];

function tempDirectory() {
  const directory = mkdtempSync(join(tmpdir(), 'ambassadors-customer-agent-harness-'));
  fixtures.push(directory);
  return directory;
}

function run(statePath: string, demoUrl: string, phase = 'prepare') {
  const result = spawnSync(process.execPath, [script, '--phase', phase], {
    encoding: 'utf8',
    timeout: 5_000,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'test',
      AMBASSADORS_DEMO_URL: demoUrl,
      AMBASSADORS_CUSTOMER_AGENT_STATE_FILE: statePath,
    },
  });
  return { ...result, report: JSON.parse(result.stdout) };
}

afterEach(() => {
  while (fixtures.length) rmSync(fixtures.pop()!, { recursive: true, force: true });
});

describe('customer-agent restart harness safety', () => {
  it('rejects non-loopback HTTP before making a request or creating state', () => {
    const statePath = join(tempDirectory(), 'state.json');
    const result = run(statePath, 'http://example.com');

    expect(result.status).not.toBe(0);
    expect(result.report).toMatchObject({ status: 'FAILED', step: 'configuration.loopback_http_only' });
    expect(existsSync(statePath)).toBe(false);
  });

  it('rejects a state file inside the repository before making a request', () => {
    const statePath = resolve(process.cwd(), '.customer-agent-harness-test-state.json');
    const result = run(statePath, 'http://127.0.0.1:1');

    expect(result.status).not.toBe(0);
    expect(result.report).toMatchObject({ status: 'FAILED', step: 'configuration.state_file_outside_repo' });
    expect(existsSync(statePath)).toBe(false);
  });

  it('refuses to overwrite an existing out-of-repository state file', () => {
    const statePath = join(tempDirectory(), 'state.json');
    writeFileSync(statePath, 'preserve this file', { mode: 0o600 });
    const result = run(statePath, 'http://127.0.0.1:1');

    expect(result.status).not.toBe(0);
    expect(result.report).toMatchObject({ status: 'FAILED', step: 'prepare.state_file_must_not_exist' });
    expect(readFileSync(statePath, 'utf8')).toBe('preserve this file');
  });

  it('rejects a resume state file with permissions wider than 0600 before making a request', () => {
    if (process.platform === 'win32') return;
    const statePath = join(tempDirectory(), 'state.json');
    writeFileSync(statePath, '{}', { mode: 0o644 });
    chmodSync(statePath, 0o644);
    const result = run(statePath, 'http://127.0.0.1:1', 'resume');

    expect(result.status).not.toBe(0);
    expect(result.report).toMatchObject({ status: 'FAILED', step: 'resume.state_file_mode_600' });
  });
});
