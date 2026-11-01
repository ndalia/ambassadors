// IDs, source revisions, actor identity, timestamps and states are server-derived.
import type { ID } from './index';
type StaffActor = 'operator_demo' | 'manager_demo';
type IsoDate = string;
type KnowledgeScope = { kind: 'business' } | { kind: 'customer'; customerId: ID };
type BusinessSourceKind = 'product' | 'approved_playbook';
type CustomerSourceKind = 'customer_profile' | 'recommendation_feedback' | 'incoming_reply' | 'order' | 'fulfillment_case' | 'recovery_case';

// expectedRevision is an opaque token obtained from the server source picker.
// It binds the exact canonical content the Operator saw, not a caller-owned version.
// Product tokens include canonical-content digest (not just an integration counter).
type KnowledgeSourceInput<K extends string = BusinessSourceKind | CustomerSourceKind> = {
  kind: K; id: ID; expectedRevision: string;
};
type KnowledgeSource = {
  kind: BusinessSourceKind | CustomerSourceKind; id: ID; revision: string;
  label: string; scope: KnowledgeScope; recordedAt: IsoDate;
  trust: 'canonical_record' | 'customer_stated' | 'customer_message' | 'approved_procedure';
};
type KnowledgeAuthor = { kind: 'operator_authored'; actorId: ID; recordedAt: IsoDate };
type KnowledgeReview = { decision: 'approve' | 'reject'; actorId: ID; decidedAt: IsoDate; notes: string };
type KnowledgeRetraction = { actorId: ID; retractedAt: IsoDate; reason: string };
type KnowledgeSourceValidity = {
  status: 'current' | 'changed' | 'unavailable'; checkedAt: IsoDate;
  invalidRefs: { kind: KnowledgeSource['kind']; id: ID; reason: 'changed' | 'unavailable' }[];
};
type KnowledgeEligibility = {
  eligible: boolean;
  reason: null | 'PENDING_REVIEW' | 'REJECTED' | 'SUPERSEDED' | 'EXPIRED' | 'RETRACTED' | 'SOURCE_CHANGED' | 'SOURCE_UNAVAILABLE' | 'CONSENT_WITHDRAWN';
};
type KnowledgeRevisionSummary = {
  id: ID; noteId: ID; revision: number; title: string;
  state: 'proposed' | 'active' | 'rejected' | 'superseded' | 'expired' | 'retracted';
  createdAt: IsoDate; expiresAt: IsoDate;
  sourceValidity: KnowledgeSourceValidity; eligibility: KnowledgeEligibility;
};
type KnowledgeRevision = KnowledgeRevisionSummary & {
  scope: KnowledgeScope; body: string; tags: string[];
  supersedesRevisionId: ID | null; author: KnowledgeAuthor; sources: KnowledgeSource[];
  review: KnowledgeReview | null; retraction: KnowledgeRetraction | null;
  trust: 'operator_proposed_context' | 'manager_reviewed_context';
  authority: 'context_only';
};
type KnowledgeHeadSummary = {
  id: ID; scope: KnowledgeScope; version: number; updatedAt: IsoDate;
  latestRevision: KnowledgeRevisionSummary;
  // These are independent of paginated history, including a pending correction.
  pendingRevision: KnowledgeRevisionSummary | null;
  // Retained even when expired/retracted. Never falls back to an older revision.
  currentReviewedRevision: KnowledgeRevisionSummary | null;
};
type KnowledgeListFilter = 'all' | 'needs_review' | 'active';
type KnowledgeListWorkspace = {
  asOf: IsoDate; filter: KnowledgeListFilter; customerId: ID | null; scope: 'all' | 'business' | 'customer';
  // Counts apply tenant/scope/customer filtering BEFORE the head limit.
  // Categories overlap: an active head can also have a pending correction.
  counts: { heads: number; needsReview: number; active: number; expired: number; retracted: number; sourceInvalid: number };
  heads: KnowledgeHeadSummary[]; limit: 20; hasMore: boolean; nextCursor: string | null;
};
type KnowledgeDetailWorkspace = {
  asOf: IsoDate; head: KnowledgeHeadSummary;
  pendingRevision: KnowledgeRevision | null;
  currentReviewedRevision: KnowledgeRevision | null;
  // Older revisions only; current/pending do not disappear behind this limit.
  history: KnowledgeRevision[]; historyLimit: 20; hasMoreHistory: boolean; nextBeforeRevision: number | null;
};

type MutationIdentity = { expectedActorId: StaffActor; idempotencyKey: string };
type DraftContent = {
  title: string; body: string; tags: string[]; expiresAt: IsoDate;
  // Bounds: title 1..120, body 10..1200 chars, tags<=6 of1..40,
  // sources1..5. UTF8 retrieval projection has its separate4KiB bound.
};
type ProposeKnowledgeInput = MutationIdentity & DraftContent & (
  | { scope: { kind: 'business' }; sourceRefs: KnowledgeSourceInput<BusinessSourceKind>[] }
  | { scope: { kind: 'customer'; customerId: ID }; sourceRefs: KnowledgeSourceInput[] }
);
type CorrectKnowledgeInput = MutationIdentity & DraftContent & {
  expectedHeadVersion: number; baseRevisionId: ID; sourceRefs: KnowledgeSourceInput[];
  // Scope is loaded from the head, immutable and absent from this request.
  // A correction is rejected while another pending revision exists.
};
type ReviewKnowledgeInput = MutationIdentity & {
  expectedHeadVersion: number; decision: 'approve' | 'reject'; notes: string;
};
type RetractKnowledgeInput = MutationIdentity & {
  expectedHeadVersion: number; currentReviewedRevisionId: ID; reason: string;
};
type KnowledgeReceiptBase = {
  id: ID; noteId: ID; revisionId: ID; scope: KnowledgeScope;
  headVersion: number; actorId: ID; idempotencyKey: string; createdAt: IsoDate;
};
type KnowledgeReceipt = KnowledgeReceiptBase & (
  | { action: 'propose' | 'correct' | 'retract'; decision: null }
  | { action: 'review'; decision: 'approve' | 'reject' }
);
type KnowledgeMutation = { receipt: KnowledgeReceipt; workspace: KnowledgeDetailWorkspace };

// Optional bounded source-picker endpoint. No arbitrary fetch URL, document ingest,
// customer-private agent memory, or caller-authored source labels are supported.
type KnowledgeSourceCatalog = {
  scope: KnowledgeScope; sources: KnowledgeSource[]; limit: 20; hasMore: boolean; nextCursor: string | null;
};

type RetrievalTrust = 'customer_stated' | 'customer_message' | 'manager_reviewed_context';
type RelationshipRetrievalItem = {
  ref: string; kind: 'feedback' | 'incoming_reply' | 'knowledge_note';
  scope: KnowledgeScope;
  source: { kind: KnowledgeSource['kind'] | 'knowledge_revision'; id: ID; revision: string; recordedAt: IsoDate };
  title: string; text: string; excerpt: boolean;
  trust: RetrievalTrust; authority: 'context_only';
  // For a note, exact author/review/source provenance is inspectable by staff.
  note: null | { noteId: ID; revisionId: ID; revision: number; expiresAt: IsoDate; author: KnowledgeAuthor; review: KnowledgeReview; sources: KnowledgeSource[] };
};
type RelationshipRetrieval = {
  asOf: IsoDate; policyVersion: 'care-retrieval-v1'; fingerprint: string;
  customerId: ID; queryTerms: string[]; items: RelationshipRetrievalItem[];
  // At most3notes+2feedback+2incomingreplies. ExistingC49profile_1 is reused.
  limits: { maxItems: 7; maxProjectedBytes: 4096; selectedItems: number; projectedBytes: number; capped: boolean };
};

export type {
  KnowledgeScope, KnowledgeSourceInput, KnowledgeSource, KnowledgeRevisionSummary, KnowledgeRevision,
  KnowledgeHeadSummary, KnowledgeListWorkspace, KnowledgeDetailWorkspace, ProposeKnowledgeInput,
  CorrectKnowledgeInput, ReviewKnowledgeInput, RetractKnowledgeInput, KnowledgeReceipt, KnowledgeMutation,
  KnowledgeSourceCatalog, RelationshipRetrievalItem, RelationshipRetrieval,
};
