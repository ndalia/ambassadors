import type { RecoveryCase, SkincareOverview } from '@/contracts';

export function summarizeAnalytics(overview: SkincareOverview, recoveryCases: RecoveryCase[]) {
  const { receipts, completedOrders, revenueCents } = overview.outcomes;
  const linked = receipts.filter(receipt => receipt.offer);
  const receiptIds = new Set(receipts.map(receipt => receipt.id));
  const redemptions = new Map(recoveryCases.flatMap(item => {
    const redemption = item.offer?.redemption;
    return redemption && receiptIds.has(redemption.receiptId) ? [[redemption.receiptId, redemption] as const] : [];
  }));
  const end = new Date(overview.asOf);
  end.setUTCHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(end);
    day.setUTCDate(day.getUTCDate() - 6 + index);
    return { date: day.toISOString().slice(0, 10), revenueCents: 0, orders: 0 };
  });
  for (const receipt of receipts) {
    const day = days.find(item => item.date === receipt.completedAt.slice(0, 10));
    if (day) { day.revenueCents += receipt.totalCents; day.orders += 1; }
  }
  return {
    linkedRevenueCents: linked.reduce((sum, receipt) => sum + receipt.totalCents, 0),
    linkedOrders: linked.length,
    otherRevenueCents: receipts.filter(receipt => !receipt.offer).reduce((sum, receipt) => sum + receipt.totalCents, 0),
    averageOrderCents: completedOrders ? revenueCents / completedOrders : null,
    recoveryRevenueCents: [...redemptions.values()].reduce((sum, redemption) => sum + redemption.totalCents, 0),
    recoveryOrders: redemptions.size,
    days,
  };
}
