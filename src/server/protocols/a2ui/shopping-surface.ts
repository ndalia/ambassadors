import { z } from 'zod';
import { idempotencyKey } from '../../validation';
import { AppError } from '../../errors';
import { A2UI_CATALOG, A2UI_VERSION } from './task-surface';

const taskIdSchema = z.uuid();
const productIdSchema = z.string().min(1).max(128);
const actionName = z.enum(['explain_product', 'choose_product', 'more_options', 'feedback_more_like_this', 'feedback_not_for_me', 'feedback_clear', 'show_updated_picks']);
const surfaceActionName = z.enum([...actionName.options, 'pause_recommendations', 'request_fresh_recommendations']);
const contextSchema = z.object({ taskId: taskIdSchema, expectedVersion: z.number().int().nonnegative().max(2_147_483_647), productId: productIdSchema, expectedFeedbackRevision: z.number().int().nonnegative().max(2_147_483_647).optional() }).strict();
const eventSchema = z.object({ name: surfaceActionName, context: contextSchema }).strict();
const componentSchema = z.discriminatedUnion('component', [
  z.object({ id: z.string().min(1).max(120), component: z.literal('Text'), text: z.string().max(2000) }).strict(),
  z.object({ id: z.string().min(1).max(120), component: z.literal('Column'), children: z.array(z.string().min(1).max(120)).max(28) }).strict(),
  z.object({ id: z.string().min(1).max(120), component: z.literal('Button'), child: z.string().min(1).max(120),
    action: z.object({ event: eventSchema }).strict() }).strict(),
]);
const messagesSchema = z.tuple([
  z.object({ version: z.literal(A2UI_VERSION), createSurface: z.object({ surfaceId: z.string().min(1).max(120),
    catalogId: z.literal(A2UI_CATALOG), sendDataModel: z.literal(false) }).strict() }).strict(),
  z.object({ version: z.literal(A2UI_VERSION), updateComponents: z.object({ surfaceId: z.string().min(1).max(120),
    components: z.array(componentSchema).min(1).max(48) }).strict() }).strict(),
]);
const actionInputSchema = z.object({ idempotencyKey, message: z.object({ version: z.literal(A2UI_VERSION), action: z.object({
  name: actionName, surfaceId: z.string().min(1).max(120), sourceComponentId: z.string().min(1).max(120),
  timestamp: z.iso.datetime({ offset: true }), context: contextSchema,
}).strict() }).strict() }).strict();

export type ShoppingActionName = z.infer<typeof actionName>;
export type ShoppingProduct = { productId: string; productName: string; priceCents: number; rationale: string };
export type ShoppingSurfaceInput = { taskId: string; expectedVersion: number; message: string; products: ShoppingProduct[]; hasMore: boolean; feedbackRevision?: number; pauseRecommendations?: boolean; freshRecommendations?: boolean };
export type ShoppingSurfaceWire = z.infer<typeof messagesSchema>;
export type ShoppingActionInput = z.infer<typeof actionInputSchema>;

type SurfaceActionName = z.infer<typeof surfaceActionName>;
function productButtonId(action: Exclude<SurfaceActionName, 'more_options'>, index: number): string {
  const prefixes = { explain_product: 'explain', choose_product: 'choose', feedback_more_like_this: 'feedback-more', feedback_not_for_me: 'feedback-not', feedback_clear: 'feedback-clear', show_updated_picks: 'feedback-refresh', pause_recommendations: 'pause-recommendations', request_fresh_recommendations: 'fresh-recommendations' };
  return `${prefixes[action]}-${index}`;
}

function labelFor(action: SurfaceActionName): string {
  if (action === 'explain_product') return 'Why this';
  if (action === 'choose_product') return 'Choose this';
  if (action === 'feedback_more_like_this') return 'More like this';
  if (action === 'feedback_not_for_me') return 'Not for me';
  if (action === 'feedback_clear') return 'Clear feedback';
  if (action === 'show_updated_picks') return 'Show updated picks';
  if (action === 'pause_recommendations') return 'Pause recommendations';
  if (action === 'request_fresh_recommendations') return 'Get fresh recommendations';
  return 'More options';
}

function button(action: SurfaceActionName, taskId: string, expectedVersion: number, productId: string, sourceComponentId: string, feedbackRevision?: number) {
  const labelId = `${sourceComponentId}-label`;
  return [
    { id: labelId, component: 'Text' as const, text: labelFor(action) },
    { id: sourceComponentId, component: 'Button' as const, child: labelId, action: { event: {
      name: action, context: { taskId, expectedVersion, productId, ...(action.startsWith('feedback_') || action === 'show_updated_picks' ? { expectedFeedbackRevision: feedbackRevision } : {}) },
    } } },
  ];
}

export function buildShoppingSurface(input: ShoppingSurfaceInput): ShoppingSurfaceWire {
  const parsedTask = taskIdSchema.safeParse(input.taskId);
  if (!parsedTask.success || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0
    || !input.message.trim() || Buffer.byteLength(input.message, 'utf8') > 4096
    || input.products.length < 1 || input.products.length > 3
    || (input.pauseRecommendations && input.hasMore && input.products.length === 1)
    || (input.hasMore && input.products.length !== 3)
    || (input.feedbackRevision !== undefined && (!Number.isSafeInteger(input.feedbackRevision) || input.feedbackRevision < 0 || input.feedbackRevision > 2_147_483_647))) {
    throw new AppError('INVALID_INPUT', 'The shopping A2UI surface is invalid.');
  }
  const productIds = new Set<string>();
  for (const product of input.products) {
    if (!productIdSchema.safeParse(product.productId).success || productIds.has(product.productId)
      || !product.productName.trim() || product.productName.length > 160
      || !Number.isSafeInteger(product.priceCents) || product.priceCents <= 0
      || !product.rationale.trim() || product.rationale.length > 500) {
      throw new AppError('INVALID_INPUT', 'A shopping card is invalid.');
    }
    productIds.add(product.productId);
  }

  const surfaceId = `shopping-${input.taskId}-v${input.expectedVersion}`;
  const components: z.infer<typeof componentSchema>[] = [
    { id: 'root', component: 'Column', children: ['intro'] },
    { id: 'intro', component: 'Text', text: input.message },
  ];
  const rootChildren = ['intro'];
  input.products.forEach((product, index) => {
    const nameId = `product-${index}-name`;
    const reasonId = `product-${index}-reason`;
    components.push({ id: nameId, component: 'Text', text: `${product.productName} — ${new Intl.NumberFormat('en-US', {
      style: 'currency', currency: 'USD',
    }).format(product.priceCents / 100)}` });
    components.push({ id: reasonId, component: 'Text', text: product.rationale });
    rootChildren.push(nameId, reasonId);
    const actions: Exclude<SurfaceActionName, 'more_options'>[] = ['explain_product', 'choose_product'];
    if (input.feedbackRevision !== undefined) actions.push('feedback_more_like_this', 'feedback_not_for_me', 'feedback_clear',
      input.freshRecommendations && index === 0 ? 'request_fresh_recommendations' : 'show_updated_picks');
    if (input.pauseRecommendations && index === 0) actions.push('pause_recommendations');
    for (const action of actions) {
      const id = productButtonId(action, index);
      components.push(...button(action, input.taskId, input.expectedVersion, product.productId, id, input.feedbackRevision));
      rootChildren.push(id);
    }
  });
  if (input.hasMore) {
    const anchor = input.products.at(-1)!;
    components.push(...button('more_options', input.taskId, input.expectedVersion, anchor.productId, 'more-options'));
    rootChildren.push('more-options');
  }
  components[0] = { id: 'root', component: 'Column', children: rootChildren };
  const result = messagesSchema.safeParse([
    { version: A2UI_VERSION, createSurface: { surfaceId, catalogId: A2UI_CATALOG, sendDataModel: false } },
    { version: A2UI_VERSION, updateComponents: { surfaceId, components } },
  ]);
  if (!result.success) throw new AppError('INTERNAL_ERROR', 'The shopping A2UI surface could not be built.');
  return result.data;
}

export function validateShoppingAction(value: unknown, current: Pick<ShoppingSurfaceInput, 'taskId' | 'expectedVersion' | 'products' | 'hasMore' | 'feedbackRevision'>): ShoppingActionInput {
  const parsed = actionInputSchema.safeParse(value);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Unsupported shopping A2UI action.');
  const action = parsed.data.message.action;
  const feedbackAction = action.name.startsWith('feedback_') || action.name === 'show_updated_picks';
  if (feedbackAction ? current.feedbackRevision === undefined || action.context.expectedFeedbackRevision !== current.feedbackRevision : action.context.expectedFeedbackRevision !== undefined) throw new AppError('INVALID_INPUT', 'The feedback revision does not match the card.');
  if (action.context.taskId !== current.taskId || action.context.expectedVersion !== current.expectedVersion
    || action.surfaceId !== `shopping-${current.taskId}-v${current.expectedVersion}`) {
    throw new AppError('CONFLICT', 'The shopping action is stale or targets another task.');
  }
  const index = current.products.findIndex(product => product.productId === action.context.productId);
  if (index < 0) throw new AppError('UNAUTHORIZED', 'The shopping action targets an unapproved product.');
  const expectedSource = action.name === 'more_options' ? 'more-options' : productButtonId(action.name, index);
  if (action.sourceComponentId !== expectedSource || (action.name === 'more_options'
    && (!current.hasMore || index !== current.products.length - 1))) {
    throw new AppError('INVALID_INPUT', 'The shopping action does not match its A2UI button.');
  }
  return parsed.data;
}
