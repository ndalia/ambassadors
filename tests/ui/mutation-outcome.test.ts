import { expect, it } from 'vitest';
import { ApiError, isUncertainMutationError } from '../../src/lib/api-client';

it.each(['NOT_CONFIGURED', 'NOT_FOUND', 'INVALID_INPUT', 'UNAUTHORIZED', 'CONSENT_REQUIRED', 'INSUFFICIENT_STOCK', 'STORE_FULFILLMENT_RULE_MISSING', 'APPROVAL_REQUIRED', 'CONFLICT'])('recognizes the explicit no-effect denial %s', (code) => {
  expect(isUncertainMutationError(new ApiError(code, 'Action denied.'))).toBe(false);
});

it.each(['INTERNAL_ERROR', 'NETWORK_ERROR', 'INVALID_RESPONSE', 'HTTP_ERROR', 'IDEMPOTENCY_REPLAY', 'UNKNOWN_FUTURE_ERROR'])('retains a command after a possibly post-commit failure %s', (code) => {
  expect(isUncertainMutationError(new ApiError(code, 'Outcome cannot be established.'))).toBe(true);
});

it('treats unstructured errors as uncertain', () => {
  expect(isUncertainMutationError(new TypeError('Connection closed.'))).toBe(true);
  expect(isUncertainMutationError(new Error('Unclassified failure.'))).toBe(true);
  expect(isUncertainMutationError(null)).toBe(true);
});
