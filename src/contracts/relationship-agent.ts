import type { Customer, ID } from './index';

export type RelationshipObjectiveState = 'waiting' | 'review_required' | 'paused' | 'stopped' | 'expired' | 'budget_exhausted' | 'consent_withdrawn';
export type RelationshipObjective = {
  id: ID; customerId: ID; kind: 'relationship_care'; state: RelationshipObjectiveState; version: number;
  reason: string; lastBrainFingerprint: string | null;
  createdAt: string; deadlineAt: string; lastEvaluatedAt: string | null; nextWakeAt: string | null;
  evaluations: number; maxEvaluations: 2880; cadenceSeconds: 900; modelCalls: 0; externalActions: 0;
};
export type RelationshipCareProposal = {
  id: ID; objectiveId: ID; customerId: ID;
  kind: 'fulfillment_review' | 'delivery_recovery_review' | 'post_purchase_check_in';
  state: 'pending' | 'reviewed' | 'dismissed' | 'superseded'; title: string; rationale: string;
  source: { kind: 'fulfillment_case' | 'recovery_case' | 'purchase'; id: ID; revision: string };
  evidence: { brainFingerprint: string; purchaseIds: ID[]; issueIds: ID[]; procedureIds: ID[] };
  createdAt: string; decidedAt: string | null; decidedBy: ID | null;
};
export type RelationshipBrain = {
  asOf: string; fingerprint: string;
  customer: { profile: Customer; profileRevision: number; brainRevision: number | null;
    messagePreference: 'proactive' | 'transactional' | 'none'; source: string; updatedAt: string };
  purchases: { id: ID; productId: ID; productName: string; totalCents: number; purchasedAt: string;
    source: 'ambassadors_checkout' | 'merchant_reported' }[];
  issues: { id: ID; kind: 'fulfillment_case' | 'recovery_case'; purchaseId: ID; productId: ID;
    state: string; revision: string; createdAt: string }[];
  business: {
    procedures: { id: ID; code: string; revision: number; approvedBy: ID; maxOrderValueCents: number; requiresCustomerConsent: boolean }[];
    workflows: { id: ID; revision: number; enabled: boolean }[];
  };
  limits: { purchases: 20; issues: 20; procedures: 20; truncated: boolean };
};
export type RelationshipObjectiveWorkspace = {
  customerId: ID; brain: RelationshipBrain; objective: RelationshipObjective | null;
  runtime: { enabled: boolean; lastWorkerCheckAt: string | null };
  proposal: RelationshipCareProposal | null; history: RelationshipCareProposal[]; historyLimit: 20;
};
export type RelationshipObjectiveReceipt = {
  id: ID; action: 'start' | 'check' | 'pause' | 'resume' | 'stop' | 'reviewed' | 'dismissed';
  objectiveId: ID; customerId: ID; actorId: ID; idempotencyKey: string; version: number; createdAt: string;
};
export type RelationshipObjectiveMutation = { receipt: RelationshipObjectiveReceipt; workspace: RelationshipObjectiveWorkspace };
export type RelationshipObjectiveCommand =
  | { action: 'start'; expectedActorId: 'operator_demo' | 'manager_demo'; idempotencyKey: string }
  | { action: 'check' | 'pause' | 'resume' | 'stop'; objectiveId: ID; expectedVersion: number; expectedActorId: 'operator_demo' | 'manager_demo'; idempotencyKey: string }
  | { action: 'reviewed' | 'dismissed'; objectiveId: ID; proposalId: ID; expectedVersion: number; expectedActorId: 'operator_demo' | 'manager_demo'; idempotencyKey: string };
