import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { TARGET,DB_NAME } from './trusted-queue-commands.mjs';
import { guardTarget } from './trusted-queue-process.mjs';
export const CASES=Object.freeze(['concurrent_claim','skip_locked','original_due','queue_cas','renewal_races','hard_deadline','uncertain_commit','restart','retirement','authority_acl','fixed_limits','revoke_enroll','stop_reasons']);
export const FIXTURES=Object.freeze(['auth','regression','stop-reasons','lock-waits'].map(name=>`tests/server/fixtures/a2a-trusted-queue-${name}.sql`));
export const CANDIDATES=Object.freeze({
 'supabase/proposed_migrations/hosted_a2a_existing_grant_binding.sql':'bd238a1c42d9a4b6ee21e0b9e7806c6094f93e85c79705cead88b4826a630df0',
 'supabase/proposed_migrations/a2a_existing_grant_lease_renewal.sql':'032655489f34a8536a50c42753df612110840d5177d5241869be084bafec2df6',
 'supabase/proposed_migrations/a2a_trusted_worker_queue.sql':'fae6ae3cbca6ca3d555806cd0f2b82d519a8b003209600f16d129fc59df8c44e',
 'supabase/proposed_migrations/a2a_trusted_worker_queue_rpcs.sql':'3e24b0a3d452bfb2e8a20f8549055261207bdc852a10513df2a7c6fcda43a4f7',
});
export function validateFixture(source){
 const uncommented=source.replace(/--[^\n]*/g,'');
 if(/\bexecute\s+(?:'|\$|format\s*\()/i.test(uncommented)||/^\s*\\(?:!|(?:i(?:r|nclude)?|copy|connect|c|o|gexec)\b)/im.test(uncommented))throw new Error('UNSAFE_FIXTURE');
 const text=uncommented.replace(/'(?:''|[^'])*'/g,"''").replaceAll('"','');
 if(/\bexecute\s+(?!on\b)/i.test(text)||/\b(?:drop|truncate|reset)\b|\bpg_sleep\s*\(|\bcreate\s+(?:role|user)\b|\bdisable\s+trigger\b/i.test(text)
  ||/\bdelete\s+from\s+(?:public\.)?agent_events\b/i.test(text)
  ||/\bupdate\s+(?:public\.)?a2a_task_snapshots\b[^;]*\b(?:lease_expires_at|lease_token_hash|lease_fence)\s*=/i.test(text))throw new Error('UNSAFE_FIXTURE');
 if(!source.includes('ambassadors_a2a_worker_queue_test'))throw new Error('FIXTURE_TARGET_GUARD');
 return true;
}
export function makePlan(read=path=>readFileSync(path,'utf8')){
 const hashes={};for(const [path,expected]of Object.entries(CANDIDATES)){const h=createHash('sha256').update(read(path)).digest('hex');if(h!==expected)throw new Error('CANDIDATE_HASH_MISMATCH');hashes[path]=h;}
 for(const path of FIXTURES){const source=read(path);validateFixture(source);hashes[path]=createHash('sha256').update(source).digest('hex');}
 return{status:'NOT_EXECUTED',target:TARGET,cases:[...CASES],hashes};
}
export function executionGate(env,args){
 guardTarget(env.AMBASSADORS_QUEUE_TEST_DATABASE_URL);
 if(env.NODE_ENV!=='test'||env.AMBASSADORS_QUEUE_HARNESS_ENABLED!=='true'||!args.includes('--execute')
  ||args[args.indexOf('--confirm-db')+1]!==DB_NAME||!args.includes('--confirm-db'))throw new Error('EXECUTION_DISABLED');
 return TARGET;
}
/** @param {{now:()=>number,query:()=>Promise<unknown>,predicate:(value:boolean)=>boolean,budgetMs?:number,maxPolls?:number,signal?:{aborted:boolean},yieldPoll?:()=>Promise<void>}} options */
export async function observedUntil({now,query,predicate,budgetMs=5000,maxPolls=250000,signal=undefined,yieldPoll=()=>new Promise(resolve=>setTimeout(resolve,10))}){
 const start=now();for(let polls=0;polls<maxPolls;polls++){
  if(signal?.aborted)throw new Error('ABORTED');
  if(now()-start>=budgetMs)throw new Error('BARRIER_TIMEOUT');
  const value=await query();if(signal?.aborted)throw new Error('ABORTED');if(now()-start>=budgetMs)throw new Error('BARRIER_TIMEOUT');if(typeof value!=='boolean')throw new Error('UNEXPECTED_OBSERVATION');if(predicate(value)===true)return;await yieldPoll();
 }throw new Error('BARRIER_TIMEOUT');
}
export async function closeTracked({port,observer,sessions}){
 const errors=[];
 for(const session of sessions.filter(s=>s.pending))try{await port.cancel(observer,session);}catch{errors.push('CANCEL_FAILED');}
 for(const session of [...sessions].reverse()){
  try{if(!session.closed&&!session.pending){const r=await session.exec('rollback');if(r?.ok!==true)errors.push('ROLLBACK_FAILED');}}catch{errors.push('ROLLBACK_FAILED');}
  try{await session.close();}catch{errors.push('CLOSE_FAILED');}
  try{if(port.waitClosed)await port.waitClosed(observer,session);}catch{errors.push('BACKEND_CLOSE_FAILED');}
 }
 if(errors.length)throw new Error('SESSION_CLEANUP_FAILED');
}

// A short-lived cleanup observer verifies the persistent observer's backend is gone.
// The cleanup observer then disconnects gracefully; a forced/disordered close fails.
export async function finishObserver({port,observer}){
 if(!port.waitClosed){await observer.close();return;}
 let verifier,failed;
 try{verifier=await port.open();if(observer.pending)await port.cancel(verifier,observer);}catch(error){failed=error;}
 try{await observer.close();}catch(error){failed??=error;}
 if(verifier){
  try{
   await port.waitClosed(verifier,observer);
   const result=await verifier.exec('session_count');if(!result.ok||result.value!==0)throw new Error('SESSION_LEAK');
  }catch(error){failed??=error;}
  finally{try{await verifier.close({requireGraceful:true});}catch(error){failed??=error;}}
 }
 if(failed)throw failed;
}
