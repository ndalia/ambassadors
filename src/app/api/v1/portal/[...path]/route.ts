import { hostedPortal } from '../../../../../server/hosted-portal';
type Context = { params: Promise<{ path: string[] }> };
export const GET = async (request: Request, context: Context) => hostedPortal(request, (await context.params).path);
export const POST = async (request: Request, context: Context) => hostedPortal(request, (await context.params).path);
