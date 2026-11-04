'use client';

import type {
  CustomerSmsConsentReceipt,
  CustomerSmsPreferences,
  CustomerSmsRevocationReceipt,
  EnqueueCustomerSmsNotificationInput,
  GrantCustomerSmsConsentInput,
  RevokeCustomerSmsConsentInput,
  SmsNotificationReceipt,
} from '../../contracts/portal-sms';
import { ApiError, request, type CustomerAgentTaskView } from '../api-client';

const receiptStates = new Set<SmsNotificationReceipt['state']>([
  'ready', 'claimed', 'sending', 'retry', 'accepted', 'delivered', 'failed',
  'suppressed', 'unknown', 'delivery_conflict',
]);
const configurations = new Set<CustomerSmsPreferences['configuration']>([
  'disabled', 'configuration_incomplete', 'server_configured',
]);
const taskStates = new Set<CustomerAgentTaskView['state']>(['queued', 'running', 'input_required', 'canceled']);
const taskSteps = new Set<CustomerAgentTaskView['checkpoint']['step']>(['queued', 'profile_loaded', 'proposals_ready']);

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasExactFields(value: unknown, fields: string[]): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length === fields.length && keys.every((key) => fields.includes(key));
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200 && value === value.trim();
}

function validUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function validTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function invalidPreferences(): ApiError {
  return new ApiError('INVALID_RESPONSE', 'The SMS preferences could not be verified.');
}

function isReceipt(value: unknown): value is SmsNotificationReceipt {
  if (!hasExactFields(value, ['id', 'taskId', 'channel', 'state'])) return false;
  return validId(value.id) && validId(value.taskId) && value.channel === 'sms' && receiptStates.has(value.state as SmsNotificationReceipt['state']);
}

function isPreferences(value: unknown): value is CustomerSmsPreferences {
  if (!hasExactFields(value, ['asOf', 'configuration', 'canGrant', 'contact', 'consent', 'latestReceipt'])) return false;
  if (!validTimestamp(value.asOf) || !configurations.has(value.configuration as CustomerSmsPreferences['configuration']) || typeof value.canGrant !== 'boolean') return false;
  if (value.contact !== null) {
    if (!hasExactFields(value.contact, ['id', 'maskedPhone', 'verifiedUntil', 'optedOut'])
      || !validId(value.contact.id)
      || typeof value.contact.maskedPhone !== 'string' || !/^••••[0-9]{4}$/.test(value.contact.maskedPhone)
      || !validTimestamp(value.contact.verifiedUntil) || typeof value.contact.optedOut !== 'boolean') return false;
  }
  if (value.consent !== null) {
    if (!hasExactFields(value.consent, ['id', 'contactId', 'expiresAt', 'revoked', 'used'])
      || !validId(value.consent.id) || !validId(value.consent.contactId) || !validTimestamp(value.consent.expiresAt)
      || typeof value.consent.revoked !== 'boolean' || typeof value.consent.used !== 'boolean') return false;
    if (value.contact === null || value.consent.contactId !== value.contact.id) return false;
  }
  if (value.canGrant && (value.configuration !== 'server_configured' || value.contact === null || value.contact.optedOut)) return false;
  return value.latestReceipt === null || isReceipt(value.latestReceipt);
}

function validIdempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 8 && value.length <= 160 && value === value.trim();
}

function invalidTask(): ApiError {
  return new ApiError('INVALID_RESPONSE', 'The customer task could not be verified.');
}

function assertTask(value: unknown, customerId: string): asserts value is CustomerAgentTaskView {
  if (!hasExactFields(value, ['id', 'agentId', 'customerId', 'kind', 'state', 'version', 'checkpoint', 'createdAt', 'updatedAt'])
    || !validUuid(value.id) || !validUuid(value.agentId) || value.customerId !== customerId || !validId(value.customerId)
    || value.kind !== 'prepare_recommendations' || !taskStates.has(value.state as CustomerAgentTaskView['state'])
    || typeof value.version !== 'number' || !Number.isSafeInteger(value.version) || value.version < 0 || !validTimestamp(value.createdAt) || !validTimestamp(value.updatedAt)
    || !isObject(value.checkpoint) || !('step' in value.checkpoint) || !('brainRevision' in value.checkpoint)
    || !taskSteps.has(value.checkpoint.step as CustomerAgentTaskView['checkpoint']['step'])
    || typeof value.checkpoint.brainRevision !== 'number' || !Number.isSafeInteger(value.checkpoint.brainRevision) || value.checkpoint.brainRevision < 0
    || Object.keys(value.checkpoint).some(key => !['step', 'brainRevision', 'proposals'].includes(key))) {
    throw invalidTask();
  }
}

function assertGrantInput(input: GrantCustomerSmsConsentInput): void {
  if (!isObject(input) || !hasExactFields(input, ['contactId', 'expiresInSeconds', 'idempotencyKey'])
    || !validId(input.contactId) || !Number.isSafeInteger(input.expiresInSeconds) || input.expiresInSeconds < 60 || input.expiresInSeconds > 3600
    || !validIdempotencyKey(input.idempotencyKey)) throw new ApiError('INVALID_INPUT', 'The SMS consent request is invalid.');
}

function assertConsentReceipt(value: unknown, input: GrantCustomerSmsConsentInput): asserts value is CustomerSmsConsentReceipt {
  if (!hasExactFields(value, ['id', 'contactId', 'purpose', 'expiresAtMs'])
    || !validId(value.id) || value.contactId !== input.contactId || value.purpose !== 'demo_notification'
    || typeof value.expiresAtMs !== 'number' || !Number.isSafeInteger(value.expiresAtMs) || value.expiresAtMs <= 0) {
    throw new ApiError('INVALID_RESPONSE', 'The SMS consent receipt could not be verified.');
  }
}

function assertRevocationInput(consentId: string, input: Pick<RevokeCustomerSmsConsentInput, 'idempotencyKey'>): void {
  if (!validId(consentId) || !isObject(input) || !hasExactFields(input, ['idempotencyKey']) || !validIdempotencyKey(input.idempotencyKey)) {
    throw new ApiError('INVALID_INPUT', 'The SMS revocation request is invalid.');
  }
}

function assertRevocationReceipt(value: unknown, consentId: string): asserts value is CustomerSmsRevocationReceipt {
  if (!hasExactFields(value, ['id', 'revoked']) || value.id !== consentId || !validId(value.id) || value.revoked !== true) {
    throw new ApiError('INVALID_RESPONSE', 'The SMS revocation receipt could not be verified.');
  }
}

export async function getCustomerSmsPreferences(signal?: AbortSignal) {
  const result = await request<CustomerSmsPreferences>('/customer-agent/sms/preferences', undefined, undefined, signal);
  if (!isPreferences(result.data)) throw invalidPreferences();
  return result;
}

export async function createCustomerSmsTask(customerId: string, idempotencyKey: string, signal?: AbortSignal) {
  if (!validId(customerId) || !validIdempotencyKey(idempotencyKey)) throw new ApiError('INVALID_INPUT', 'The customer task request is invalid.');
  const result = await request<CustomerAgentTaskView>('/customer-agent/tasks', { kind: 'prepare_recommendations', idempotencyKey }, undefined, signal);
  assertTask(result.data, customerId);
  return result;
}

export async function enqueueCustomerSmsNotification(
  taskId: string,
  input: EnqueueCustomerSmsNotificationInput,
  signal?: AbortSignal,
) {
  if (!validUuid(taskId) || !isObject(input) || !hasExactFields(input, input.expectedConsentId === undefined ? ['idempotencyKey'] : ['idempotencyKey', 'expectedConsentId'])
    || !validIdempotencyKey(input.idempotencyKey) || (input.expectedConsentId !== undefined && !validUuid(input.expectedConsentId))) {
    throw new ApiError('INVALID_INPUT', 'The SMS notification request is invalid.');
  }
  const result = await request<SmsNotificationReceipt>(
    '/customer-agent/tasks/' + encodeURIComponent(taskId) + '/notifications/sms',
    input,
    undefined,
    signal,
  );
  if (!isReceipt(result.data) || result.data.taskId !== taskId) throw new ApiError('INVALID_RESPONSE', 'The SMS notification receipt could not be verified.');
  return result;
}

export async function grantCustomerSmsConsent(input: GrantCustomerSmsConsentInput, signal?: AbortSignal) {
  assertGrantInput(input);
  const result = await request<CustomerSmsConsentReceipt>('/customer-agent/sms/consents', input, undefined, signal);
  assertConsentReceipt(result.data, input);
  return result;
}

export async function revokeCustomerSmsConsent(
  consentId: string,
  input: Pick<RevokeCustomerSmsConsentInput, 'idempotencyKey'>,
  signal?: AbortSignal,
) {
  assertRevocationInput(consentId, input);
  const result = await request<CustomerSmsRevocationReceipt>(
    '/customer-agent/sms/consents/' + encodeURIComponent(consentId) + '/revoke',
    input,
    undefined,
    signal,
  );
  assertRevocationReceipt(result.data, consentId);
  return result;
}

export async function getCustomerSmsReceipt(receiptId: string, signal?: AbortSignal) {
  if (!validId(receiptId)) throw new ApiError('INVALID_INPUT', 'The SMS receipt request is invalid.');
  const result = await request<SmsNotificationReceipt>('/customer-agent/sms/receipts/' + encodeURIComponent(receiptId), undefined, undefined, signal);
  if (!isReceipt(result.data) || result.data.id !== receiptId) throw invalidPreferences();
  return result;
}
