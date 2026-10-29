import { afterEach,expect,it,vi } from 'vitest';
import { observeDispatch } from '../../scripts/workflow-worker-dispatch.mjs';
afterEach(()=>vi.restoreAllMocks());
it('validates HTTP 200, JSON envelope and boolean processed without persisting raw errors',async()=>{
 for(const [response,expected] of [
  [new Response('{"ok":true,"data":{"processed":true}}'),{outcome:'processed',errorCode:null}],
  [new Response('{"ok":true,"data":{"processed":false}}'),{outcome:'idle',errorCode:null}],
  [new Response('{"ok":true,"data":{"processed":1}}'),{outcome:'error',errorCode:'INVALID_RESPONSE'}],
  [new Response('{"ok":false,"error":{"message":"private"}}'),{outcome:'error',errorCode:'INVALID_RESPONSE'}],
  [new Response('broken'),{outcome:'error',errorCode:'INVALID_RESPONSE'}],
  [new Response('private',{status:201}),{outcome:'error',errorCode:'HTTP_ERROR'}],
 ] as const)expect(await observeDispatch('http://127.0.0.1','secret',new AbortController(),async()=>response)).toEqual(expected);
 expect(await observeDispatch('http://127.0.0.1','secret',new AbortController(),async()=>{throw Error('private');})).toEqual({outcome:'error',errorCode:'TRANSPORT_ERROR'});
});
it('classifies an aborted HTTP200 body as timeout',async()=>{
 const timeout=new AbortController();vi.spyOn(AbortSignal,'timeout').mockReturnValue(timeout.signal);
 const response=new Response('');vi.spyOn(response,'json').mockImplementation(async()=>{timeout.abort();throw Error('body interrupted');});
 expect(await observeDispatch('http://127.0.0.1','secret',new AbortController(),async()=>response)).toEqual({outcome:'error',errorCode:'TIMEOUT'});
});
