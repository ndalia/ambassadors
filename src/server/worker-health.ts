import { z } from 'zod';
import type { WorkerHealth } from '../contracts';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { durablePurchaseJobsEnabled } from './workflow-jobs';
import { operatorRepliesEnabled } from './agents/operator-replies';
import { getLocalTelegramStatus } from './notifications/local-outreach-telegram';

const queue = z.enum(['purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience']);
const count = z.number().int().nonnegative().safe();
const timestamp = z.string().datetime({ offset: true });
const dispatchQueue = z.enum(['purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience',
  'purchase_transactional','purchase_recommendation','merchant_transactional','merchant_recommendation']);
const dispatch = z.object({ queue:dispatchQueue, outcome:z.enum(['idle','processed','error']), errorCode:z.enum(['HTTP_ERROR','TIMEOUT','INVALID_RESPONSE','TRANSPORT_ERROR']).nullable() }).strict()
  .refine(value => (value.outcome === 'error') === (value.errorCode !== null));
const observation = dispatch.safeExtend({sequence:count.positive()});
function consistentObservations(observations:z.infer<typeof observation>[], sequence:number, last:z.infer<typeof dispatch>|null):boolean {
  if (new Set(observations.map(entry=>entry.queue)).size!==observations.length || new Set(observations.map(entry=>entry.sequence)).size!==observations.length) return false;
  const latest=observations.reduce<z.infer<typeof observation>|null>((current,entry)=>!current||entry.sequence>current.sequence?entry:current,null);
  return latest===null ? sequence===0&&last===null : latest.sequence===sequence&&last!==null
    && latest.queue===last.queue&&latest.outcome===last.outcome&&latest.errorCode===last.errorCode;
}
const legacyHeartbeat = z.object({ processId:z.uuid(), sequence:count.positive(), stopped:z.boolean(), dispatchSequence:count, lastDispatch:dispatch.nullable() }).strict()
  .refine(value => (value.dispatchSequence === 0) === (value.lastDispatch === null));
const modernHeartbeat = legacyHeartbeat.safeExtend({observations:z.array(observation).max(9)})
  .refine(value=>consistentObservations(value.observations,value.dispatchSequence,value.lastDispatch));
export const heartbeatInput = z.union([legacyHeartbeat,modernHeartbeat]);
const selectedProcess = z.object({id:z.uuid(),stopped:z.boolean(),lastSeenAt:timestamp,dispatchSequence:count,
  observationMode:z.enum(['legacy','per_dispatch']),observations:z.array(observation.safeExtend({observedAt:timestamp})).max(9).nullable()}).strict();
const snapshot = z.object({ asOf:timestamp, databaseEnabled:z.boolean(), lastSeenAt:timestamp.nullable(), activeProcesses:count,
  lastDispatch:dispatch.safeExtend({observedAt:timestamp}).nullable(),selectedProcess:selectedProcess.nullable(),
  queues:z.array(z.object({id:queue,queued:count,running:count,expiredLeases:count,needsAttention:count,oldestQueuedAt:timestamp.nullable()}).strict()).length(5)
}).strict().refine(value => new Set(value.queues.map(q=>q.id)).size === 5 && value.queues.every(q=>q.expiredLeases<=q.running))
  .refine(value=>{
    const selected=value.selectedProcess;
    if(selected===null)return value.lastSeenAt===null&&value.lastDispatch===null&&value.activeProcesses===0;
    if(selected.lastSeenAt!==value.lastSeenAt || (selected.dispatchSequence===0)!==(value.lastDispatch===null))return false;
    if(selected.observationMode==='legacy')return selected.observations===null;
    if(selected.observations===null || !consistentObservations(selected.observations,selected.dispatchSequence,value.lastDispatch))return false;
    const latest=selected.observations.find(entry=>entry.sequence===selected.dispatchSequence);
    return !latest||latest.observedAt===value.lastDispatch?.observedAt;
  });
function localStorage() {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED','Worker health requires the configured local database.');
}
export async function recordWorkerHeartbeat(input:z.infer<typeof heartbeatInput>) {
  localStorage();
  const parsed=heartbeatInput.parse(input);
  const args={p_process:parsed.processId,p_sequence:parsed.sequence,p_stopped:parsed.stopped,p_dispatch_sequence:parsed.dispatchSequence,p_dispatch:parsed.lastDispatch};
  if('observations' in parsed)await rpc('ambassadors_local_worker_heartbeat_v2',{...args,p_observations:parsed.observations});
  else await rpc('ambassadors_local_worker_heartbeat',args);
  return {recorded:true};
}
export async function getWorkerHealth(request:Request, principal:Principal):Promise<WorkerHealth> {
  if (!principal || principal.orgId!==ORG_ID || !['operator','manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED','A staff session is required to view worker health.');
  localStorage();
  const parsed=snapshot.safeParse(await rpc('ambassadors_local_worker_health_v2',{}));
  if (!parsed.success) throw new AppError('INTERNAL_ERROR','The persisted worker health could not be verified.');
  const data=parsed.data;
  const enabled=durablePurchaseJobsEnabled();
  const transport=getLocalTelegramStatus(request);
  const telegramReady=transport.enabled&&transport.configured;
  const tokenReady=/^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(process.env.TELEGRAM_BOT_TOKEN?.trim()||'');
  const flags={purchase_workflow:enabled&&data.databaseEnabled,customer_reply:enabled&&data.databaseEnabled&&operatorRepliesEnabled()&&tokenReady,
    recommendation_refresh:enabled&&telegramReady,merchant_order:enabled&&telegramReady,manual_experience:enabled};
  return {asOf:data.asOf,enabled,status:!enabled?'disabled':data.lastSeenAt===null?'unknown':data.activeProcesses>0?'reporting':'stale',
    lastSeenAt:data.lastSeenAt,activeProcesses:data.activeProcesses,heartbeatTtlSeconds:45,lastDispatch:data.lastDispatch,selectedProcess:data.selectedProcess,
    queues:data.queues.map(q=>({...q,enabled:flags[q.id]}))};
}
