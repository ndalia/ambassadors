import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { awaitOwnedChild, terminateOwnedChild } from '../../scripts/owned-process.mjs';

type TrackedChild = ChildProcess & { __ownedProcessGroup?: boolean; __label?: string };

const parentSource = `
import { spawn } from 'node:child_process';

const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
  stdio: ['ignore', 'ignore', 'ignore'],
});

let stopping = false;
const finish = () => process.stdout.write('grandchild-closed\\n', () => process.exit(0));
process.once('SIGTERM', () => {
  if (stopping) return;
  stopping = true;
  if (grandchild.exitCode !== null || grandchild.signalCode !== null) finish();
  else grandchild.once('close', finish);
});
grandchild.once('error', error => {
  process.stderr.write(String(error));
  process.exit(1);
});
grandchild.once('spawn', () => process.stdout.write('ready\\n'));
`;

async function waitForOutput(output: { value: string }, marker: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (!output.value.includes(marker)) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${marker}. Output: ${output.value}`);
    await wait(10);
  }
}

it('terminates a detached owned process group while the parent waits for its grandchild', async () => {
  if (process.platform === 'win32') return;

  const child = spawn(process.execPath, ['--input-type=module', '-e', parentSource], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as TrackedChild;
  child.__ownedProcessGroup = true;
  child.__label = 'detached process group';
  const output = { value: '' };
  child.stdout?.on('data', chunk => { output.value += String(chunk); });

  try {
    await waitForOutput(output, 'ready\n', 3_000);
    const completion = awaitOwnedChild(child, undefined, 5_000);
    expect(terminateOwnedChild(child)).toBe(true);
    await completion;
    expect(output.value).toContain('grandchild-closed\n');
    expect(child.exitCode).toBe(0);
    expect(child.signalCode).toBeNull();
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      terminateOwnedChild(child, 'SIGKILL');
      await once(child, 'close').catch(() => undefined);
    }
  }
}, 10_000);
