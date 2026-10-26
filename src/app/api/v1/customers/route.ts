import { getCustomers } from '../../../../server/repositories/reads';
import { handle } from '../../../../server/http';

export async function GET(request: Request) {
  return handle(request, () => getCustomers(), { role: 'staff' });
}
