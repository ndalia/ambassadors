import { z } from 'zod';
import type { StockIngressDiagnostic, StockIngressDiagnostics } from '../../contracts';
import type { Principal } from '../auth';
import { getDb, isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
const timestamp=z.string().datetime({offset:true});
const diagnostic=z.object({id:z.uuid(),receivedAt:timestamp,capability:z.literal('stock_adjustments'),stage:z.literal('validation'),reason:z.literal('INVALID_INPUT'),httpStatus:z.literal(400)}).strict();
const history=z.object({asOf:timestamp,limit:z.literal(20),entries:z.array(diagnostic).max(20)}).strict()
 .refine(value=>new Set(value.entries.map(row=>row.id)).size===value.entries.length&&value.entries.every((row,index)=>Date.parse(row.receivedAt)<=Date.parse(value.asOf)&&(index===0||Date.parse(row.receivedAt)<=Date.parse(value.entries[index-1].receivedAt))));
function localStorage(){
 if(process.env.AMBASSADORS_AUTH_MODE!=='local'||process.env.AMBASSADORS_LOCAL_DEMO!=='true'||!isDbConfigured())throw new AppError('NOT_CONFIGURED','Stock ingress diagnostics require the configured local database.');
}
export async function recordStockIngressDiagnostic():Promise<StockIngressDiagnostic|null>{
 try{
  localStorage();
  const {data,error}=await getDb().rpc('ambassadors_local_stock_ingress_diagnostic_append',{}).abortSignal(AbortSignal.timeout(2_000));
  if(error)return null;
  const result=diagnostic.safeParse(data);
  return result.success?result.data:null;
 }catch{return null;}
}
export async function getStockIngressDiagnostics(principal:Principal):Promise<StockIngressDiagnostics>{
 if(!principal||principal.orgId!==ORG_ID||!['operator','manager'].includes(principal.role))throw new AppError('UNAUTHORIZED','Staff access is required.');
 localStorage();
 const result=history.safeParse(await rpc('ambassadors_local_stock_ingress_diagnostics',{}));
 if(!result.success)throw new AppError('INTERNAL_ERROR','The saved stock ingress diagnostics could not be verified.');
 return result.data;
}
