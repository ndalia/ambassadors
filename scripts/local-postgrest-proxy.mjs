// Local verification adapter for Supabase's /rest/v1 prefix; all data comes from real PostgREST.
import http from 'node:http';
const port = Number(process.env.AMBASSADORS_PROXY_PORT || 55433);
const upstreamPort = Number(process.env.AMBASSADORS_POSTGREST_PORT || 55432);
http.createServer((request, response) => {
  if (!request.url?.startsWith('/rest/v1/')) {
    response.writeHead(404).end();
    return;
  }
  const upstream = http.request({ hostname: '127.0.0.1', port: upstreamPort, path: request.url.slice('/rest/v1'.length), method: request.method, headers: request.headers }, result => {
    response.writeHead(result.statusCode || 502, result.headers);
    result.pipe(response);
  });
  upstream.on('error', () => response.writeHead(502).end());
  request.pipe(upstream);
}).listen(port, '127.0.0.1', () => console.log(`Local PostgREST prefix adapter listening on 127.0.0.1:${port}`));
