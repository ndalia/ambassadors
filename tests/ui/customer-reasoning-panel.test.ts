import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CustomerReasoningPanel } from '../../src/components/CustomerReasoningPanel';
import type { CustomerTaskReasoning } from '../../src/contracts';

const props = { products: [], busy: false, disabled: false, error: null, onGenerate: vi.fn() };

it('renders the actual AI summary, message and generation metadata without interpreting message HTML', () => {
  const reasoning: CustomerTaskReasoning = {
    id: 'reasoning-1', taskId: 'task-1', customerId: 'maya', taskVersion: 2, status: 'ready',
    createdAt: '2026-10-28T20:00:00.000Z', updatedAt: '2026-10-28T20:00:01.000Z',
    result: { summary: 'Maya prefers neutral wide-leg styles.', topProductId: 'denim-wide-01', message: '<script>hello</script>',
      candidateRationales: [{ productId: 'denim-wide-01', priceCents: 8900, rationale: 'Matches her style and budget.' }],
      metadata: { model: 'server-selected-model', responseId: 'resp_verified_001', inputTokens: 120, outputTokens: 80 } },
  };
  const html = renderToStaticMarkup(createElement(CustomerReasoningPanel, { ...props, reasoning }));
  expect(html).toContain(reasoning.result!.summary);
  expect(html).toContain('resp_verified_001');
  expect(html).toContain('server-selected-model');
  expect(html).toContain('&lt;script&gt;hello&lt;/script&gt;');
  expect(html).not.toContain('<script>');
  expect(props.onGenerate).not.toHaveBeenCalled();
});

it('shows pending or failed analysis without inventing generated content', () => {
  const pending = renderToStaticMarkup(createElement(CustomerReasoningPanel, { ...props, busy: true }));
  expect(pending).toContain('Generating AI analysis');
  expect(pending).toContain('disabled');
  const failed = renderToStaticMarkup(createElement(CustomerReasoningPanel, { ...props, reasoning: {
    id: 'reasoning-1', taskId: 'task-1', customerId: 'maya', taskVersion: 2, status: 'failed', errorCode: 'PROVIDER_FAILED', createdAt: '2026-10-28T20:00:00.000Z', updatedAt: '2026-10-28T20:00:01.000Z',
  } }));
  expect(failed).toContain('PROVIDER_FAILED');
  expect(failed).not.toContain('PERSONALIZED MESSAGE');
});
