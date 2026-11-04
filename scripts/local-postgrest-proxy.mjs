// Local verification adapter for Supabase's /rest/v1 prefix; all data comes from real PostgREST.
import http from 'node:http';

const port = Number(process.env.AMBASSADORS_PROXY_PORT || 55433);
const upstreamPort = Number(process.env.AMBASSADORS_POSTGREST_PORT || 55432);
const diagnosticsEnabled = process.env.AMBASSADORS_POSTGREST_DIAGNOSTICS === 'true';
const maxObservedErrorBodyBytes = 4 * 1024;

function routeClass(path) {
  return /^\/rpc(?:\/|$)/.test(path) ? 'rpc' : 'table';
}

function diagnosticCode(body) {
  let parsed;
  try { parsed = JSON.parse(body); } catch {}
  const candidates = [
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.code : undefined,
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.error && typeof parsed.error === 'object' ? parsed.error.code : undefined,
  ];
  for (const value of candidates) {
    if (typeof value !== 'string') continue;
    const pgrst = value.match(/^PGRST[0-9]{3}$/);
    if (pgrst) return pgrst[0];
    if (/^[0-9A-Z]{5}$/.test(value)) return value;
  }
  return 'UNKNOWN';
}

function emitDiagnostic(request, path, status, code) {
  if (!diagnosticsEnabled) return;
  process.stderr.write(`${JSON.stringify({
    timestamp: new Date().toISOString(),
    method: request.method || 'UNKNOWN',
    routeClass: routeClass(path),
    status,
    code,
  })}\n`);
}

function observeErrorBody(result, request, path) {
  if (!diagnosticsEnabled || (result.statusCode || 502) < 400) return;
  const chunks = [];
  let length = 0;
  let emitted = false;
  const emitOnce = code => {
    if (emitted) return;
    emitted = true;
    emitDiagnostic(request, path, result.statusCode || 502, code);
  };
  result.on('data', chunk => {
    if (length >= maxObservedErrorBodyBytes) return;
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const remaining = maxObservedErrorBodyBytes - length;
    chunks.push(value.subarray(0, remaining));
    length += Math.min(value.length, remaining);
  });
  result.once('end', () => emitOnce(diagnosticCode(Buffer.concat(chunks).toString('utf8'))));
  result.once('error', () => emitOnce('UPSTREAM_TRANSPORT'));
}

http.createServer((request, response) => {
  if (!request.url?.startsWith('/rest/v1/')) {
    response.writeHead(404).end();
    return;
  }
  const path = request.url.slice('/rest/v1'.length);
  const upstream = http.request({ hostname: '127.0.0.1', port: upstreamPort, path, method: request.method, headers: request.headers }, result => {
    observeErrorBody(result, request, path.split('?', 1)[0]);
    response.writeHead(result.statusCode || 502, result.headers);
    result.pipe(response);
  });
  upstream.once('error', () => {
    emitDiagnostic(request, path.split('?', 1)[0], 502, 'UPSTREAM_TRANSPORT');
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  request.pipe(upstream);
}).listen(port, '127.0.0.1', () => console.log(`Local PostgREST prefix adapter listening on 127.0.0.1:${port}`));
