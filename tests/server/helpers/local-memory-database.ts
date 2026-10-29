import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { AppError } from '../../../src/server/errors';

export const MEMORY_DATABASE = 'postgresql://neha@127.0.0.1:54329/ambassadors_a2a_worker_queue_test';
const tables = new Set(['customer_agents', 'a2a_task_messages', 'a2a_task_snapshots', 'agent_delegations', 'auth_bindings', 'customers', 'products', 'inventory']);
const functions = new Set(['ambassadors_a2a_check_with_delegation', 'ambassadors_get_customer_agent_brain', 'ambassadors_worker_enroll',
  'ambassadors_worker_take_due', 'ambassadors_worker_inspect', 'ambassadors_worker_reconcile', 'ambassadors_worker_defer',
  'ambassadors_worker_stop', 'ambassadors_worker_advance', 'ambassadors_worker_renew']);
export const literal = (value: unknown): string => value === null ? 'null' : typeof value === 'boolean' || typeof value === 'number'
  ? String(value) : typeof value === 'object' ? `${literal(JSON.stringify(value))}::jsonb` : `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value: string) => { if (!/^[a-z_][a-z_0-9]*$/.test(value)) throw new Error('UNSAFE_IDENTIFIER'); return value; };

export const auditSql = `select jsonb_build_object('database',current_database(),'host',host(inet_server_addr()),'port',inet_server_port(),'user',session_user,
 'schema',to_regclass('ambassadors_worker_private.jobs')::text,
 'events',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'hash',md5(row_to_json(e)::text)) order by id),'[]'::jsonb) from public.agent_events e),
 'users',(select count(*) from auth.users),'sessions',(select count(*) from auth.sessions),'bindings',(select count(*) from public.auth_bindings),
 'grants',(select count(*) from public.agent_delegations),'agents',(select count(*) from public.customer_agents),'tasks',(select count(*) from public.a2a_task_snapshots),
 'journal',(select count(*) from public.a2a_task_messages),'queue',(select count(*) from ambassadors_worker_private.jobs),'orders',(select count(*) from public.orders),
 'receipts',(select count(*) from public.action_receipts),'mutations',(select count(*) from public.mutation_receipts),'messages',(select count(*) from public.agent_messages),
 'memory',(select count(*) from public.agent_memories),'memoryConsents',(select count(*) from public.agent_memory_consents),'agentTasks',(select count(*) from public.agent_tasks),
 'stock',(select md5(string_agg(id||':'||qty,',' order by id)) from public.inventory),
 'customers',(select md5(string_agg(row_to_json(c)::text,',' order by id)) from public.customers c),
 'otherSessions',(select count(*) from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()));`;

export function assertMemoryBaseline(value: any) {
  if (value?.database !== 'ambassadors_a2a_worker_queue_test' || value.host !== '127.0.0.1' || value.port !== 54329 || value.user !== 'neha'
    || value.schema !== 'ambassadors_worker_private.jobs' || value.stock !== 'cce3dc244bf13565535567ed3b27913f'
    || ['users', 'sessions', 'bindings', 'grants', 'agents', 'tasks', 'journal', 'queue', 'orders', 'receipts', 'mutations', 'messages', 'memory', 'memoryConsents', 'agentTasks', 'otherSessions'].some(key => value[key] !== 0)
    || !Array.isArray(value.events) || value.events.length !== 14
    || createHash('sha256').update(value.events.map((e: any) => `${e.id}:${e.hash}`).join('\n')).digest('hex') !== '7abb32d41587332409fef13fe795a0bca8f200230a823e723118ab470998cac9') {
    throw new Error('EXACT_TARGET_OR_AUDIT_BASELINE_MISMATCH_NO_WRITES_ALLOWED');
  }
}

/** Real PostgreSQL, one outer transaction, no HTTP listener or bearer credential.
 * The fetch shim translates only the SELECT/RPC subset used by the real client.
 * It does not emulate grants, consent, tasks, queues or results. Not PostgREST wire proof.
 */
export async function openMemoryDatabase(target: string) {
  if (target !== MEMORY_DATABASE) throw new Error('EXACT_TARGET_REQUIRED');
  const child = spawn('/opt/homebrew/bin/psql', ['-X', '-qAt', '-w', '-d', target, '-v', 'ON_ERROR_STOP=off'], {
    stdio: ['pipe', 'pipe', 'pipe'], env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', PGCONNECT_TIMEOUT: '5',
      PGPASSFILE: '/dev/null', PGSERVICEFILE: '/dev/null', PGAPPNAME: `memory-adapter-${randomUUID()}` },
  });
  let stdout = '', stderr = '', pending: { marker: string; resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  let serial = Promise.resolve(); let inTransaction = false; let closed = false;
  const completed = new Promise<void>(resolve => child.once('close', () => { closed = true; if (pending) { clearTimeout(pending.timer); pending.reject(new Error('PSQL_CLOSED_TRANSACTION_ROLLED_BACK')); pending = undefined; } resolve(); }));
  function finish() {
    if (!pending || !stdout.includes(pending.marker) || !stderr.includes(pending.marker)) return;
    const current = pending; pending = undefined; clearTimeout(current.timer);
    const out = stdout.slice(0, stdout.indexOf(current.marker)).trim(); const err = stderr.slice(0, stderr.indexOf(current.marker));
    stdout = stdout.slice(stdout.indexOf(current.marker) + current.marker.length).replace(/^\r?\n/, '');
    stderr = stderr.slice(stderr.indexOf(current.marker) + current.marker.length).replace(/^\r?\n/, '');
    const error = err.match(/ERROR:\s+(?:[A-Z0-9]{5}:\s+)?([A-Z_]+)/)?.[1];
    if (error) { current.reject(new AppError(['UNAUTHORIZED', 'CONFLICT', 'INVALID_INPUT', 'NOT_FOUND', 'CONSENT_REQUIRED'].includes(error) ? error : 'INTERNAL_ERROR', 'The local SQL operation was refused.')); return; }
    try { current.resolve(out === 't' ? true : out === 'f' ? false : out ? JSON.parse(out) : null); } catch { current.reject(new Error('UNEXPECTED_SQL_OUTPUT')); }
  }
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; finish(); });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; finish(); });
  child.on('error', () => { if (pending) { clearTimeout(pending.timer); pending.reject(new Error('PSQL_START_FAILED')); pending = undefined; } });
  function raw(sql: string): Promise<any> {
    if (/\bcommit\b|\bprepare\s+transaction\b/i.test(sql)) return Promise.reject(new Error('COMMIT_FORBIDDEN'));
    const run = () => new Promise((resolve, reject) => {
      if (closed) { reject(new Error('PSQL_CLOSED')); return; }
      const marker = `MEMORY_DONE_${randomUUID().replaceAll('-', '')}`;
      pending = { marker, resolve, reject, timer: setTimeout(() => { child.kill('SIGKILL'); reject(new Error('SQL_TIMEOUT_CONNECTION_ROLLBACK')); }, 30_000) };
      child.stdin.write(`${sql}\n\\warn ${marker}\n\\echo ${marker}\n`);
    });
    const result = serial.then(run); serial = result.then(() => undefined, () => undefined); return result;
  }
  async function sql(text: string) {
    if (!inTransaction) throw new Error('ROLLBACK_TRANSACTION_REQUIRED');
    return raw(`savepoint adapter_call;\n${text}\n\\if :ERROR\nrollback to savepoint adapter_call;\n\\endif\nrelease savepoint adapter_call;`);
  }
  const fetchSql: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== 'http://127.0.0.1:1' || !url.pathname.startsWith('/rest/v1/')) throw new Error('NO_NETWORK_ALLOWED');
    const path = url.pathname.slice('/rest/v1/'.length);
    try {
      let value;
      if (path.startsWith('rpc/')) {
        const name = path.slice(4); if (!functions.has(name) || init?.method !== 'POST') throw new Error('UNSUPPORTED_RPC');
        const args = JSON.parse(String(init.body));
        value = await sql(`select coalesce(to_jsonb(public.${identifier(name)}(${Object.entries(args).map(([key, v]) => `${identifier(key)} => ${literal(v)}`).join(',')})),'null'::jsonb);`);
      } else {
        if (!tables.has(path) || (init?.method && init.method !== 'GET')) throw new Error('UNSUPPORTED_READ');
        const columns = url.searchParams.get('select') ?? '*';
        if (columns !== '*' && columns.split(',').some(column => !/^[a-z_][a-z_0-9]*$/.test(column))) throw new Error('UNSUPPORTED_SELECT');
        const where: string[] = []; let order = '';
        for (const [key, v] of url.searchParams) {
          if (key === 'select') continue;
          if (key === 'order') { order = ' order by ' + v.split(',').map(part => { const [column, direction] = part.split('.'); if (!['asc', 'desc'].includes(direction)) throw new Error('UNSUPPORTED_ORDER'); return `${identifier(column)} ${direction}`; }).join(','); continue; }
          if (!v.startsWith('eq.')) throw new Error('UNSUPPORTED_FILTER'); where.push(`${identifier(key)}=${literal(v.slice(3))}`);
        }
        value = await sql(`select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) from (select ${columns} from public.${identifier(path)}${where.length ? ' where ' + where.join(' and ') : ''}${order}) r;`);
      }
      return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return new Response(JSON.stringify({ message: error.code, details: 'Local SQL refusal.', code: 'P0001' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
  };
  try { const baseline = await raw(`begin read only;${auditSql}rollback;`); assertMemoryBaseline(baseline);
    return { baseline, fetchSql, raw, sql,
      async begin() { await raw("begin;set local statement_timeout='20s';set local lock_timeout='3s';"); inTransaction = true; },
      async rollback() { await raw('rollback;'); inTransaction = false; },
      async close() { if (!closed) { child.stdin.end('rollback;\n\\q\n'); await completed; } },
    };
  } catch (error) { child.stdin.end('rollback;\n\\q\n'); await completed; throw error; }
}
