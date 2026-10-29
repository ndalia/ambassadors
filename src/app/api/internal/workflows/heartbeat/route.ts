import { handle, body } from '../../../../../server/http';
import { AppError } from '../../../../../server/errors';
import { assertWorkerRequest } from '../../../../../server/worker-auth';
import { heartbeatInput, recordWorkerHeartbeat } from '../../../../../server/worker-health';
export const POST = (request:Request) => handle(request,async()=>{
  assertWorkerRequest(request);
  if(new URL(request.url).searchParams.size) throw new AppError('INVALID_INPUT','Worker heartbeat accepts no query.');
  return recordWorkerHeartbeat(await body(request,heartbeatInput));
},{public:true});
