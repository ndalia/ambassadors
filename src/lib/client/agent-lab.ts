import type { Customer, PersonalAgentRequest, Product } from '../../contracts';

/** Minimal public Agent Card fields this page reads. Unknown fields are ignored. */
export type AgentCardSummary = {
  name: string;
  description: string;
  version: string;
  interfaceUrl?: string;
  protocolVersion?: string;
  streaming?: boolean;
  securityScheme?: string;
  skills: { id: string; name: string; description: string }[];
};

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Reads the published Agent Card defensively; returns null when it is not a recognisable card. */
export function summarizeAgentCard(value: unknown): AgentCardSummary | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const card = value as Record<string, unknown>;
  const name = text(card.name);
  if (!name) return null;
  const interfaces = Array.isArray(card.supportedInterfaces) ? card.supportedInterfaces as Record<string, unknown>[] : [];
  const capabilities = card.capabilities && typeof card.capabilities === 'object' ? card.capabilities as Record<string, unknown> : {};
  const schemes = card.securitySchemes && typeof card.securitySchemes === 'object' ? Object.keys(card.securitySchemes as object) : [];
  const skills = (Array.isArray(card.skills) ? card.skills as Record<string, unknown>[] : [])
    .flatMap((skill) => text(skill.id) ? [{ id: skill.id as string, name: text(skill.name) ?? (skill.id as string), description: text(skill.description) ?? '' }] : []);
  return {
    name,
    description: text(card.description) ?? '',
    version: text(card.version) ?? 'unknown',
    interfaceUrl: text(interfaces[0]?.url),
    protocolVersion: text(interfaces[0]?.protocolVersion),
    streaming: typeof capabilities.streaming === 'boolean' ? capabilities.streaming : undefined,
    securityScheme: schemes[0],
    skills,
  };
}

/**
 * Builds the recommend_and_prepare_cart data part a personal agent would send.
 * Budget is clamped to the customer's own budget and styles to the customer's stated preferences,
 * mirroring the delegation limits the server enforces.
 */
export function buildAgentRequest(customer: Customer, budgetCents: number, styles: string[]): PersonalAgentRequest {
  const budget = Number.isFinite(budgetCents) ? Math.round(budgetCents) : 0;
  return {
    customerId: customer.id,
    budgetCents: Math.min(Math.max(budget, 0), customer.budgetCents),
    preferredStyles: styles.filter((style) => customer.preferredStyles.includes(style)),
    intent: 'recommend_and_prepare_cart',
    customerApprovalRequired: true,
  };
}

/** Browser-side preview of up to three proposals from the public catalog. Not an agent response. */
export function previewProposals(products: Product[], request: PersonalAgentRequest): { productId: string; name: string; priceCents: number; matched: string[] }[] {
  if (request.budgetCents <= 0) return [];
  return products
    .filter((product) => product.priceCents <= request.budgetCents)
    .map((product) => ({ product, matched: product.tags.filter((tag) => request.preferredStyles.includes(tag)) }))
    .filter((item) => item.matched.length > 0)
    .sort((left, right) => right.matched.length - left.matched.length || left.product.priceCents - right.product.priceCents)
    .slice(0, 3)
    .map(({ product, matched }) => ({ productId: product.id, name: product.name, priceCents: product.priceCents, matched }));
}
