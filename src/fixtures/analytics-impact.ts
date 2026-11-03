// Illustrative presentation history only. These records never enter commerce or messaging.
const prices = [2400, 3400, 3200, 2800, 1800, 2000, 1600, 1400];
export const sampleImpactDays = Array.from({ length: 30 }, (_, day) => {
  const date = new Date(Date.UTC(2026, 9, 4 + day)).toISOString().slice(0, 10);
  const sessions = 380 + day * 11 + (day % 4) * 23;
  const orders = Array.from({ length: 18 + day + day % 3 }, (_, index) => ({
    id: `sample-order-${day}-${index}`,
    totalCents: prices[(day + index) % prices.length],
    source: index % 10 < 6 ? 'personal_edit' as const : index % 10 < 8 ? 'recovery' as const : 'storefront' as const,
    returningCustomer: index % 3 === 0,
    fulfillment: index % 4 === 0 ? 'operator' as const : index % 5 === 0 ? 'playbook' as const : 'automatic' as const,
  }));
  return { date, sessions, offers: sessions - 90, productViews: Math.round(sessions * .42), checkoutStarts: orders.length + 8 + day % 5, orders };
});

export const sampleImpact = (() => {
  const orders = sampleImpactDays.flatMap(day => day.orders);
  const revenue = (items: typeof orders) => items.reduce((sum, order) => sum + order.totalCents, 0);
  const sessions = sampleImpactDays.reduce((sum, day) => sum + day.sessions, 0);
  const firstHalf = revenue(sampleImpactDays.slice(0, 15).flatMap(day => day.orders));
  const secondHalf = revenue(sampleImpactDays.slice(15).flatMap(day => day.orders));
  return {
    orders: orders.length, revenueCents: revenue(orders), sessions,
    revenueGrowth: (secondHalf - firstHalf) / firstHalf * 100,
    conversion: orders.length / sessions * 100,
    averageOrderCents: revenue(orders) / orders.length,
    returningOrderShare: orders.filter(order => order.returningCustomer).length / orders.length * 100,
    automaticOrders: orders.filter(order => order.fulfillment !== 'operator').length,
    playbookReuses: orders.filter(order => order.fulfillment === 'playbook').length,
    resolvedCases: orders.filter(order => order.fulfillment === 'operator').length,
    productViews: sampleImpactDays.reduce((sum, day) => sum + day.productViews, 0),
    checkoutStarts: sampleImpactDays.reduce((sum, day) => sum + day.checkoutStarts, 0),
    sources: (['personal_edit', 'recovery', 'storefront'] as const).map(source => ({ source, orders: orders.filter(order => order.source === source).length, revenueCents: revenue(orders.filter(order => order.source === source)) })),
    weeks: Array.from({ length: 5 }, (_, index) => {
      const days = sampleImpactDays.slice(index * 6, index * 6 + 6);
      return { label: `Days ${index * 6 + 1}–${index * 6 + 6}`, revenueCents: revenue(days.flatMap(day => day.orders)), orders: days.reduce((sum, day) => sum + day.orders.length, 0) };
    }),
  };
})();
