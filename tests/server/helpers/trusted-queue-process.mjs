// Test-only psql transport. Importing this module never starts a process.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { TARGET,DB_NAME,command,SERVICE_OPS } from './trusted-queue-commands.mjs';
export function guardTarget(value) {
 let u;try{u=new URL(value);}catch{throw new Error('TARGET_GUARD');}
 if(u.protocol!=='postgresql:'||u.hostname!=='127.0.0.1'||u.port!=='54329'||u.pathname!==`/${DB_NAME}`||u.username!=='neha'||u.password||u.search||u.hash||value!==TARGET)throw new Error('TARGET_GUARD');
 return value;
}
export function identityMatches(v){return v?.database===DB_NAME&&v.host==='127.0.0.1'&&v.port===54329&&v.user==='neha'&&Number.isInteger(v.pid)&&v.pid>0;}
const parse=s=>{const lines=s.trim().split(/\r?\n/).filter(Boolean);if(!lines.length)return undefined;if(lines.length!==1)throw new Error('UNEXPECTED_OUTPUT');const last=lines[0];if(last==='t'||last==='true')return true;if(last==='f'||last==='false')return false;try{return JSON.parse(last);}catch{return last;}};
const errorCode=s=>{const m=s.match(/ERROR:\s+([A-Z_]+)/)?.[1];return ['UNAUTHORIZED','INVALID_INPUT','NOT_FOUND','CONFLICT'].includes(m)?m:/permission denied/.test(s)?'PERMISSION_DENIED':/canceling statement/.test(s)?'CANCELED_QUERY':'DATABASE_ERROR';};
/** @param {{target:string,executable?:string,spawnProcess?:Function,now?:()=>number,timeoutMs?:number}} options */
export function createProcessPort({target,executable='psql',spawnProcess=spawn,now=()=>performance.now(),timeoutMs=55000}={}){
 guardTarget(target);
 const children=new Set();
 return {kind:'local-psql',now,
  async open(){
   guardTarget(target);const label=`queue-harness-${randomUUID()}`;
   const child=spawnProcess(executable,['-X','-qAt','-w','-d',target,'-v','ON_ERROR_STOP=1'],{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH??'',NODE_ENV:'test',LANG:'C',LC_ALL:'C',PGCONNECT_TIMEOUT:'5',PGPASSFILE:'/dev/null',PGSERVICEFILE:'/dev/null',PGAPPNAME:label}});
   let output='',stderr='',pending,closed=false,uncertain=false,closeCode;let closeResolve;const closedPromise=new Promise(r=>{closeResolve=r;});
   const finish=reply=>{if(!pending)return;const p=pending;pending=undefined;clearTimeout(p.timer);p.resolve(reply);};
   child.stdout.setEncoding('utf8').on('data',chunk=>{if(output.length+chunk.length>1000000){finish({ok:false,code:'OUTPUT_LIMIT'});child.kill('SIGKILL');return;}output+=chunk;if(pending){const end=output.indexOf(pending.marker);if(end>=0){let value;try{value=parse(output.slice(0,end));}catch{uncertain=true;finish({ok:false,code:'UNEXPECTED_OUTPUT'});child.kill('SIGKILL');return;}output=output.slice(end+pending.marker.length).replace(/^\r?\n/,'');finish({ok:true,value});}}});
   child.stderr.setEncoding('utf8').on('data',chunk=>{stderr=(stderr+chunk).slice(-16000);});
   child.on('error',()=>{uncertain=true;finish({ok:false,code:'PROCESS_ERROR'});child.kill('SIGKILL');});
   child.on('close',code=>{closeCode=code;closed=true;finish({ok:false,code:errorCode(stderr)});stderr='';output='';children.delete(session);closeResolve();});
   child.stdin.on('error',()=>{uncertain=true;finish({ok:false,code:'PROCESS_ERROR'});child.kill('SIGKILL');});
   const query=sql=>{
    if(closed||pending)return Promise.resolve({ok:false,code:'SESSION_UNAVAILABLE'});
    return new Promise(resolve=>{const marker=`QUEUE_DONE_${randomUUID().replaceAll('-','')}`;pending={marker,resolve,timer:setTimeout(()=>{uncertain=true;finish({ok:false,code:'QUERY_TIMEOUT'});child.kill('SIGKILL');},timeoutMs)};stderr='';child.stdin.write(`${sql}\n\\echo ${marker}\n`);});
   };
   const session={pid:0,label,get pending(){return Boolean(pending)||uncertain;},get closed(){return closed;},
    async exec(op,args={}){const text=command(op,args);const role=SERVICE_OPS.has(op)?`set role ${args.role==='anon'?'anon':args.role==='authenticated'?'authenticated':'service_role'};`:'';
     return query(role?`${role}\n${text}\nset role neha;`:text);},
    async close({requireGraceful=false}={}){if(closed&&requireGraceful&&closeCode!==0)throw new Error('PROCESS_CLOSE_FAILED');if(!closed){const graceful=!pending&&!uncertain;let forced=false,timer;if(graceful)child.stdin.end('\\q\n');else child.kill('SIGKILL');try{await Promise.race([closedPromise,new Promise((_,reject)=>{timer=setTimeout(()=>{forced=true;child.kill('SIGKILL');reject(new Error('PROCESS_CLOSE_TIMEOUT'));},3000);})]);if(forced)throw new Error('PROCESS_CLOSE_TIMEOUT');if(requireGraceful&&!graceful)throw new Error('PROCESS_CLOSE_FAILED');if(graceful&&closeCode!==0)throw new Error('PROCESS_CLOSE_FAILED');}finally{clearTimeout(timer);}}},
   };
   children.add(session);
   try{
    const identity=await query(command('identity'));
    if(!identity.ok||!identityMatches(identity.value))throw new Error('CONNECTED_TARGET_GUARD');
    session.pid=identity.value.pid;
    const configured=await query(command('configure'));if(!configured.ok)throw new Error('SESSION_CONFIGURATION');
    return session;
   }catch(error){await session.close();throw error;}
  },
  async cancel(observer,session){
   if(!session.pid||!session.pending)return;
   const reply=await observer.exec('cancel_backend',{pid:session.pid,label:session.label});
   if(!reply.ok)throw new Error('CANCEL_OWN_SESSION_FAILED');
   if(reply.value!==true){const gone=await observer.exec('session_gone',{pid:session.pid,label:session.label});if(!gone.ok||gone.value!==true)throw new Error('CANCEL_OWN_SESSION_FAILED');}
  },
  async waitClosed(observer,session){let forced=false;const start=now();for(let polls=0;polls<250000&&now()-start<8000;polls++){const r=await observer.exec('session_gone',{pid:session.pid,label:session.label});if(r.ok&&r.value===true){if(now()-start>=8000)throw new Error('BACKEND_SESSION_LEAK');return;}if(!forced&&now()-start>=3000){const stop=await observer.exec('terminate_backend',{pid:session.pid,label:session.label});if(!stop.ok)throw new Error('OWN_BACKEND_TERMINATION_FAILED');forced=true;}}throw new Error('BACKEND_SESSION_LEAK');},
  get activeCount(){return children.size;},
 };
}
