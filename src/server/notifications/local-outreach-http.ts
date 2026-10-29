import { assertLocalDemo } from '../auth';
import { AppError } from '../errors';

export function assertLocalOutreachRequest(request: Request): void {
  assertLocalDemo(request);
  const expected = process.env.AMBASSADORS_APP_ORIGIN;
  const actual = new URL(request.url);
  const requestOrigin = `${actual.protocol}//${request.headers.get('host') || actual.host}`;
  if (!expected || requestOrigin !== expected || process.env.AMBASSADORS_AUTH_MODE !== 'local') {
    throw new AppError('UNAUTHORIZED', 'Messaging demo access requires the configured local app origin.');
  }
}
