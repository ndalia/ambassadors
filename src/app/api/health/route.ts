import { NextResponse } from 'next/server';
import { getDb, isDbConfigured, ORG_ID } from '../../../server/db';
import { isSupabaseAuthMode } from '../../../server/auth';
import { assertHostedRuntimeReady } from '../../../server/runtime';

export async function GET() {
  let ready = false;
  let hosted = false;
  try {
    hosted = isSupabaseAuthMode();
    if (hosted) await assertHostedRuntimeReady();
    if (isDbConfigured()) {
      const { data, error } = await getDb().from('organizations').select('id').eq('id', ORG_ID).maybeSingle();
      ready = !error && Boolean(data);
    }
  } catch { ready = false; }
  return NextResponse.json(ready
    ? { ok: true, data: { service: hosted ? 'ambassadors' : 'ambassadors-demo', mode: hosted ? 'hosted_simulated' : 'live_demo', ready: true } }
    : { ok: false, error: { code: 'NOT_CONFIGURED', message: 'The persisted workspace is not ready.' } },
  { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
