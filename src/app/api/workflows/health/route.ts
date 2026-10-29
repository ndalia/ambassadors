import { handle } from '../../../../server/http';
import { AppError } from '../../../../server/errors';
import { getWorkerHealth } from '../../../../server/worker-health';
export const GET = (request:Request) => handle(request,async principal=>{
  if(new URL(request.url).searchParams.size) throw new AppError('INVALID_INPUT','Worker health accepts no query.');
  return getWorkerHealth(request,principal);
},{role:'staff'});
