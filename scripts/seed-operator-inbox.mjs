import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args.some(arg => arg !== '--fresh') || args.length > 1) {
  console.error('Usage: node scripts/seed-operator-inbox.mjs [--fresh]');
  process.exitCode = 1;
} else {
  const port = process.env.AMBASSADORS_LOCAL_PGPORT || '54329';
  if (!/^\d+$/.test(port)) throw new Error('The local PostgreSQL port must be numeric.');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
  Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: port, PGDATABASE: 'ambassadors_demo_20261028', PGUSER: userInfo().username, PGCONNECT_TIMEOUT: '5' });
  const batch = args.includes('--fresh') ? `fresh-${Date.now()}` : 'default';
  const sql = readFileSync(fileURLToPath(new URL('./seed-operator-inbox.sql', import.meta.url)), 'utf8');
  const result = spawnSync('psql', ['-X', '-qAt', '--set=ON_ERROR_STOP=1', `--set=sample_batch=${batch}`], { input: sql, env, encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    console.error('Operator samples could not be created. Check the isolated local database and available store stock.');
    process.exitCode = 1;
  } else {
    const outcome = JSON.parse(result.stdout.trim());
    console.log(JSON.stringify(outcome, null, 2));
    console.log('Purchase approvals expire after 15 minutes. Use --fresh explicitly for a new pair after expiry or resolution.');
  }
}
