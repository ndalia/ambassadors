import { assertLocalDemo } from './auth';
import { getHostedAppOrigin } from './hosted-auth';
import { isDbConfigured, rpc } from './db';
import { AppError } from './errors';

export function hostedPilotSelected(): boolean {
  return process.env.AMBASSADORS_AUTH_MODE?.trim().toLowerCase() === 'supabase' && process.env.AMBASSADORS_HOSTED_PILOT_ENABLED === 'true';
}
export function hostedPilotEnabled(): boolean {
  if (!hostedPilotSelected() || !isDbConfigured()) return false;
  try { getHostedAppOrigin(); return true; } catch { return false; }
}
export function operationalRuntimeEnabled(): boolean {
  return (process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true') || hostedPilotEnabled();
}
export async function assertHostedRuntimeReady(): Promise<void> {
  if (!hostedPilotEnabled()) throw new AppError('NOT_CONFIGURED', 'The invited hosted workspace is disabled or unconfigured.');
  if (process.env.AMBASSADORS_RELATIONSHIP_AGENT_ENABLED === 'true') {
    const cron = process.env.CRON_SECRET;
    const worker = process.env.AMBASSADORS_HOSTED_RELATIONSHIP_WORKER_TOKEN;
    const valid = (value: string | undefined): value is string => Boolean(value && value.length >= 32 && !/\s/.test(value));
    if (!valid(cron) || !valid(worker) || cron === worker) throw new AppError('NOT_CONFIGURED', 'Distinct scoped hosted worker credentials are required.');
  }
  if (process.env.AMBASSADORS_HOSTED_TELEGRAM_ENABLED === 'true') {
    const worker = process.env.AMBASSADORS_HOSTED_TELEGRAM_WORKER_TOKEN;
    const webhook = process.env.AMBASSADORS_HOSTED_TELEGRAM_WEBHOOK_SECRET;
    const scoped = (value: string | undefined): value is string => Boolean(value && /^[A-Za-z0-9_-]{32,256}$/.test(value));
    const other = [process.env.CRON_SECRET, process.env.AMBASSADORS_HOSTED_RELATIONSHIP_WORKER_TOKEN];
    if (!scoped(worker) || !scoped(webhook) || worker === webhook || other.includes(worker) || other.includes(webhook)
      || !/^[1-9][0-9]{4,19}:[A-Za-z0-9_-]{20,120}$/.test(process.env.TELEGRAM_BOT_TOKEN?.trim() || '')
      || !/^[A-Za-z0-9_]{5,32}$/.test(process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '') || '')) {
      throw new AppError('NOT_CONFIGURED', 'The enabled hosted Telegram channel requires distinct scoped credentials and bot configuration.');
    }
  }
  if (process.env.AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED === 'true' && !process.env.OPENAI_API_KEY?.trim()) throw new AppError('NOT_CONFIGURED', 'The enabled hosted planner requires its server provider configuration.');
  const result = await rpc<{ version: string; ready: boolean; missing: string[] }>('ambassadors_hosted_readiness', {});
  if (result?.version !== 'invited-mvp-v1' || result.ready !== true || !Array.isArray(result.missing) || result.missing.length) {
    throw new AppError('NOT_CONFIGURED', 'The hosted workspace schema or service permissions need attention.');
  }
  if (process.env.AMBASSADORS_HOSTED_TELEGRAM_ENABLED === 'true') {
    const channel = await rpc<{ ready: boolean; missing: string[] }>('ambassadors_hosted_telegram_readiness', {});
    if (channel?.ready !== true || !Array.isArray(channel.missing) || channel.missing.length) {
      throw new AppError('NOT_CONFIGURED', 'The hosted Telegram schema or service permissions need attention.');
    }
  }
}

/** Transport boundary only; staff role and scoped authority are checked by handle and the domain. */
export function assertOperationalStaffRequest(request: Request): void {
  if (hostedPilotEnabled()) return;
  assertLocalDemo(request);
  const url = new URL(request.url);
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || !process.env.AMBASSADORS_APP_ORIGIN || `${url.protocol}//${request.headers.get('host') || url.host}` !== process.env.AMBASSADORS_APP_ORIGIN) {
    throw new AppError('UNAUTHORIZED', 'This action requires the configured workspace origin.');
  }
}
