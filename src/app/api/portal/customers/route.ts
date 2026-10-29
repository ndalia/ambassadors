import { assertLocalDemo } from '../../../../server/auth';
import { isDbConfigured } from '../../../../server/db';
import { AppError, handle } from '../../../../server/http';
import { getCustomers } from '../../../../server/repositories/reads';

export const GET = (request: Request) => handle(request, async () => {
  assertLocalDemo(request);
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'The customer storefront requires the demo database.');
  return (await getCustomers()).filter(customer => customer.consented).map(customer => ({ id: customer.id, name: customer.name }));
}, { public: true });
