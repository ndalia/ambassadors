import type { CustomerContextView } from '../contracts';
import styles from './PurchaseHistoryRows.module.css';

export function PurchaseHistoryRows({ purchases, limit }: { purchases: CustomerContextView['purchaseHistory']; limit?: number }) {
  return <div className={styles.history}>{purchases.slice(0, limit ?? purchases.length).map((purchase) => <article className={styles.row} key={purchase.orderId}><div><strong>{purchase.productName}</strong><span>{purchase.source === 'merchant_reported' ? 'Merchant reported' : 'Ambassadors checkout'}{purchase.source === 'merchant_reported' && <> · external order {purchase.externalOrderId ?? 'unavailable'}{purchase.quantity !== undefined && <> · quantity {purchase.quantity}</>}</>}</span><small>{Number.isNaN(Date.parse(purchase.purchasedAt)) ? 'Time not reported' : new Date(purchase.purchasedAt).toLocaleString()}</small></div><div className={styles.amount}><strong>{new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(purchase.totalCents / 100)}</strong><small>{purchase.source === 'merchant_reported' ? 'USD · reported paid total' : 'USD · checkout total'}</small></div></article>)}</div>;
}
