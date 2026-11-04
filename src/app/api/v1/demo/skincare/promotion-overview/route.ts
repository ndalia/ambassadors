import { AppError, handle } from '../../../../../../server/http';
import { getSkincarePromotionOverview } from '../../../../../../server/skincare-demo';

function options(request: Request) {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(key => !['customerId', 'includePreviews'].includes(key)) || params.getAll('includePreviews').length > 1
    || (params.has('includePreviews') && !['true', 'false'].includes(params.get('includePreviews')!))) {
    throw new AppError('INVALID_INPUT', 'Use up to three distinct customerId values and one includePreviews flag.');
  }
  const customerIds = params.has('customerId') ? params.getAll('customerId') : undefined;
  return { customerIds, includePreviews: params.get('includePreviews') !== 'false' };
}

export const GET = (request: Request) => handle(request, principal =>
  getSkincarePromotionOverview(principal, options(request)), { role: 'staff' });
