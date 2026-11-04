export type CampaignBatchState = 'draft' | 'queued' | 'running' | 'completed' | 'cancelled' | 'needs_attention';
export type CampaignRecipientState = 'queued' | 'running' | 'accepted' | 'failed' | 'needs_attention' | 'cancelled';

export type CampaignBatchReceipt = {
  id: string;
  name: string;
  sourceVersion: string;
  contentDigest: string;
  recipientCount: number;
  chunkSize: 100;
  state: CampaignBatchState;
  version: number;
  createdAt: string;
};

export type CampaignBatchDetail = CampaignBatchReceipt & {
  content: string;
  completedCount: number;
  failedCount: number;
  attentionCount: number;
  cancelledCount: number;
  queuedCount: number;
  runningCount: number;
  launchedAt: string | null;
  cancelledAt: string | null;
};

export type CampaignBatchRecipient = {
  id: string;
  batchId: string;
  customerId: string;
  sequence: number;
  state: CampaignRecipientState;
  attempt: number;
  nextAttemptAt: string | null;
  leaseExpiresAt: string | null;
  lastErrorCode: string | null;
  providerReceiptId: string | null;
  updatedAt: string;
};

export type CampaignBatchList = {
  asOf: string;
  items: CampaignBatchReceipt[];
  total: number;
  nextCursor: string | null;
  limit: number;
};

export type CampaignBatchRecipientPage = {
  asOf: string;
  items: CampaignBatchRecipient[];
  total: number;
  nextCursor: string | null;
  limit: number;
};

export type CampaignBatchActionReceipt = {
  batchId: string;
  state: CampaignBatchState;
  version: number;
  affectedRecipients: number;
  idempotencyKey: string;
};
