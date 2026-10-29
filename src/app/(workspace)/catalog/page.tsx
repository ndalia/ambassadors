import { PageTitle } from '@/components/PageTitle';
import { MerchantCatalogWorkspace } from '@/components/MerchantCatalogWorkspace';
import { StockIngressDiagnosticsPanel } from '@/components/StockIngressDiagnosticsPanel';
import { MerchantStockWorkspace } from '@/components/MerchantStockWorkspace';

export default function CatalogPage() {
  return <><PageTitle eyebrow="CATALOG" title="Keep every recommendation current." description="Review current prices, product tags, and available stock alongside updates from your store." /><p><a className="inline-link" href="#stock-by-location">View stock by location →</a></p><MerchantCatalogWorkspace /><MerchantStockWorkspace /><StockIngressDiagnosticsPanel /></>;
}
