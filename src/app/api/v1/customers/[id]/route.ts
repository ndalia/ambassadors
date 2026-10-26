import { getCustomer } from '../../../../../server/repositories/reads';
import { AppError, handle } from '../../../../../server/http';
import { isDbConfigured } from '../../../../../server/db';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(request, async (principal) => {
    if (isDbConfigured() && principal.role === 'customer' && principal.customerId !== id) {
      throw new AppError('UNAUTHORIZED', 'Customers can only view their own profile.');
    }
    const customer = await getCustomer(id);
    if (!customer) throw new AppError('NOT_FOUND', 'Customer not found.');
    return customer;
  });
}
