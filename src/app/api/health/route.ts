import { NextResponse } from 'next/server';
import { getDb, isDbConfigured, ORG_ID } from '../../../server/db';

export async function GET() {
  let ready = false;
  if (isDbConfigured()) {
    const { data, error } = await getDb().from('organizations').select('id').eq('id', ORG_ID).maybeSingle();
    ready = !error && Boolean(data);
  }
  return NextResponse.json(ready
    ? { ok: true, data: { service: 'ambassadors-demo', mode: 'live_demo', ready: true } }
    : { ok: false, error: { code: 'NOT_CONFIGURED', message: 'The persisted demo database is not ready.' } },
  { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
