/** Integrator-owned, FROZEN shared DTOs. No unilateral changes. */
export type { AuthConfiguration } from './hosted';
export type ID = string;
export type Result<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; details?: unknown } };
export type BeautyPreferences = { routineInterests: string[]; productPreferences: string[]; vipEarlyAccess: boolean; updatedAt: string; source: string };
export type BeautyProductAttributes = { routineStep: 'cleanse' | 'essence' | 'moisturize' | 'lip' | 'travel'; benefits: string[]; features: string[]; launch?: { campaignId: ID; earlyAccessAt: string; publicReleaseAt: string } };
export type Customer = { id: ID; name: string; segment: 'high_value' | 'new' | 'loyal'; preferredStyles: string[]; preferredColors: string[]; size: string; budgetCents: number; lastPurchased?: string; consented: boolean; beauty?: BeautyPreferences };
export type Product = { id: ID; name: string; category: string; color: string; tags: string[]; priceCents: number; isSale: boolean; imageHint: string; beauty?: BeautyProductAttributes };
export type DropAccess = { campaignId: ID; productId: ID; opensAt: string; publicReleaseAt: string; vipEligible: boolean; eligible: boolean; reason: 'VIP_EARLY_ACCESS' | 'PUBLIC_RELEASE' | 'NOT_RELEASED' | 'WINDOW_NOT_OPEN'; checkedAt: string };
export type SkincareCampaign = { id: ID; title: string; productId: ID; earlyAccessAt: string; publicReleaseAt: string };
export type SkincareContext = { active: boolean; brand: { name: 'Dew Edit'; fictional: true } | null; campaign: SkincareCampaign | null; customerId: ID | null; access: DropAccess | null };
export type SkincareOverview = {
  brand: { name: 'Dew Edit'; fictional: true }; asOf: string; campaign: SkincareCampaign;
  audience: { total: number; vip: number; returning: number; new: number; eligible: number };
  customers: { customer: Customer; access: DropAccess; recommendations: { product: Product; score: number; reason: string }[] }[];
  outcomes: { seedHistoryOrders: number; completedOrders: number; revenueCents: number; resolvedCases: number; playbookReuses: number; receipts: { id: ID; runId: ID; productId: ID; totalCents: number; completedAt: string; offer?: { campaignId: ID; generatedAt: string } }[] };
  scenarioStartedAt: string;
};
export type PortalCatalogAvailability = {
  customerId: ID; checkedAt: string;
  products: { productId: ID; onlineAvailable: boolean; storeAvailable: boolean }[];
};
export type Recommendation = { productId: ID; score: number; reason: string };
export type RecommendationSet = { campaignId: ID; customerId: ID; generatedAt: string; recommendations: Recommendation[] };
export type Campaign = { id: ID; title: string; message: string; status: 'draft' | 'sent' };
export type CampaignLaunchReceipt = { campaignId: ID; eventIds: ID[]; customersTargeted: number; simulated: true };
export type AgentEvent = { id: ID; runId: ID; type: 'requested' | 'tool_called' | 'tool_failed' | 'human_case_created' | 'human_resolved' | 'playbook_proposed' | 'playbook_approved' | 'completed' | 'failed' | 'checkout_request_closed'; actor: 'customer' | 'personal_agent' | 'brand_agent' | 'operator' | 'manager'; timestamp: string; summary: string; metadata?: Record<string, unknown> };
export type AgentRun = { id: ID; customerId: ID; state: 'requested' | 'running' | 'needs_human' | 'completed' | 'failed'; task: string; events: AgentEvent[]; receiptId?: ID };
export type HumanCase = { id: ID; runId: ID; customerId: ID; failureCode: string; state: 'pending' | 'in_progress' | 'resolved'; productId: ID; summary: string; locationSuggestion?: string; operatorMinutes?: number; resolution?: string; evidence?: string };
export type FulfillmentApproval = {
  caseId: ID; orderId: ID; customerId: ID;
  product: { id: ID; name: string; color: string };
  quantity: number; unitPriceCents: number; totalCents: number; location: 'SF-STORE';
  consentReference: ID | null; expiresAt: string | null; approvalStatus: 'active' | 'expired' | 'missing';
  canApprove: boolean;
  blockedReason: null | 'ACTIVE_APPROVAL' | 'CASE_NOT_PENDING' | 'SCOPE_MISMATCH' | 'CUSTOMER_DISABLED' | 'PRICE_CHANGED' | 'OVER_BUDGET' | 'POLICY_LIMIT' | 'STOCK_UNAVAILABLE';
};
export type FulfillmentApprovalList = { customerId: ID; cases: FulfillmentApproval[] };
export type FulfillmentApprovalReceipt = { id: ID; caseId: ID; orderId: ID; customerId: ID; totalCents: number; expiresAt: string; simulated: true };
export type Playbook = { id: ID; code: string; status: 'proposed' | 'approved' | 'rejected'; description: string; constraints: { maxOrderValueCents: number; storeStockGte: number; customerConsentRequired: boolean }; approvedBy?: ID; sourceCaseId: ID; enabled: boolean };
export type DemoPurchaseConsent = { authorizationToken: string; customerId: ID; productId: ID; maxPriceCents: number; expiresAt: string; simulated: true };
export type ActionReceipt = { id: ID; runId: ID; kind: 'simulated_order' | 'simulated_store_fulfillment'; completedAt: string; simulated: true; totalCents: number; status: 'completed' | 'human_required'; productId: ID };
export type OrderAttempt = { run: AgentRun; orderId?: ID; receipt?: ActionReceipt; humanCase?: HumanCase };
export type PortalOrderRequestOutcome = {
  customerId: ID; productId: ID; orderKey: string; checkedAt: string;
  closure: { id: ID; closedAt: string } | null;
  recordedState: AgentRun['state'] | null;
  current: { orderId: ID; runId: ID; state: AgentRun['state']; totalCents: number; receipt: ActionReceipt | null } | null;
};
export type PortalOrderHistoryEntry = NonNullable<PortalOrderRequestOutcome['current']> & {
  productId: ID; productName: string | null; quantity: number; requestedAt: string;
};
export type PortalOrderHistory = { customerId: ID; asOf: string; limit: 20; total: number; orders: PortalOrderHistoryEntry[] };
export type DashboardMetrics = { totalRequests: number; completedOutcomes: number; orders: number; escalations: number; operatorMinutes: number; automatedPlaybookReuses: number; a2aRequests: number; topFailureCodes: { code: string; count: number }[]; dataMode: 'seeded' | 'live_demo' };
export type PersonalAgentRequest = { customerId: ID; budgetCents: number; preferredStyles: string[]; intent: 'recommend_and_prepare_cart'; customerApprovalRequired: true };
export type PersonalAgentResponse = { proposals: { productId: ID; priceCents: number; rationale: string }[]; requiresCustomerApproval: true; simulated: true };

export type CustomerOutreachDraft = {
  taskId: ID;
  version: number;
  customerId: ID;
  channel: 'sms';
  state: 'draft';
  message: string;
  analysis: {
    productId: ID;
    productName: string;
    priceCents: number;
    rationale: string;
    preferredStyles: string[];
    preferredColors: string[];
    budgetCents: number;
  };
  delivery: { state: 'not_configured'; reason: string };
};

export type LocalTelegramReceipt = {
  id: ID;
  taskId: ID;
  customerId: ID;
  taskVersion: number;
  status: 'sending' | 'accepted' | 'failed' | 'unknown';
  recipientMasked: string;
  createdAt: string;
  updatedAt: string;
  provider: 'telegram';
  errorCode?: string;
};

export type LocalTelegramConnectionStatus = {
  configured: boolean;
  enabled: boolean;
  recipientMasked: string | null;
  missing: string[];
  provider: 'telegram';
  mode: 'local_only';
};

export type TelegramContactPurpose = 'transactional' | 'transactional_and_proactive';
export type TelegramContact = {
  id: ID;
  mode: 'shared_demo' | 'customer_linked';
  status: 'active' | 'revoked';
  purpose: TelegramContactPurpose;
  revision: number;
  recipientLabel: string;
  verifiedAt?: string;
  updatedAt: string;
};
export type TelegramConnectionWorkspace = {
  customerId: ID;
  contact: TelegramContact | null;
  pendingLink?: {
    id: ID;
    state: 'waiting_for_telegram' | 'telegram_verified';
    purpose: TelegramContactPurpose;
    expiresAt: string;
  };
};
export type TelegramLinkIssue = {
  customerId: ID;
  id: ID;
  state: 'waiting_for_telegram';
  expiresAt: string;
  deepLink: string;
};

export type CustomerTaskSurfaceWire = {
  taskId: ID;
  expectedVersion: number;
  messages: [
    { version: 'v0.9.1'; createSurface: { surfaceId: ID; catalogId: string; sendDataModel: false } },
    { version: 'v0.9.1'; updateComponents: { surfaceId: ID; components: (
      { id: ID; component: 'Text'; text: string } |
      { id: ID; component: 'Column'; children: ID[] } |
      { id: ID; component: 'Button'; child: ID; action: { event: {
        name: 'resume_task' | 'cancel_task'; context: { taskId: ID; expectedVersion: number };
      } } }
    )[] } }
  ];
};

export type LocalTelegramPreview = {
  taskId: ID;
  customerId: ID;
  expectedVersion: number;
  message: string;
  buttons: { label: string; actionName: 'resume_task' | 'cancel_task'; sourceComponentId: ID }[];
  a2uiMessages: CustomerTaskSurfaceWire['messages'];
  productCards?: TelegramProductCard[];
  shoppingA2uiMessages?: ShoppingA2UIMessages;
};

export type TelegramFeedbackActionName = 'feedback_more_like_this' | 'feedback_not_for_me' | 'feedback_clear' | 'show_updated_picks';
export type ShoppingActionName = 'explain_product' | 'choose_product' | 'more_options' | TelegramFeedbackActionName | 'pause_recommendations' | 'request_fresh_recommendations';
export type TelegramProductCard = {
  productId: ID;
  productName: string;
  priceCents: number;
  rationale: string;
  imageUrl: string;
  imageAlt: string;
  feedbackRevision?: number;
  feedbackValue?: RecommendationFeedbackValue | null;
  keyboardRows?: ShoppingActionName[][];
  buttons: { label: string; actionName: ShoppingActionName; sourceComponentId: ID }[];
};

export type ShoppingA2UIMessages = [CustomerTaskSurfaceWire['messages'][0], {
  version: 'v0.9.1';
  updateComponents: { surfaceId: ID; components: (
    Exclude<CustomerTaskSurfaceWire['messages'][1]['updateComponents']['components'][number], { component: 'Button' }> |
    { id: ID; component: 'Button'; child: ID; action: { event: {
      name: ShoppingActionName; context: { taskId: ID; expectedVersion: number; productId: ID; expectedFeedbackRevision?: number };
    } } }
  )[] };
}];

export type OpenAIReasoningResult = {
  summary: string;
  topProductId: ID;
  message: string;
  candidateRationales: { productId: ID; priceCents: number; rationale: string }[];
  metadata: { model: string; responseId: string; inputTokens: number; outputTokens: number };
};

export type CustomerTaskReasoning = {
  id: ID;
  taskId: ID;
  customerId: ID;
  taskVersion: number;
  status: 'generating' | 'ready' | 'failed' | 'unknown';
  result?: OpenAIReasoningResult;
  errorCode?: string;
  createdAt: string;
  updatedAt: string;
};

export type CustomerContextInput = {
  name: string;
  beauty?: Pick<BeautyPreferences, 'routineInterests' | 'productPreferences'>;
  preferredStyles: string[];
  preferredColors: string[];
  size: string;
  budgetCents: number;
  notes: string;
  consented: boolean;
  messagePreference?: 'proactive' | 'transactional' | 'none';
  idempotencyKey: string;
};

export type MerchantOrderFact = {
  id: ID; customerId: ID; externalOrderId: string; productId: ID; productName: string;
  quantity: number; paidTotalCents: number; currency: 'USD'; source: 'merchant_reported'; occurredAt: string; receivedAt: string;
};
export type ZapierOrderEventReceipt = {
  id: ID; eventId: string; externalOrderId: string; customerId: ID;
  status: 'recorded' | 'duplicate_order' | 'conflict';
  reason: 'ORDER_SCOPE_CHANGED' | 'EVENT_TIME_IN_FUTURE' | null;
  purchaseFactId: ID | null; notificationIds: ID[]; occurredAt: string; receivedAt: string;
};
export type MerchantOrderNotification = {
  id: ID; customerId: ID; purchaseFactId: ID; workflowId: 'purchase_confirmation' | 'personalized_followup' | 'shipment_delay_update';
  sourceDelayId?: ID | null;
  state: WorkflowJobState; step: WorkflowJobStep; version: number; attempt: number; reasonCode: string | null;
  taskId: ID | null; taskVersion: number | null; reasoningReceiptId: ID | null; deliveryReceiptId: ID | null;
  createdAt: string; updatedAt: string;
};
export type MerchantShipmentDelay = {
  id: ID; customerId: ID; purchaseFactId: ID; externalOrderId: string; productName: string;
  occurredAt: string; receivedAt: string; expiresAt: string; notificationId: ID;
};
export type ZapierShipmentDelayEventReceipt = {
  id: ID; eventId: string; externalOrderId: string; customerId: ID; purchaseFactId: ID;
  status: 'recorded' | 'duplicate_delay' | 'conflict';
  reason: 'DELAY_SCOPE_CHANGED' | 'EVENT_TIME_IN_FUTURE' | 'DELAY_BEFORE_PURCHASE' | null;
  delayId: ID | null; notificationId: ID | null; occurredAt: string; receivedAt: string; expiresAt: string | null;
};
export type ZapierShipmentDelaySource = {
  enabled: boolean; configured: boolean; endpoint: string;
  delays: MerchantShipmentDelay[]; receipts: ZapierShipmentDelayEventReceipt[];
};
export type ZapierOrderSource = {
  customerId: ID; enabled: boolean; configured: boolean; endpoint: string;
  purchases: MerchantOrderFact[]; receipts: ZapierOrderEventReceipt[]; notifications: MerchantOrderNotification[];
  shipmentDelays?: ZapierShipmentDelaySource;
};

export type CustomerContextView = {
  customer: Customer;
  notes: string;
  revision: number;
  feedbackRevision: number;
  updatedAt: string;
  source: string;
  messagePreference: 'proactive' | 'transactional' | 'none';
  purchaseHistory: { orderId: ID; productId: ID; productName: string; totalCents: number; purchasedAt: string; source?: 'ambassadors_checkout' | 'merchant_reported'; externalOrderId?: string; quantity?: number; currency?: 'USD' }[];
  recommendations: {
    product: Product;
    score: number;
    reason: string;
    factors: { style: number; color: number; budget: number; sale: number; stock: number; feedback: number };
  }[];
};

export type RecommendationFeedbackValue = 'more_like_this' | 'not_for_me';
export type CustomerRecommendationPreview = {
  customerId: ID; checkedAt: string; profileRevision: number; brainRevision: number | null; feedbackRevision: number;
  preferences: {
    styles: { values: string[]; source: 'profile' | 'customer_confirmed' };
    colors: { values: string[]; source: 'profile' | 'customer_confirmed' };
  };
  recommendations: CustomerContextView['recommendations'];
};
export type RecommendationFeedbackWorkspace = {
  customerId: ID; revision: number;
  feedback: { productId: ID; productName: string; value: RecommendationFeedbackValue; updatedAt: string }[];
};

export type TelegramRecommendationRequestDisposition = {
  id: ID; commandId: ID; customerId: ID; actorId: 'manager_demo';
  originalReasonCode: string | null; originalStep: WorkflowJobStep; originalVersion: number; createdAt: string;
};
export type TelegramFeedbackRefreshCommand = {
  id: ID; customerId: ID; sourceTaskId: ID; sourceProductId: ID; sourceReceiptId: ID;
  feedbackRevision: number; brainRevision: number;
  state: WorkflowJobState; step: WorkflowJobStep; version: number;
  reasonCode: string | null; taskId: ID | null; taskVersion: number | null;
  reasoningReceiptId: ID | null; deliveryReceiptId: ID | null;
  createdAt: string; updatedAt: string;
  origin?: 'feedback_refresh' | 'fresh_request'; expiresAt?: string;
  disposition?: TelegramRecommendationRequestDisposition | null;
};
export type TelegramFeedbackRefreshList = { customerId: ID; commands: TelegramFeedbackRefreshCommand[] };
export type TelegramFeedbackRefreshRelease = {
  command: TelegramFeedbackRefreshCommand; disposition: TelegramRecommendationRequestDisposition;
};

export type CustomerExperienceReason = 'CONSENT_REQUIRED' | 'PROMOTIONS_DISABLED' | 'CONTACT_UNAVAILABLE' | 'CONTACT_CHANGED'
  | 'STALE_RECOMMENDATION' | 'TRANSPORT_DISABLED' | 'REQUEST_EXPIRED' | 'PROVIDER_OUTCOME_UNKNOWN'
  | 'REASONING_FAILED' | 'DELIVERY_FAILED' | 'NO_RECOMMENDATIONS' | 'INTERNAL_ERROR';
export type CustomerExperience = {
  id: ID; customerId: ID; customerName: string;
  state: WorkflowJobState; step: WorkflowJobStep; version: number; attempt: number;
  reasonCode: CustomerExperienceReason | null; effectiveOutcome: 'accepted' | 'failed' | null;
  taskId: ID | null; taskVersion: number | null; reasoningReceiptId: ID | null; deliveryReceiptId: ID | null;
  createdAt: string; updatedAt: string; expiresAt: string;
};
export type CustomerExperienceList = { customerId: ID | null; commands: CustomerExperience[]; total: number; limit: 50 };

export type QueuedCampaignReceipt = {
  id: ID; name: string; createdAt: string;
  recipients: Array<{ customerId: ID; commandId: ID }>;
};
export type QueuedCampaignSnapshot = { receipt: QueuedCampaignReceipt; members: CustomerExperience[] };
export type QueuedCampaignDetail = QueuedCampaignSnapshot & { asOf: string };
export type QueuedCampaignList = { asOf: string; campaigns: QueuedCampaignSnapshot[]; total: number; limit: 20 };

export type PortalOrderResult = {
  order: OrderAttempt;
  workflowJobs?: WorkflowJob[];
  confirmation?: { status: 'accepted' | 'skipped' | 'failed'; reason?: string; receiptId?: ID };
  outreach?: { status: 'accepted' | 'skipped' | 'failed'; reason?: string; receipt?: LocalTelegramReceipt };
};

export type WorkflowJobState = 'queued' | 'running' | 'accepted' | 'skipped' | 'failed' | 'needs_attention' | 'cancelled';
export type WorkflowJobStep = 'queued' | 'preparing' | 'reasoning' | 'delivery' | 'done';
export type WorkflowJob = {
  id: ID;
  workflowId: WorkflowId | 'shipment_recovery_offer' | 'shipment_delay_update';
  customerId: ID;
  orderId: ID;
  sourceReceiptId: ID;
  sourceRunId: ID;
  ruleRevision: number;
  sourceOfferId?: ID;
  sourceOfferVersion?: number;
  sourceCaseId?: ID;
  sourceReportVersion?: number;
  state: WorkflowJobState;
  step: WorkflowJobStep;
  version: number;
  attempt: number;
  taskId?: ID;
  deliveryReceiptId?: ID;
  reasonCode?: string;
  reason?: string;
  canRetry: boolean;
  canCancel: boolean;
  createdAt: string;
  updatedAt: string;
};
export type WorkflowJobEvent = {
  id: ID;
  type: 'queued' | 'claimed' | 'checkpoint' | 'accepted' | 'skipped' | 'failed' | 'needs_attention' | 'retried' | 'cancelled' | 'lease_expired';
  step: WorkflowJobStep;
  timestamp: string;
  summary: string;
};
export type WorkflowJobList = { jobs: WorkflowJob[] };
export type WorkflowJobDetail = { job: WorkflowJob; events: WorkflowJobEvent[] };

export type WorkflowId = 'purchase_confirmation' | 'personalized_followup';
export type WorkflowDefinition = {
  id: WorkflowId;
  name: string;
  description: string;
  trigger: 'purchase_completed';
  enabled: boolean;
  revision: number;
  contactPolicy: 'transactional_or_proactive' | 'proactive_only';
  updatedAt: string;
};
export type WorkflowProposal = {
  id: string;
  workflowId: WorkflowId;
  title: string;
  rationale: string;
  expectedRevision: number;
  enabled: boolean;
  evidence: { label: string; count: number }[];
};
export type WorkflowProposalDecision = {
  id: ID;
  proposalId: string;
  workflowId: WorkflowId;
  expectedRevision: number;
  decision: 'kept_paused';
  actorId: 'manager_demo';
  scope: 'organization';
  createdAt: string;
  evidence: { asOf: string; periodHours: 24; completedPurchases: number; permittingCustomers: number };
};
export type WorkflowProposalDecisions = { asOf: string; matching: WorkflowProposalDecision[]; history: WorkflowProposalDecision[] };
export type WorkflowProposalActivation = {
  id: ID;
  proposalId: string;
  workflowId: WorkflowId;
  expectedRevision: number;
  action: 'activated';
  actorId: 'manager_demo';
  scope: 'organization';
  createdAt: string;
  before: { enabled: false; revision: number };
  after: { enabled: true; revision: number };
  evidence: { asOf: string; periodHours: 24; completedPurchases: number; permittingCustomers: number };
};
export type WorkflowProposalActivationCommand = {
  id: ID;
  proposalId: string;
  workflowId: WorkflowId;
  expectedRevision: number;
  idempotencyKey: string;
  actorId: 'manager_demo';
  scope: 'organization';
  createdAt: string;
} & ({ status: 'activated'; reasonCode: null; activation: WorkflowProposalActivation }
  | { status: 'not_applied'; reasonCode: 'RULE_CHANGED' | 'KEPT_PAUSED' | 'INSUFFICIENT_EVIDENCE'; activation: null });
export type WorkflowProposalActivations = { asOf: string; matching: WorkflowProposalActivation[]; history: WorkflowProposalActivation[] };
export type WorkflowWorkspace = {
  workflows: WorkflowDefinition[];
  signals: {
    periodHours: number;
    completedPurchases: number;
    proactiveCustomers: number;
    transactionalCustomers: number;
    optedOutCustomers: number;
    confirmationsAccepted: number;
    followupsAccepted: number;
    failedDeliveries: number;
  };
  proposals: WorkflowProposal[];
  proposalDecisions?: WorkflowProposalDecisions;
  proposalActivations?: WorkflowProposalActivations;
};
export type WorkflowRunResult = {
  workflowId: 'promotion_recommendations';
  customerId: ID;
  taskId?: ID;
  status: 'accepted' | 'skipped' | 'failed';
  receiptId?: ID;
  reason?: string;
};
export type ShipmentRecoveryPreview = {
  customerId: ID;
  customerName: string;
  state: 'proposed' | 'needs_purchase';
  scenario: 'shipment_delay';
  order?: { orderId: ID; productId: ID; productName: string; totalCents: number; purchasedAt: string; color: string };
  message: string;
  matches: { product: Product; reason: string; score: number; suggestedDiscountPercent: number; suggestedPriceCents: number }[];
  requiresManagerApproval: true;
};

export type RecoveryOfferStatus = 'proposed' | 'approved' | 'rejected' | 'revoked' | 'redeemed';
export type RecoveryOffer = {
  id: ID;
  caseId: ID;
  customerId: ID;
  product: Product;
  catalogPriceCents: number;
  priceCents: number;
  discountPercent: 10;
  qty: 1;
  status: RecoveryOfferStatus;
  version: number;
  expiresAt: string;
  proposedBy: ID;
  approvedBy?: ID;
  reviewNotes?: string;
  notificationJobId?: ID;
  redemption?: { orderId: ID; receiptId: ID; totalCents: number };
  createdAt: string;
  updatedAt: string;
};
export type RecoveryCase = {
  id: ID;
  customerId: ID;
  customerName: string;
  version: number;
  state: 'reported' | RecoveryOfferStatus;
  order: { orderId: ID; receiptId: ID; runId: ID; productId: ID; productName: string; totalCents: number; color: string; purchasedAt: string };
  delayEvidence: string;
  reportedBy: ID;
  offer?: RecoveryOffer;
  createdAt: string;
  updatedAt: string;
};
export type RecoveryCaseDetail = { recoveryCase: RecoveryCase; matches: ShipmentRecoveryPreview['matches'] };
export type RecoveryCaseList = { cases: RecoveryCase[] };
export type CustomerRecoveryOffer = Omit<RecoveryOffer, 'proposedBy' | 'approvedBy' | 'reviewNotes'> & {
  originalOrderId: ID;
  originalProductName: string;
  canPurchase: boolean;
  blockedReason?: string;
};
export type PortalRecoveryOffers = { customerId: ID; offers: CustomerRecoveryOffer[] };

export type CustomerReply = {
  id: ID;
  customerId: ID;
  customerName: string;
  text: string;
  source: { kind: 'recommendation' | 'product_card' | 'order_confirmation' | 'recovery_offer' | 'operator_reply' | 'merchant_order_confirmation' | 'shipment_delay_update' | 'merchant_shipment_delay_update'; id: ID; referenceId: ID | null };
  status: 'open' | 'reviewed' | 'resolved';
  version: number;
  receivedAt: string;
  reviewNotes: string | null;
  reviewedBy: ID | null;
  reviewedAt: string | null;
};
export type CustomerReplyList = { replies: CustomerReply[] };

export type CustomerReplyResponse = {
  id: ID;
  replyId: ID;
  customerId: ID;
  text: string;
  status: 'queued' | 'running' | 'accepted' | 'failed' | 'skipped' | 'needs_attention';
  createdBy: ID;
  createdAt: string;
  updatedAt: string;
  acceptedAt: string | null;
  reasonCode: string | null;
};
export type AutomationSourceKind = 'purchase_workflow' | 'telegram_refresh' | 'merchant_notification' | 'manual_experience';
export type AutomationReviewFilter = 'unreviewed' | 'reviewed' | 'all' | 'blocked_requests';
export type AutomationReviewPhase = 'preparing' | 'reasoning' | 'delivery';
export type AutomationReviewReceipt = {
  id: ID; sourceKind: AutomationSourceKind; sourceId: ID; sourceVersion: number; customerId: ID;
  reviewPhase: AutomationReviewPhase; reviewVersion: 1; notes: string; reviewedBy: ID; reviewedAt: string;
};
export type AutomationReviewItem = {
  sourceKind: AutomationSourceKind; sourceId: ID; sourceVersion: number; customerId: ID; customerName: string;
  reviewPhase: AutomationReviewPhase; reviewHistory: AutomationReviewReceipt[];
  workflowId: WorkflowId | 'shipment_recovery_offer' | 'shipment_delay_update' | 'recommendation_refresh' | 'customer_experience';
  state: WorkflowJobState; effectiveOutcome: 'accepted' | 'failed' | null; step: WorkflowJobStep; attempt: number | null;
  reasonCode: string | null; taskId: ID | null; taskVersion: number | null;
  reasoningReceiptId: ID | null; deliveryReceiptId: ID | null; createdAt: string; updatedAt: string;
  freshRequest?: {
    expiresAt: string; disposition: TelegramRecommendationRequestDisposition | null;
    canRelease: boolean;
    releaseBlockedReason: 'MANAGER_REQUIRED' | 'OUTCOME_ACCEPTED' | 'NOT_UNCERTAIN' | 'LIVE_LEASE' | 'ALREADY_RELEASED' | null;
  } | null;
  review: {
    version: 0 | 1; status: 'unreviewed' | 'acknowledged'; receiptId: ID | null; notes: string | null;
    reviewedBy: ID | null; reviewedAt: string | null; canAcknowledge: boolean;
    blockedReason: 'MANAGER_REQUIRED' | 'OUTCOME_KNOWN' | 'ALREADY_ACKNOWLEDGED' | 'NOT_UNCERTAIN' | null;
  };
};
export type AutomationReviewList = {
  customerId: ID | null; filter: AutomationReviewFilter;
  counts: { needsReview: number; reviewedAttention: number; activity: number; blockedRequests?: number };
  total: number; limit: number; items: AutomationReviewItem[];
};

export type CustomerReplyContextPatch = Partial<Pick<Customer, 'preferredStyles' | 'preferredColors' | 'size' | 'budgetCents'> & { notes: string }>;
export type CustomerReplyContextReceipt = {
  id: ID; replyId: ID; replyVersion: number; customerId: ID;
  previousContextRevision: number; contextRevision: number;
  appliedFields: (keyof CustomerReplyContextPatch)[];
  previousValues: CustomerReplyContextPatch; patch: CustomerReplyContextPatch;
  appliedBy: ID; appliedAt: string;
};
export type CustomerReplyContextWorkspace = {
  replyId: ID; replyVersion: number; customerId: ID;
  current: Pick<Customer, 'preferredStyles' | 'preferredColors' | 'size' | 'budgetCents'> & { notes: string; revision: number };
  receipt: CustomerReplyContextReceipt | null; canApply: boolean;
  blockedReason: null | 'OPERATOR_REQUIRED' | 'ALREADY_APPLIED' | 'CONSENT_WITHDRAWN' | 'CONTACT_CHANGED' | 'FEATURE_DISABLED';
};

export type CustomerReplyResponseWorkspace = {
  replyId: ID;
  replyVersion: number;
  customerId: ID;
  canRespond: boolean;
  blockedReason: string | null;
  response: CustomerReplyResponse | null;
  review: {
    version: 0 | 1;
    status: 'unreviewed' | 'acknowledged';
    notes: string | null;
    reviewedBy: ID | null;
    reviewedAt: string | null;
    canAcknowledge: boolean;
    blockedReason: null | 'MANAGER_REQUIRED' | 'OUTCOME_KNOWN' | 'NOT_UNCERTAIN' | 'ALREADY_ACKNOWLEDGED';
  };
};

export type ZapierCustomerPreferencePatch = Partial<Pick<Customer, 'preferredStyles' | 'preferredColors' | 'size' | 'budgetCents'>> & { beauty?: Pick<BeautyPreferences, 'routineInterests' | 'productPreferences'> };
export type ZapierCatalogPatch = Partial<Pick<Product, 'priceCents' | 'isSale' | 'tags'>> & { beauty?: Omit<BeautyProductAttributes, 'launch'> };
export type ZapierCatalogRevision = { productId: ID; revision: number };
export type ZapierCatalogUpdateReceipt = {
  id: ID; eventId: string; productId: ID;
  status: 'applied' | 'ignored_stale' | 'conflict';
  reason: null | 'SOURCE_EVENT_NOT_NEWER' | 'REVISION_MISMATCH' | 'EVENT_TIME_IN_FUTURE' | 'CATALOG_DRIFT';
  expectedRevision: number; revision: number;
  appliedFields: (keyof ZapierCatalogPatch)[];
  occurredAt: string; receivedAt: string; appliedAt: string | null;
};
export type ZapierCatalogSource = {
  enabled: boolean; configured: boolean; endpoint: string; revisionEndpointTemplate: string;
  products: { product: Product; revision: number; lastSourceAt: string | null }[];
  total: number; limit: 200; receipts: ZapierCatalogUpdateReceipt[];
};
export type StockLocation = 'ONLINE' | 'SF-STORE';
export type ZapierStockRevision = { productId: ID; locationId: StockLocation; revision: number; quantity: number };
export type ZapierStockAdjustmentReceipt = {
  id: ID; eventId: string; productId: ID; locationId: StockLocation;
  status: 'applied' | 'conflict';
  reason: null | 'REVISION_MISMATCH' | 'EVENT_TIME_IN_FUTURE' | 'INSUFFICIENT_STOCK' | 'QUANTITY_LIMIT';
  adjustment: number; expectedRevision: number; revision: number;
  quantityBefore: number; quantityAfter: number;
  occurredAt: string; receivedAt: string; appliedAt: string | null;
};
export type ZapierStockSource = {
  enabled: boolean; configured: boolean; endpoint: string; revisionEndpointTemplate: string;
  rows: (ZapierStockRevision & { productName: string; lastSourceAt: string | null })[];
  total: number; limit: 400; receipts: ZapierStockAdjustmentReceipt[];
};
export type ZapierCustomerRevision = { customerId: ID; revision: number };
export type ZapierCustomerUpdateReceipt = {
  id: ID;
  eventId: string;
  customerId: ID;
  status: 'applied' | 'ignored_stale' | 'conflict';
  reason: null | 'SOURCE_EVENT_NOT_NEWER' | 'REVISION_MISMATCH' | 'CONTEXT_CHANGED_AFTER_EVENT' | 'EVENT_TIME_IN_FUTURE';
  expectedRevision: number;
  revision: number;
  appliedFields: (keyof ZapierCustomerPreferencePatch)[];
  occurredAt: string;
  receivedAt: string;
  appliedAt: string | null;
};
export type ZapierCustomerSource = {
  enabled: boolean;
  configured: boolean;
  endpoint: string;
  revisionEndpoint: string;
  customerId: ID;
  revision: number;
  receipts: ZapierCustomerUpdateReceipt[];
};

export type RelationshipAttentionItem = {
  kind: 'incoming_reply' | 'operator_response' | 'recovery_offer' | 'fulfillment_case';
  id: ID;
  customerId: ID;
  customerName: string;
  referenceId: ID;
  replyStatus: CustomerReply['status'] | null;
  status: 'open' | 'reviewed' | 'needs_attention' | 'proposed' | 'pending' | 'in_progress';
  reasonCode: string | null;
  createdAt: string;
};
export type RelationshipOutcomes = {
  asOf: string;
  windowStart: string;
  periodHours: 24;
  sales: { completedOrders: number };
  marketing: { promotionsAccepted: number; followupsAccepted: number };
  support: { repliesReceived: number; repliesResolved: number; operatorRepliesAccepted: number; recoveryPurchasesCompleted: number };
  backlog: { unresolvedReplies: number; pendingResponses: number; responseAttention: number; acknowledgedResponseUncertainty: number; pendingRecoveryApprovals: number; fulfillmentCases: number };
  attention: RelationshipAttentionItem[];
};

export type WorkerQueueId = 'purchase_workflow' | 'customer_reply' | 'recommendation_refresh' | 'merchant_order' | 'manual_experience';
export type WorkerDispatchId = WorkerQueueId | 'purchase_transactional' | 'purchase_recommendation' | 'merchant_transactional' | 'merchant_recommendation';
export type WorkerHealth = {
  asOf: string;
  enabled: boolean;
  status: 'disabled' | 'unknown' | 'reporting' | 'stale';
  lastSeenAt: string | null;
  activeProcesses: number;
  heartbeatTtlSeconds: 45;
  lastDispatch: { queue: WorkerDispatchId; outcome: 'idle' | 'processed' | 'error'; errorCode: 'HTTP_ERROR' | 'TIMEOUT' | 'INVALID_RESPONSE' | 'TRANSPORT_ERROR' | null; observedAt: string } | null;
  selectedProcess?: {
    id: string;
    stopped: boolean;
    lastSeenAt: string;
    dispatchSequence: number;
    observationMode: 'legacy' | 'per_dispatch';
    observations: Array<{ queue: WorkerDispatchId; sequence: number; outcome: 'idle' | 'processed' | 'error'; errorCode: 'HTTP_ERROR' | 'TIMEOUT' | 'INVALID_RESPONSE' | 'TRANSPORT_ERROR' | null; observedAt: string }> | null;
  } | null;
  queues: Array<{ id: WorkerQueueId; enabled: boolean; queued: number; running: number; expiredLeases: number; needsAttention: number; oldestQueuedAt: string | null }>;
};

export type StockIngressDiagnostic = {
  id: ID;
  receivedAt: string;
  capability: 'stock_adjustments';
  stage: 'validation';
  reason: 'INVALID_INPUT';
  httpStatus: 400;
};
export type StockIngressDiagnostics = { asOf: string; limit: 20; entries: StockIngressDiagnostic[] };

export type { RelationshipObjectiveState, RelationshipObjective, RelationshipCareProposal, RelationshipBrain, RelationshipObjectiveWorkspace, RelationshipObjectiveReceipt, RelationshipObjectiveMutation, RelationshipObjectiveCommand } from './relationship-agent';

export type { RelationshipPlannerMode, RelationshipPlanEvidence, RelationshipPlan, RelationshipPlanningAttempt, RelationshipPlanner } from './relationship-agent';

export type { KnowledgeScope, KnowledgeSourceInput, KnowledgeSource, KnowledgeRevisionSummary, KnowledgeRevision, KnowledgeHeadSummary, KnowledgeListWorkspace, KnowledgeDetailWorkspace, ProposeKnowledgeInput, CorrectKnowledgeInput, ReviewKnowledgeInput, RetractKnowledgeInput, KnowledgeReceipt, KnowledgeMutation, KnowledgeSourceCatalog, RelationshipRetrievalItem, RelationshipRetrieval } from './knowledge';

export type { RecoveryDraftPreview, RecoveryDraftGrant, RelationshipExecutionReceipt, RelationshipExecution, RelationshipExecutionWorkspace } from './relationship-execution';

export type { CampaignBatchState, CampaignRecipientState, CampaignBatchReceipt, CampaignBatchDetail, CampaignBatchRecipient, CampaignBatchList, CampaignBatchRecipientPage, CampaignBatchActionReceipt } from './campaign-batches';
export type { CaseWorkSeverity, CaseWorkAction, CaseWorkStaffRole, CaseWorkStaff, CaseWorkAuditEntry, CaseWorkWorkspace, CaseWorkMutationReceipt, CaseWorkMutation, CaseWorkClaimInput, CaseWorkHandoffInput, CaseWorkNoteInput, CaseWorkTriageInput } from './case-work';
export type { RunSummary, RunEventPage } from './run-history';
