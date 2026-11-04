import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';

// This parent observes only the exact database announced by its own child.
const root = fileURLToPath(new URL('../', import.meta.url));
const pgBin = name => process.env.AMBASSADORS_POSTGRES_BIN_DIR ? join(process.env.AMBASSADORS_POSTGRES_BIN_DIR, name) : name;
const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username, PGDATABASE: 'postgres', PGPASSFILE: '/dev/null', PGCONNECT_TIMEOUT: '3' };
const sql = input => {
  const result = spawnSync(pgBin('psql'), ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, input, encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, 'Interruption verification could not inspect the isolated fixture server.');
  return result.stdout.trim();
};
assert.equal(process.versions.node.split('.')[0], '24', 'Use Node24 for the interruption drill.');
assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;"), 't', 'Requires the isolated loopback fixture server.');
let ownedDatabase;
let temporaryDirectory;
let output = '';
let error = '';
let markerError;
const child = spawn(process.execPath, ['scripts/verify-roadmap-http.mjs'], { cwd: root, env: { PATH: process.env.PATH, ...(process.env.AMBASSADORS_POSTGREST_BIN ? { AMBASSADORS_POSTGREST_BIN: process.env.AMBASSADORS_POSTGREST_BIN } : {}), ...(process.env.AMBASSADORS_POSTGRES_BIN_DIR ? { AMBASSADORS_POSTGRES_BIN_DIR: process.env.AMBASSADORS_POSTGRES_BIN_DIR } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
const timeout = setTimeout(() => child.kill('SIGKILL'), 30_000);
child.stderr.on('data', chunk => { error = (error + chunk).slice(-1000); });
child.stdout.on('data', chunk => {
  output += chunk;
  for (const line of output.split('\n')) {
    let parsed;
    try { parsed = JSON.parse(line); } catch { continue; }
    if (!ownedDatabase && typeof parsed.rehearsalOwnedDatabase === 'string') {
      if (!new RegExp(`^ambassadors_roadmap_http_[0-9]+_${child.pid}_[a-f0-9]{6}$`).test(parsed.rehearsalOwnedDatabase) || typeof parsed.temporaryDirectory !== 'string') {
        markerError = 'Child announced an unexpected owned-resource identity.';
        child.kill('SIGTERM');
        return;
      }
      ownedDatabase = parsed.rehearsalOwnedDatabase;
      temporaryDirectory = parsed.temporaryDirectory;
      child.kill('SIGTERM');
    }
  }
});
try {
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  assert(!markerError, markerError);
  assert(ownedDatabase, `The child never reached the owned-database interruption point: ${error}`);
  assert.equal(code, 143, 'The interrupted child did not exit through its SIGTERM cleanup handler.');
  assert.equal(sql(`select exists(select 1 from pg_database where datname='${ownedDatabase}');`), 'f', 'Interrupted rehearsal left its owned database behind.');
  assert.equal(existsSync(temporaryDirectory), false, 'Interrupted rehearsal left its temporary directory behind.');
  console.log(JSON.stringify({ status: 'PASS_OWNED_REHEARSAL_INTERRUPTION', interruptedAfterDatabaseCreation: true, databaseRemoved: true, temporaryDirectoryRemoved: true }));
} finally {
  clearTimeout(timeout);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  // A failed assertion stays failed; remove only the exact announced child DB.
  if (ownedDatabase && sql(`select exists(select 1 from pg_database where datname='${ownedDatabase}');`) === 't') sql(`drop database "${ownedDatabase}" with(force);`);
}
