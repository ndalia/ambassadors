'use client';

import { useDemoSession } from '@/components/DemoSessionProvider';
import { PageTitle } from '@/components/PageTitle';
import { MerchantCatalogWorkspace } from '@/components/MerchantCatalogWorkspace';
import { StockIngressDiagnosticsPanel } from '@/components/StockIngressDiagnosticsPanel';
import { MerchantStockWorkspace } from '@/components/MerchantStockWorkspace';

export default function CatalogPage() {
  const { authMode } = useDemoSession();
  return <><PageTitle eyebrow="CATALOG" title="Keep every recommendation current." description="Review current prices, product tags, and available stock." /><p><a className="inline-link" href="#stock-by-location">View stock by location →</a></p><MerchantCatalogWorkspace /><MerchantStockWorkspace />{authMode !== 'supabase' && <StockIngressDiagnosticsPanel />}</>;
}
