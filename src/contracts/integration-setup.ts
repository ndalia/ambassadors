export type ZapierSetupCapabilityId = 'customer_updates' | 'order_events' | 'shipment_delays' | 'catalog_updates' | 'stock_adjustments';
export type ZapierSetupState = 'disabled' | 'server_configured' | 'local_constraints_incomplete' | 'hosted_unavailable';
export type IntegrationSetup = {
  asOf: string;
  workspaceMode: 'local_demo' | 'hosted' | 'unavailable';
  zapier: {
    transport: 'local_only';
    providerConnection: 'not_checked';
    capabilities: {
      id: ZapierSetupCapabilityId;
      state: ZapierSetupState;
      /** Relative template, included for Managers only. Never contains credentials. */
      endpointTemplate?: string;
    }[];
  };
  sms: {
    state: 'disabled' | 'configuration_incomplete' | 'server_configured';
    purpose: 'demo_notification';
    providerCapability: 'not_checked';
    senderRegistration: 'not_checked';
    deliveryEvidence: 'not_checked';
  };
};
