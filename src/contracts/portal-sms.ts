/** Customer-owned pilot SMS controls. No unmasked phone, provider ID or message body leaves the server. */
export type SmsNotificationReceipt = {
  id: string;
  taskId: string;
  channel: 'sms';
  state: 'ready' | 'claimed' | 'sending' | 'retry' | 'accepted' | 'delivered' | 'failed'
    | 'suppressed' | 'unknown' | 'delivery_conflict';
};

export type CustomerSmsPreferences = {
  asOf: string;
  configuration: 'disabled' | 'configuration_incomplete' | 'server_configured';
  canGrant: boolean;
  contact: {
    id: string;
    maskedPhone: string;
    verifiedUntil: string;
    optedOut: boolean;
  } | null;
  consent: {
    id: string;
    contactId: string;
    expiresAt: string;
    revoked: boolean;
    used: boolean;
  } | null;
  latestReceipt: SmsNotificationReceipt | null;
};

export type GrantCustomerSmsConsentInput = {
  contactId: string;
  expiresInSeconds: number;
  idempotencyKey: string;
};

export type CustomerSmsConsentReceipt = {
  id: string;
  contactId: string;
  purpose: 'demo_notification';
  expiresAtMs: number;
};

export type RevokeCustomerSmsConsentInput = {
  consentId: string;
  idempotencyKey: string;
};

export type CustomerSmsRevocationReceipt = {
  id: string;
  revoked: true;
};

/** Additive fence for the existing owned-task admission endpoint; new UI always pins its reviewed grant. */
export type EnqueueCustomerSmsNotificationInput = {
  idempotencyKey: string;
  expectedConsentId?: string;
};
