import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect,it } from 'vitest';
it('heartbeats independently during a blocked dispatch, then reports malformed 200 and stopped',async()=>{
 const observations:any[]=[];let dispatchResponse:any;let finishHeartbeat:()=>void=()=>{};
 const independent=new Promise<void>(resolve=>{finishHeartbeat=resolve;});
 const server=createServer((req,res)=>{
  if(req.url?.includes('/heartbeat')){let text='';req.on('data',chunk=>text+=chunk);req.on('end',()=>{observations.push(JSON.parse(text));res.writeHead(200,{'content-type':'application/json'}).end('{"ok":true,"data":{"recorded":true}}');if(observations.length===2)finishHeartbeat();});}
  else if(!dispatchResponse)dispatchResponse=res;
  else res.writeHead(200,{'content-type':'application/json'}).end('{"ok":true,"data":{"processed":false}}');
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address() as {port:number};
 const child=spawn(process.execPath,['scripts/workflow-worker.mjs'],{cwd:process.cwd(),env:{...process.env,AMBASSADORS_APP_ORIGIN:`http://127.0.0.1:${address.port}`,AMBASSADORS_WORKFLOW_WORKER_TOKEN:'mock-secret',AMBASSADORS_AUTH_MODE:'local',AMBASSADORS_LOCAL_DEMO:'true',AMBASSADORS_DURABLE_WORKFLOWS_ENABLED:'true'},stdio:'ignore'});
 try{
  await independent;expect(dispatchResponse).toBeDefined();expect(observations[1]).toMatchObject({sequence:2,dispatchSequence:0,lastDispatch:null,stopped:false});
  dispatchResponse.writeHead(200,{'content-type':'application/json'}).end('{"ok":true,"data":{"processed":"yes"}}');
  // Next heartbeat captures the completed dispatch without using the real business queue.
  await new Promise<void>(resolve=>setTimeout(resolve,100));child.kill('SIGTERM');await once(child,'exit');
  const final=observations.at(-1);expect(final).toMatchObject({stopped:true,dispatchSequence:1,lastDispatch:{queue:'purchase_workflow',outcome:'error',errorCode:'INVALID_RESPONSE'}});
  expect(final.processId).toBe(observations[0].processId);expect(final.sequence).toBeGreaterThan(observations[1].sequence);
 }finally{child.kill('SIGKILL');server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
},25_000);
