import { body, handle } from '../../../../../server/http';
import { AppError } from '../../../../../server/errors';
import { assertSmsWorkerRequest, createConfiguredSmsWorker } from '../../../../../server/notifications/worker-runtime';
import { smsWorkerRunInput } from '../../../../../server/notifications/worker-contracts';
import { consumeHostedWorkerWake } from '../../../../../server/hosted-worker-wake';

export const runtime = 'nodejs';
export const maxDuration = 30;

export const POST = (request: Request) => handle(request, async () => {
  assertSmsWorkerRequest(request);
  if (new URL(request.url).searchParams.size) throw new AppError('INVALID_INPUT', 'The SMS worker accepts no query parameters.');
  const input = await body(request, smsWorkerRunInput);
  const worker = createConfiguredSmsWorker();
  if (!worker) throw new AppError('NOT_CONFIGURED', 'The SMS worker is disabled or incompletely configured.');
  return worker.runOnce(input.key);
}, { public: true });

/** A consumed scheduler wake is the only hosted authority; browser/manual GETs never fall back to a session. */
export const GET = (request: Request) => handle(request, async () => {
  const wake = await consumeHostedWorkerWake(request, 'sms');
  if (wake === null) throw new AppError('UNAUTHORIZED', 'The scheduled SMS worker wake is required.');
  if (wake === false) return { idle: true, processed: false, receipt: null };
  const dispatchId = request.headers.get('x-ambassadors-wake-id');
  if (!dispatchId) throw new AppError('UNAUTHORIZED', 'The scheduled SMS worker wake is required.');
  const worker = createConfiguredSmsWorker();
  if (!worker) throw new AppError('NOT_CONFIGURED', 'The SMS worker is disabled or incompletely configured.');
  return worker.runOnce(dispatchId);
}, { public: true });
