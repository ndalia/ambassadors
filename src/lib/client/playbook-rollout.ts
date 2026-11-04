import type { PlaybookEvaluation, PlaybookRolloutInput, PlaybookRolloutReceipt, PlaybookRollbackTarget, PlaybookRollbackTargetsPage, PlaybookVersionDetail } from '@/contracts/playbook-rollout';
import { ApiError, request } from '@/lib/api-client';

export const PLAYBOOK_ROLLOUT_PAGE_SIZE = 20;
export const PLAYBOOK_ROLLOUT_MAX_PAGE_SIZE = 50;

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function timestamp(value: unknown): value is string {
  return text(value) && Number.isFinite(Date.parse(value));
}

function safeInteger(value: unknown, minimum = 0): value is number {
  return Number.isSafeInteger(value) && (value as number) >= minimum;
}

function isPage(value: unknown, item: (entry: unknown) => boolean): boolean {
  return record(value) && Array.isArray(value.items) && value.items.length <= Number(value.limit)
    && value.items.every(item) && safeInteger(value.total) && safeInteger(value.limit, 1)
    && Number(value.limit) <= PLAYBOOK_ROLLOUT_MAX_PAGE_SIZE
    && (value.nextCursor === null || text(value.nextCursor));
}

function isRollout(value: unknown, playbookId: string, revision?: number, policyDigest?: string): boolean {
  return record(value) && text(value.id) && value.playbookId === playbookId && safeInteger(value.playbookRevision, 1)
    && (revision === undefined || value.playbookRevision === revision) && (policyDigest === undefined || value.policyDigest === policyDigest)
    && safeInteger(value.version, 1) && ['staged', 'active', 'paused', 'rolled_back'].includes(String(value.state))
    && text(value.evaluationId) && text(value.policyDigest) && timestamp(value.updatedAt) && text(value.updatedBy);
}

function isEvaluation(value: unknown): value is PlaybookEvaluation {
  if (!record(value) || !text(value.id) || !text(value.policyDigest) || value.vectorSet !== 'store-transfer-v1'
    || !['passed', 'failed'].includes(String(value.status)) || !Array.isArray(value.vectors) || value.vectors.length !== 6
    || !text(value.evaluatedBy) || !timestamp(value.createdAt)) return false;
  return value.vectors.every(vector => record(vector) && text(vector.name) && typeof vector.expectedAllowed === 'boolean'
    && typeof vector.actualAllowed === 'boolean' && typeof vector.passed === 'boolean');
}

function isAudit(value: unknown): boolean {
  return record(value) && text(value.id) && ['stage', 'activate', 'pause', 'rollback'].includes(String(value.action))
    && text(value.actorId) && safeInteger(value.rolloutVersion, 1)
    && (value.fromState === null || ['staged', 'active', 'paused', 'rolled_back'].includes(String(value.fromState)))
    && ['staged', 'active', 'paused', 'rolled_back'].includes(String(value.toState)) && (value.targetPlaybookId === null || text(value.targetPlaybookId))
    && timestamp(value.createdAt);
}

function isActiveVersion(value: unknown): boolean {
  return record(value) && text(value.playbookId) && safeInteger(value.revision, 1) && text(value.rolloutId);
}

function verifyVersionPage(value: unknown, playbookId: string): asserts value is PlaybookVersionDetail {
  const evaluation = record(value) ? value.evaluation : undefined;
  if (!record(value) || !timestamp(value.asOf) || !record(value.playbook) || value.playbook.id !== playbookId
    || !safeInteger(value.revision, 1) || !text(value.policyDigest) || (evaluation !== null && !isEvaluation(evaluation))
    || (evaluation !== null && isEvaluation(evaluation) && evaluation.policyDigest !== value.policyDigest)
    || (value.rollout !== null && !isRollout(value.rollout, playbookId, value.revision, value.policyDigest))
    || (value.activeVersion !== null && !isActiveVersion(value.activeVersion))
    || !isPage(value.audit, isAudit)) throw new ApiError('INVALID_RESPONSE', 'The playbook rollout detail could not be verified.');
}

function isRollbackTarget(value: unknown): value is PlaybookRollbackTarget {
  return record(value) && text(value.playbookId) && safeInteger(value.revision, 1) && safeInteger(value.rolloutVersion, 1) && text(value.policyDigest);
}

function verifyRollbackTargetsPage(value: unknown, playbookId: string): asserts value is PlaybookRollbackTargetsPage {
  if (!record(value) || !timestamp(value.asOf) || value.playbookId !== playbookId || !isPage(value.targets, isRollbackTarget)) {
    throw new ApiError('INVALID_RESPONSE', 'The playbook rollback targets could not be verified.');
  }
}

function verifyReceipt(value: unknown, playbookId: string, input: PlaybookRolloutInput): asserts value is PlaybookRolloutReceipt {
  if (!record(value) || !text(value.id) || value.playbookId !== playbookId || value.action !== input.action
    || !timestamp(value.createdAt) || !isRollout(value.rollout, playbookId, undefined, input.policyDigest)
    || (value.activeVersion !== null && !isActiveVersion(value.activeVersion))) {
    throw new ApiError('INVALID_RESPONSE', 'The playbook rollout receipt could not be verified.');
  }
  const rollout = value.rollout as PlaybookRolloutReceipt['rollout'];
  const activeVersion = value.activeVersion as PlaybookRolloutReceipt['activeVersion'];
  if (!Number.isSafeInteger(input.expectedVersion) || rollout.version !== input.expectedVersion + 1
    || rollout.updatedBy !== input.expectedActorId) {
    throw new ApiError('INVALID_RESPONSE', 'The playbook rollout receipt could not be verified.');
  }
  const expectedState = input.action === 'activate' ? 'active' : input.action === 'pause' ? 'paused' : 'rolled_back';
  if (rollout.state !== expectedState) throw new ApiError('INVALID_RESPONSE', 'The playbook rollout receipt could not be verified.');
  if (input.action === 'activate' && (!activeVersion || activeVersion.playbookId !== playbookId
    || activeVersion.revision !== rollout.playbookRevision || activeVersion.rolloutId !== rollout.id)) {
    throw new ApiError('INVALID_RESPONSE', 'The playbook rollout receipt could not be verified.');
  }
  if (input.action === 'pause' && activeVersion !== null) throw new ApiError('INVALID_RESPONSE', 'The playbook rollout receipt could not be verified.');
  if (input.action === 'rollback' && (!activeVersion || activeVersion.playbookId !== input.targetPlaybookId)) {
    throw new ApiError('INVALID_RESPONSE', 'The playbook rollout receipt could not be verified.');
  }
}

export function getPlaybookVersionPage(playbookId: string, input: { cursor?: string; limit?: number } = {}, signal?: AbortSignal) {
  const query = new URLSearchParams({ limit: String(input.limit ?? PLAYBOOK_ROLLOUT_PAGE_SIZE) });
  if (input.cursor) query.set('cursor', input.cursor);
  return request<PlaybookVersionDetail>('/playbooks/' + encodeURIComponent(playbookId) + '/version/page?' + query.toString(), undefined, undefined, signal)
    .then(result => { verifyVersionPage(result.data, playbookId); return result; });
}

export function getPlaybookRollbackTargetsPage(playbookId: string, input: { cursor?: string; limit?: number } = {}, signal?: AbortSignal) {
  const query = new URLSearchParams({ limit: String(input.limit ?? PLAYBOOK_ROLLOUT_PAGE_SIZE) });
  if (input.cursor) query.set('cursor', input.cursor);
  return request<PlaybookRollbackTargetsPage>('/playbooks/' + encodeURIComponent(playbookId) + '/rollback-targets/page?' + query.toString(), undefined, undefined, signal)
    .then(result => { verifyRollbackTargetsPage(result.data, playbookId); return result; });
}

export function applyPlaybookRollout(playbookId: string, input: PlaybookRolloutInput, signal?: AbortSignal) {
  return request<PlaybookRolloutReceipt>('/playbooks/' + encodeURIComponent(playbookId) + '/rollout', input, 'POST', signal)
    .then(result => { verifyReceipt(result.data, playbookId, input); return result; });
}
