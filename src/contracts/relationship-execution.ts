import type { ID, Product } from './index';
type RecoveryDraftPreview = {
  revision: string; objectiveId: ID; proposalId: ID; planId: ID | null;
  customerId: ID; customerName: string; caseId: ID; caseVersion: number; sourceRevision: string;
  originalProductName: string; product: Product; catalogPriceCents: number; priceCents: number;
  discountPercent: 10; quantity: 1; maxEffects: 1; maxDurationSeconds: 86400; objectiveDeadlineAt: string;
  reason: string; asOf: string;
};
type RecoveryDraftGrant = {
  id: ID; version: number; capability: 'prepare_recovery_offer';
  objectiveId: ID; proposalId: ID; planId: ID | null; customerId: ID;
  previewRevision: string; caseId: ID; caseVersion: number; sourceRevision: string;
  productId: ID; catalogPriceCents: number; maxPriceCents: number; discountPercent: 10; quantity: 1; maxEffects: 1;
  authorizedBy: ID; authorizedAt: string; expiresAt: string;
  state: 'authorized' | 'consumed' | 'revoked' | 'expired' | 'blocked';
  reason: string; canRevoke: boolean;
};
type RelationshipExecutionReceipt = {
  id: ID; grantId: ID; objectiveId: ID; proposalId: ID; customerId: ID; capability: 'prepare_recovery_offer';
  actor: 'brand_agent'; caseId: ID; offerId: ID | null;
  status: 'draft_prepared' | 'blocked'; reason: string; createdAt: string;
};
type RelationshipExecution = {
  id: ID; grant: RecoveryDraftGrant; receipt: RelationshipExecutionReceipt | null;
  status: 'authorized' | 'paused' | 'awaiting_manager' | 'awaiting_customer' | 'redeemed' | 'rejected' | 'revoked' | 'expired' | 'blocked';
  reason: string; observedAt: string;
  offer: null | { id: ID; version: number; status: string; expiresAt: string };
  recoveryPurchase: null | { orderId: ID; receiptId: ID; totalCents: number; completedAt: string };
};
type RelationshipExecutionWorkspace = {
  enabled: boolean; preview: RecoveryDraftPreview | null; unavailableReason: string | null;
  latest: RelationshipExecution | null; history: RelationshipExecution[]; historyLimit: 20;
};
export type { RecoveryDraftPreview, RecoveryDraftGrant, RelationshipExecutionReceipt, RelationshipExecution, RelationshipExecutionWorkspace };
