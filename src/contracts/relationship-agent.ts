import type { Customer, ID } from './index';
import type { RelationshipRetrieval } from './knowledge';
import type { RelationshipExecutionWorkspace } from './relationship-execution';

export type RelationshipObjectiveState = 'waiting' | 'review_required' | 'paused' | 'stopped' | 'expired' | 'budget_exhausted' | 'consent_withdrawn';
export type RelationshipObjective = {
  id: ID; customerId: ID; kind: 'relationship_care'; state: RelationshipObjectiveState; version: number;
  reason: string; lastBrainFingerprint: string | null;
  createdAt: string; deadlineAt: string; lastEvaluatedAt: string | null; nextWakeAt: string | null;
  evaluations: number; maxEvaluations: 2880; cadenceSeconds: 900; modelCalls: number; externalActions: 0;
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
  retrieval?: RelationshipRetrieval;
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
  planner?: RelationshipPlanner;
  execution?: RelationshipExecutionWorkspace;
  proposal: RelationshipCareProposal | null; history: RelationshipCareProposal[]; historyLimit: 20;
};
export type RelationshipObjectiveReceipt = {
  id: ID; action: 'start' | 'check' | 'pause' | 'resume' | 'stop' | 'reviewed' | 'dismissed' | 'planner_mode' | 'authorize_execution' | 'revoke_execution';
  objectiveId: ID; customerId: ID; actorId: ID; idempotencyKey: string; version: number; createdAt: string; mode?: RelationshipPlannerMode;
  grantId?: ID; grantVersion?: number; previewRevision?: string;
};
export type RelationshipObjectiveMutation = { receipt: RelationshipObjectiveReceipt; workspace: RelationshipObjectiveWorkspace };
export type RelationshipObjectiveCommand =
  | { action: 'authorize_execution'; expectedPreviewRevision: string; objectiveId: ID; expectedVersion: number; expectedActorId: 'manager_demo'; idempotencyKey: string }
  | { action: 'revoke_execution'; grantId: ID; expectedGrantVersion: number; objectiveId: ID; expectedVersion: number; expectedActorId: 'manager_demo'; idempotencyKey: string }
  | { action: 'planner_mode'; mode: RelationshipPlannerMode; objectiveId: ID; expectedVersion: number; expectedActorId: 'operator_demo' | 'manager_demo'; idempotencyKey: string }
  | { action: 'start'; expectedActorId: 'operator_demo' | 'manager_demo'; idempotencyKey: string }
  | { action: 'check' | 'pause' | 'resume' | 'stop'; objectiveId: ID; expectedVersion: number; expectedActorId: 'operator_demo' | 'manager_demo'; idempotencyKey: string }
  | { action: 'reviewed' | 'dismissed'; objectiveId: ID; proposalId: ID; expectedVersion: number; expectedActorId: 'operator_demo' | 'manager_demo'; idempotencyKey: string };

export type RelationshipPlannerMode = 'deterministic' | 'model_assisted';
export type RelationshipPlanEvidence = {
  ref: string; kind: 'profile' | 'purchase' | 'fulfillment_case' | 'recovery_case' | 'workflow' | 'procedure' | 'feedback' | 'incoming_reply' | 'knowledge_note';
  sourceId: ID; revision: string; observedAt: string;
};
export type RelationshipPlan = {
  id: ID; attemptId: ID; objectiveId: ID; customerId: ID; revision: number;
  supersedesId: ID | null; brainFingerprint: string; summary: string;
  decision: { capability: 'propose_care'; kind: RelationshipCareProposal['kind']; source: RelationshipCareProposal['source'] }
    | { capability: 'wait'; reasonCode: 'await_new_evidence' | 'no_suitable_candidate' };
  evidence: RelationshipPlanEvidence[]; retrieval?: RelationshipRetrieval; steps: { label: string; status: 'proposed' | 'waiting' }[];
  policy: { status: 'allowed' | 'waiting' | 'blocked'; reason: string };
  applicability: 'current' | 'stale'; proposalId: ID | null; createdAt: string; nextWakeAt: string | null;
};
export type RelationshipPlanningAttempt = {
  id: ID; objectiveId: ID; customerId: ID;
  status: 'reserved' | 'counting' | 'generating' | 'applied' | 'waiting' | 'unknown' | 'failed' | 'invalid' | 'stale';
  createdAt: string; updatedAt: string; errorCode: string | null;
  inputTokensCounted: number | null; providerResponseId: string | null;
  model: string | null; inputTokensKnown: number | null; outputTokensKnown: number | null;
};
export type RelationshipPlanner = {
  mode: RelationshipPlannerMode; enabled: boolean;
  status: 'disabled' | 'idle' | 'reserved' | 'counting' | 'generating' | 'ready' | 'waiting' | 'unknown' | 'failed' | 'budget_exhausted' | 'blocked';
  reason: string; policyVersion: 'care-planner-v1'; latestAttempt: RelationshipPlanningAttempt | null; latestPlan: RelationshipPlan | null;
  budget: {
    maxTurns: 4; turnsUsed: number; countRequestsUsed: number; generationRequestsUsed: number;
    maxInputTokensPerTurn: 6000; maxOutputTokensPerTurn: 600; maxTokens: 26400;
    inputTokensKnown: number; outputTokensKnown: number; tokensReserved: number;
    maxEstimatedCostMicros: 30000; estimatedCostKnownMicros: number; estimatedCostReservedMicros: number;
    rateCardVersion: 'gpt-5.4-mini-standard-2026-11-01';
  };
};
