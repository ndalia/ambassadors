import { NextResponse } from 'next/server';
import { isSupabaseAuthMode } from '../../../../../server/auth';
import { getHostedAppOrigin } from '../../../../../server/hosted-auth';
import { isDbConfigured } from '../../../../../server/db';
export const GET = async () => {
  let mode: 'supabase' | 'local-demo' = 'local-demo';
  let configured = isDbConfigured();
  try {
    mode = isSupabaseAuthMode() ? 'supabase' : 'local-demo';
    if (mode === 'supabase') {
      getHostedAppOrigin();
      const url = new URL(process.env.SUPABASE_URL || '');
      configured = configured && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
        && Boolean(process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY);
    } else configured = configured && process.env.AMBASSADORS_LOCAL_DEMO === 'true';
  } catch { configured = false; }
  return NextResponse.json({ ok: true, data: { mode, configured } }, { headers: { 'Cache-Control': 'no-store' } });
};
