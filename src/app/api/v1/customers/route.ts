import { getCustomers } from '../../../../server/repositories/reads';
import { body, handle } from '../../../../server/http';
import { customerContextInput, saveCustomerContext } from '../../../../server/agents/customer-context';

export async function GET(request: Request) {
  return handle(request, () => getCustomers(), { role: 'staff' });
}

export const POST = (request: Request) => handle(request, async principal =>
  saveCustomerContext(principal, await body(request, customerContextInput)), { role: 'staff', mutation: true });
