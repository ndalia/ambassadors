import { body, handle } from '../../../../../../server/http';
import { customerContextUpdate, getCustomerContext, saveCustomerContext } from '../../../../../../server/agents/customer-context';

type Context = { params: Promise<{ id: string }> };
export const GET = (request: Request, context: Context) => handle(request, async principal =>
  getCustomerContext(principal, (await context.params).id));
export const PUT = (request: Request, context: Context) => handle(request, async principal =>
  saveCustomerContext(principal, await body(request, customerContextUpdate), (await context.params).id), { role: 'staff', mutation: true });
