// @vitest-environment happy-dom
import { act } from 'react';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RunEventTimeline } from '../../src/components/RunEventTimeline';
import type { AgentEvent } from '../../src/contracts';

const event: AgentEvent = {
  id: '22222222-2222-4222-8222-222222222222',
  runId: '11111111-1111-4111-8111-111111111111',
  type: 'tool_called',
  actor: 'brand_agent',
  summary: 'Loaded a bounded page.',
  timestamp: '2026-11-03T00:00:00.123456+00:00',
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { root.unmount(); host.remove(); });

it('shows loaded versus exact total and exposes a bounded load-more action', () => {
  const onLoadMore = vi.fn();
  const html = renderToStaticMarkup(createElement(RunEventTimeline, {
    title: 'Action history', runId: event.runId, events: [event], total: 3, nextCursor: 'next', onLoadMore,
  }));
  expect(html).toContain('1 of 3 events');
  expect(html).toContain('Load more events · 2 remaining');
  expect(html).toContain('Loaded a bounded page.');
  expect(html).not.toContain('Only 1 of 3 events could be loaded.');
  expect(onLoadMore).not.toHaveBeenCalled();
});

it('surfaces an incomplete result when the server has no continuation cursor', () => {
  const html = renderToStaticMarkup(createElement(RunEventTimeline, { events: [event], total: 3, nextCursor: null }));
  expect(html).toContain('Only 1 of 3 events could be loaded.');
});

it('keeps PostgreSQL microsecond ties ordered before the ID tiebreaker', () => {
  const later = { ...event, id: '11111111-1111-4111-8111-111111111111', summary: 'Later microsecond', timestamp: '2026-11-03T00:00:00.123457+00:00' };
  const html = renderToStaticMarkup(createElement(RunEventTimeline, { events: [later, event], total: 2, nextCursor: null }));
  expect(html.indexOf('Loaded a bounded page.')).toBeLessThan(html.indexOf('Later microsecond'));
});

it('invokes the bounded continuation callback from the load-more control', async () => {
  const onLoadMore = vi.fn();
  await act(async () => { root.render(createElement(RunEventTimeline, { events: [event], total: 2, nextCursor: 'next', onLoadMore })); });
  await act(async () => { host.querySelector<HTMLButtonElement>('button')!.click(); });
  expect(onLoadMore).toHaveBeenCalledOnce();
});
