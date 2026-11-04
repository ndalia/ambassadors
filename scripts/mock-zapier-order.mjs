import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const ORDER_ENDPOINT_PATH = '/api/integrations/mock/order-events';
export const ARTIFACT_VERSION = 1;
export const DEFAULT_ORIGIN = 'http://127.0.0.1:3000';
export const DEFAULT_ARTIFACT_PATH = resolve(tmpdir(), 'ambassadors-mock-zapier-order.json');

const DEFAULT_FIELDS = Object.freeze({
  externalOrderId: 'mock-order-001',
  customerId: 'maya',
  productId: 'denim-wide-01',
  quantity: 1,
  paidTotalCents: 8900,
  currency: 'USD',
  occurredAt: '2026-11-03T12:00:00.000Z',
});
const FIELD_NAMES = Object.freeze(Object.keys(DEFAULT_FIELDS));
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export class MockZapierError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MockZapierError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new MockZapierError(code, message);
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
  return value;
}

export function stableJson(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function validateBoundedId(name, value, max = 160) {
  if (typeof value !== 'string' || value.length < 1 || value.length > max || value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) {
    fail('INVALID_INPUT', `${name} must be a trimmed value of 1-${max} characters.`);
  }
  return value;
}

function normalizeOccurredAt(value) {
  if (typeof value !== 'string' || !/^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))$/u.test(value)) {
    fail('INVALID_INPUT', 'occurredAt must be an ISO-8601 timestamp with an offset.');
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) fail('INVALID_INPUT', 'occurredAt must be a valid timestamp.');
  return parsed.toISOString();
}

function normalizeFields(fields = {}) {
  if (!isRecord(fields)) fail('INVALID_INPUT', 'Order fields must be an object.');
  for (const key of Object.keys(fields)) {
    if (!FIELD_NAMES.includes(key)) fail('INVALID_INPUT', `Unknown order field: ${key}.`);
  }
  const merged = { ...DEFAULT_FIELDS, ...fields };
  return {
    externalOrderId: validateBoundedId('externalOrderId', merged.externalOrderId),
    customerId: validateBoundedId('customerId', merged.customerId, 120),
    productId: validateBoundedId('productId', merged.productId, 120),
    quantity: Number.isInteger(merged.quantity) && merged.quantity >= 1 && merged.quantity <= 100
      ? merged.quantity : fail('INVALID_INPUT', 'quantity must be an integer from 1 to 100.'),
    paidTotalCents: Number.isInteger(merged.paidTotalCents) && merged.paidTotalCents >= 0 && merged.paidTotalCents <= 100_000_000
      ? merged.paidTotalCents : fail('INVALID_INPUT', 'paidTotalCents must be an integer from 0 to 100000000.'),
    currency: merged.currency === 'USD' ? 'USD' : fail('INVALID_INPUT', 'currency must be USD.'),
    occurredAt: normalizeOccurredAt(merged.occurredAt),
  };
}

function payloadFromFields(fields) {
  const base = normalizeFields(fields);
  const eventId = `mock-order-${sha256(stableJson(base)).slice(0, 32)}`;
  return { eventId, kind: 'order.completed', ...base };
}

function validatePayload(payload) {
  if (!isRecord(payload)) fail('ARTIFACT_INVALID', 'The mock order artifact payload is not an object.');
  const expectedKeys = ['currency', 'customerId', 'eventId', 'externalOrderId', 'kind', 'occurredAt', 'paidTotalCents', 'productId', 'quantity'];
  if (stableJson(Object.keys(payload).sort()) !== stableJson(expectedKeys)) fail('ARTIFACT_INVALID', 'The mock order artifact has unexpected fields.');
  const { eventId, kind: _kind, ...fields } = payload;
  const normalized = payloadFromFields(fields);
  if (eventId !== normalized.eventId || stableJson(payload) !== stableJson(normalized)) fail('ARTIFACT_INVALID', 'The mock order artifact payload is not canonical.');
  return normalized;
}

function artifactFromPayload(payload) {
  const body = stableJson(payload);
  return { version: ARTIFACT_VERSION, payload, body, bodySha256: sha256(body) };
}

function validateArtifact(value) {
  if (!isRecord(value) || value.version !== ARTIFACT_VERSION || typeof value.body !== 'string' || typeof value.bodySha256 !== 'string') {
    fail('ARTIFACT_INVALID', 'The mock order artifact is missing its stable replay fields.');
  }
  const payload = validatePayload(value.payload);
  if (value.body !== stableJson(payload) || value.bodySha256 !== sha256(value.body)) fail('ARTIFACT_INVALID', 'The mock order artifact replay digest does not match.');
  return { version: ARTIFACT_VERSION, payload, body: value.body, bodySha256: value.bodySha256 };
}

function compareRequestedFields(payload, fields) {
  for (const key of Object.keys(fields)) {
    const normalized = normalizeFields({ [key]: fields[key] })[key];
    if (payload[key] !== normalized) fail('ARTIFACT_CONFLICT', `The existing artifact already fixes ${key}; use a new --artifact path.`);
  }
}

export function createOrLoadMockOrderArtifact(artifactPath = DEFAULT_ARTIFACT_PATH, requestedFields = {}) {
  const path = isAbsolute(artifactPath) ? artifactPath : resolve(process.cwd(), artifactPath);
  if (existsSync(path)) {
    let parsed;
    try { parsed = JSON.parse(readFileSync(path, 'utf8')); }
    catch { fail('ARTIFACT_INVALID', 'The mock order artifact could not be read as JSON.'); }
    const artifact = validateArtifact(parsed);
    compareRequestedFields(artifact.payload, requestedFields);
    return { ...artifact, artifactPath: path, reused: true };
  }
  const payload = payloadFromFields(requestedFields);
  const artifact = artifactFromPayload(payload);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify(artifact, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    chmodSync(path, 0o600);
  } catch (error) {
    if (error?.code === 'EEXIST') return createOrLoadMockOrderArtifact(path, requestedFields);
    fail('ARTIFACT_WRITE_FAILED', 'The mock order artifact could not be stored locally.');
  }
  return { ...artifact, artifactPath: path, reused: false };
}

export function parseLoopbackOrigin(value) {
  if (typeof value !== 'string' || value.length === 0 || value.endsWith('/')) fail('CONFIGURATION', 'Use a canonical loopback origin such as http://127.0.0.1:3000 (without a trailing slash).');
  let url;
  try { url = new URL(value); }
  catch { fail('CONFIGURATION', 'AMBASSADORS_APP_ORIGIN/--origin must be a valid URL.'); }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    fail('CONFIGURATION', 'The mock runner only permits an HTTP loopback canonical origin.');
  }
  return value;
}

function privateToken(env) {
  const token = env.AMBASSADORS_ZAPIER_TOKEN;
  if (typeof token !== 'string' || token.length < 32 || token.trim() !== token) {
    fail('CONFIGURATION', 'Set a random 32+ character AMBASSADORS_ZAPIER_TOKEN in the private server environment; never pass it on the command line or from NEXT_PUBLIC variables.');
  }
  return token;
}

function isLoopbackSupabaseUrl(value) {
  if (typeof value !== 'string') return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname) && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
}

export function assertExecuteConfiguration(origin, env = process.env) {
  const canonicalOrigin = parseLoopbackOrigin(origin);
  if (env.AMBASSADORS_AUTH_MODE !== 'local' || env.AMBASSADORS_LOCAL_DEMO !== 'true') {
    fail('CONFIGURATION', 'Execute mode requires AMBASSADORS_AUTH_MODE=local and AMBASSADORS_LOCAL_DEMO=true.');
  }
  if (env.AMBASSADORS_APP_ORIGIN !== canonicalOrigin) {
    fail('CONFIGURATION', 'Set --origin to the exact AMBASSADORS_APP_ORIGIN used by the local app.');
  }
  if (env.AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED !== 'true') {
    fail('CONFIGURATION', 'Enable AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED=true for the local order-events route.');
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    fail('CONFIGURATION', 'Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for the isolated demo database; this runner does not create or seed a database.');
  }
  if (!isLoopbackSupabaseUrl(env.SUPABASE_URL)) {
    fail('CONFIGURATION', 'Execute mode requires SUPABASE_URL to be an HTTP loopback database URL; this mock path refuses hosted data.');
  }
  privateToken(env);
  return canonicalOrigin;
}

function safeRemoteCode(value) {
  return typeof value === 'string' && /^[A-Z0-9_-]{1,64}$/u.test(value) ? value : undefined;
}

export async function sendMockZapierOrder({ origin, artifact, token, fetchImpl = fetch }) {
  const canonicalOrigin = parseLoopbackOrigin(origin);
  if (typeof token !== 'string' || token.length < 32 || token.trim() !== token) fail('CONFIGURATION', 'A valid private Zapier token is required for execute mode.');
  const endpoint = `${canonicalOrigin}${ORDER_ENDPOINT_PATH}`;
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: artifact.body,
    });
  } catch {
    fail('APP_UNREACHABLE', `The local app could not be reached at ${endpoint}; start it separately (this runner never starts retained servers).`);
  }
  let parsed;
  try { parsed = await response.json(); } catch { parsed = undefined; }
  if (!response.ok || !isRecord(parsed) || parsed.ok !== true) {
    const code = safeRemoteCode(parsed?.error?.code);
    fail('REMOTE_REJECTED', `The local order ingress rejected the event (HTTP ${response.status}${code ? `, ${code}` : ''}).`);
  }
  if (!isRecord(parsed.data) || parsed.data.eventId !== artifact.payload.eventId || parsed.data.customerId !== artifact.payload.customerId || parsed.data.externalOrderId !== artifact.payload.externalOrderId) {
    fail('REMOTE_REJECTED', 'The local order ingress returned an unbound receipt; no receipt was printed.');
  }
  return { status: response.status, data: parsed.data };
}

function usage() {
  return `Usage: node scripts/mock-zapier-order.mjs [--dry-run|--execute] [options]\n\nDefaults to --dry-run and stores a replay artifact in ${DEFAULT_ARTIFACT_PATH}.\nOptions: --artifact PATH --origin URL --external-order-id ID --customer-id ID --product-id ID\n         --quantity N --paid-total-cents N --occurred-at ISO-8601\n\nExecute mode only posts to an HTTP loopback app with the private AMBASSADORS_ZAPIER_TOKEN.`;
}

function parseArgs(args, env = process.env) {
  const fields = {};
  let execute = false;
  let artifactPath = DEFAULT_ARTIFACT_PATH;
  let origin;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--help') return { help: true };
    if (arg === '--execute') { execute = true; continue; }
    if (arg === '--dry-run') { execute = false; continue; }
    const [flag, inline] = arg.split('=', 2);
    const needsValue = ['--artifact', '--origin', '--external-order-id', '--customer-id', '--product-id', '--quantity', '--paid-total-cents', '--occurred-at'].includes(flag);
    if (!needsValue) {
      const safeFlag = /^--[A-Za-z0-9_-]+$/u.test(flag) ? flag : 'unknown option';
      fail('USAGE', `Unknown option ${safeFlag}.\n${usage()}`);
    }
    const value = inline ?? args[++index];
    if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) fail('USAGE', `Missing value for ${flag}.\n${usage()}`);
    if (flag === '--artifact') artifactPath = value;
    else if (flag === '--origin') origin = value;
    else if (flag === '--quantity' || flag === '--paid-total-cents') {
      const numeric = Number(value);
      if (!Number.isInteger(numeric)) fail('USAGE', `${flag} must be an integer.\n${usage()}`);
      fields[flag === '--quantity' ? 'quantity' : 'paidTotalCents'] = numeric;
    } else fields[{ '--external-order-id': 'externalOrderId', '--customer-id': 'customerId', '--product-id': 'productId', '--occurred-at': 'occurredAt' }[flag]] = value;
  }
  if (execute && args.includes('--dry-run')) fail('USAGE', 'Choose either --dry-run or --execute.');
  return { execute, artifactPath, origin: origin || env.AMBASSADORS_APP_ORIGIN || DEFAULT_ORIGIN, fields };
}

export async function main(args = process.argv.slice(2), env = process.env, fetchImpl = fetch) {
  try {
    const options = parseArgs(args, env);
    if (options.help) { console.log(usage()); return 0; }
    const origin = parseLoopbackOrigin(options.origin);
    if (options.execute) assertExecuteConfiguration(origin, env);
    const artifact = createOrLoadMockOrderArtifact(options.artifactPath, options.fields);
    if (!options.execute) {
      console.log(JSON.stringify({ mode: 'dry-run', requestSent: false, artifactPath: artifact.artifactPath, reused: artifact.reused, endpoint: `${origin}${ORDER_ENDPOINT_PATH}`, source: 'merchant_reported', payload: artifact.payload, body: artifact.body, bodySha256: artifact.bodySha256 }, null, 2));
      return 0;
    }
    const result = await sendMockZapierOrder({ origin, artifact, token: privateToken(env), fetchImpl });
    console.log(JSON.stringify({ mode: 'execute', requestSent: true, artifactPath: artifact.artifactPath, reused: artifact.reused, endpoint: `${origin}${ORDER_ENDPOINT_PATH}`, source: 'merchant_reported', status: result.status, receipt: result.data }, null, 2));
    return 0;
  } catch (error) {
    const message = error instanceof MockZapierError ? error.message : 'The mock order runner failed without exposing provider or credential details.';
    console.error(`[mock-zapier-order] ${message}`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const exitCode = await main();
  if (exitCode !== 0) process.exitCode = exitCode;
}
