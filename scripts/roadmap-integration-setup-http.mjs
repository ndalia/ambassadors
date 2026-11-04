/** Read-only configuration proof inside the caller-owned disposable rehearsal. */
export async function verifyIntegrationSetupHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql }) {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const path = origin + '/api/v1/integrations/setup';
  const expectedIds = ['catalog_updates', 'customer_updates', 'order_events', 'shipment_delays', 'stock_adjustments'];
  const fingerprint = () => sql(`select jsonb_build_object(
    'events',(select count(*) from public.agent_events),
    'orders',(select count(*) from public.orders),
    'receipts',(select count(*) from public.action_receipts),
    'mutations',(select count(*) from public.mutation_receipts),
    'sms',(select count(*) from ambassadors_sms_private.outbox)
  );`);
  const before = fingerprint();
  const read = async headers => {
    const result = await jsonRequest(path, { headers });
    check(result.response.status === 200, 'Integration setup staff read failed.');
    check(result.response.headers.get('cache-control')?.includes('no-store'), 'Integration setup configuration was cacheable.');
    const value = dataOf(result, 'integration setup');
    check(Number.isFinite(Date.parse(value.asOf)) && value.workspaceMode === 'local_demo', 'Integration setup lost its server timestamp or local scope.');
    check(value.zapier.transport === 'local_only' && value.zapier.providerConnection === 'not_checked'
      && value.zapier.capabilities.length === 5
      && JSON.stringify(value.zapier.capabilities.map(item => item.id).sort()) === JSON.stringify(expectedIds),
    'Integration setup did not return exactly the five local-only capabilities.');
    for (const capability of value.zapier.capabilities) {
      check(capability.state === (capability.id === 'order_events' ? 'server_configured' : 'disabled'), 'Integration setup misreported the controlled fixture configuration.');
    }
    check(value.sms.state === 'disabled' && value.sms.purpose === 'demo_notification'
      && value.sms.providerCapability === 'not_checked' && value.sms.senderRegistration === 'not_checked'
      && value.sms.deliveryEvidence === 'not_checked', 'Integration setup inferred live SMS authority or delivery.');
    const serialized = JSON.stringify(value);
    check(!/TWILIO_|AMBASSADORS_|authorization|token|fingerprint|digest|provider_sid|\+[1-9][0-9]{7,14}/i.test(serialized), 'Integration setup exposed private configuration or execution data.');
    return value;
  };
  const operator = await read(staffHeaders);
  check(operator.zapier.capabilities.every(item => !Object.hasOwn(item, 'endpointTemplate')), 'Operator setup returned Manager endpoint templates.');
  const manager = await read(managerHeaders);
  check(manager.zapier.capabilities.every(item => typeof item.endpointTemplate === 'string'
    && /^\/api\/integrations\/zapier\/[a-z-]+$/.test(item.endpointTemplate)), 'Manager setup returned an invalid endpoint template.');
  await read(staffHeaders);
  const denied = await jsonRequest(path, { headers: customerHeaders });
  check(denied.response.status === 403 && denied.body?.ok === false && denied.body?.error?.code === 'UNAUTHORIZED', 'A customer read staff integration configuration.');
  check(fingerprint() === before, 'Integration configuration reads changed persisted workflow or commerce state.');
  return { status: 'PASS_INTEGRATION_SETUP_HTTP', staffRead: true, managerOnlyEndpointTemplates: true,
    exactCapabilities: true, configurationOnly: true, providerCapabilityNotChecked: true,
    smsDisabled: true, customerStatus: denied.response.status, refreshReadOnly: true,
    credentialsRedacted: true, persistedStateUnchanged: true };
}
