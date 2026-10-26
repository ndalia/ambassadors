export function getBudgetDisabledReason(priceCents: number, budgetCents: number, customerName: string): string | undefined {
  if (priceCents <= budgetCents) return undefined;
  return `This item costs $${(priceCents / 100).toFixed(2)}, above ${customerName}'s $${(budgetCents / 100).toFixed(0)} budget.`;
}
