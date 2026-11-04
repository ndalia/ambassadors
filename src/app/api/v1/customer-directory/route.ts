import { getCustomerDirectory } from '../../../../server/repositories/reads';
import { AppError, handle } from '../../../../server/http';

export const GET = (request: Request) => handle(request, async () => {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(key => key !== 'q') || params.getAll('q').length > 1) throw new AppError('INVALID_INPUT', 'Use one customer name query.');
  const query = (params.get('q') ?? '').trim();
  if (query.length > 80) throw new AppError('INVALID_INPUT', 'Search must be at most 80 characters.');
  return getCustomerDirectory(query);
}, { role: 'staff' });
