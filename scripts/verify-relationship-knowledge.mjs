import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', 'ambassadors_relationship_knowledge_test'],
  'Usage: node scripts/verify-relationship-knowledge.mjs --confirm-disposable-db ambassadors_relationship_knowledge_test');
const root = fileURLToPath(new URL('../', import.meta.url));
const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'tests/server/relationship-knowledge-evaluation.test.ts'], {
  cwd: root, env: { PATH: process.env.PATH, NODE_ENV: 'test', AMBASSADORS_RELATIONSHIP_KNOWLEDGE_EVALUATION: 'true' },
  stdio: 'inherit', timeout: 180000,
});
if (result.error) throw new Error('The isolated knowledge evaluation could not complete.');
process.exitCode = result.status ?? 1;
