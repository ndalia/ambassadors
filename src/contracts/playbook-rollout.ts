import type { Playbook } from './index';
import type { Page, PageQuery } from './pagination';

export type PlaybookRolloutState = 'staged' | 'active' | 'paused' | 'rolled_back';
export type PlaybookEvaluation = {
  id: string;
  policyDigest: string;
  vectorSet: 'store-transfer-v1';
  status: 'passed' | 'failed';
  vectors: { name: string; expectedAllowed: boolean; actualAllowed: boolean; passed: boolean }[];
  evaluatedBy: string;
  createdAt: string;
};
export type PlaybookRollout = {
  id: string;
  playbookId: string;
  playbookRevision: number;
  version: number;
  state: PlaybookRolloutState;
  evaluationId: string;
  policyDigest: string;
  updatedAt: string;
  updatedBy: string;
};
export type ActivePlaybookVersion = { playbookId: string; revision: number; rolloutId: string };
export type PlaybookRolloutAudit = {
  id: string;
  action: 'stage' | 'activate' | 'pause' | 'rollback';
  actorId: string;
  rolloutVersion: number;
  fromState: PlaybookRolloutState | null;
  toState: PlaybookRolloutState;
  targetPlaybookId: string | null;
  createdAt: string;
};
export type PlaybookVersionDetail = {
  asOf: string;
  playbook: Playbook;
  revision: number;
  policyDigest: string;
  evaluation: PlaybookEvaluation | null;
  rollout: PlaybookRollout | null;
  activeVersion: ActivePlaybookVersion | null;
  audit: Page<PlaybookRolloutAudit>;
};
export type PlaybookRollbackTarget = { playbookId: string; revision: number; rolloutVersion: number; policyDigest: string };
export type PlaybookRollbackTargetsPage = { asOf: string; playbookId: string; targets: Page<PlaybookRollbackTarget> };
export type PlaybookVersionQuery = PageQuery;
export type PlaybookRolloutInput = {
  action: 'activate' | 'pause' | 'rollback';
  expectedActorId: string;
  expectedVersion: number;
  policyDigest: string;
  targetPlaybookId?: string;
  idempotencyKey: string;
};
export type PlaybookRolloutReceipt = {
  id: string;
  playbookId: string;
  action: PlaybookRolloutInput['action'];
  rollout: PlaybookRollout;
  activeVersion: ActivePlaybookVersion | null;
  createdAt: string;
};
