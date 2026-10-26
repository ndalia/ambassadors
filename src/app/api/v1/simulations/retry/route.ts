import { purchase } from '../../../../../server/domain/purchase';
export const POST = (request: Request) => purchase(request, true);
