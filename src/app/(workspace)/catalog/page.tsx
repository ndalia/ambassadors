import { PageTitle } from '@/components/PageTitle';
import { MerchantCatalogWorkspace } from '@/components/MerchantCatalogWorkspace';
import { MerchantStockWorkspace } from '@/components/MerchantStockWorkspace';

export default function CatalogPage() {
  return <><PageTitle eyebrow="CATALOG" title="Keep every recommendation current." description="Review current prices, product tags, and available stock alongside updates from your store." /><MerchantCatalogWorkspace /><MerchantStockWorkspace /></>;
}
