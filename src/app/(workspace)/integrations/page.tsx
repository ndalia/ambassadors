'use client';

import { IntegrationSetupPanel } from '@/components/IntegrationSetupPanel';
import { PageTitle } from '@/components/PageTitle';

export default function IntegrationsPage() {
  return <>
    <PageTitle eyebrow="INTEGRATIONS" title="Integrations" description="Check order integrations and SMS setup." />
    <IntegrationSetupPanel />
  </>;
}
