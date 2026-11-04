// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PagedCustomerDirectory } from '../../src/components/PagedCustomerDirectory';

let root: Root;
let container: HTMLDivElement;
const page = (name: string, nextCursor: string | null = null) => new Response(JSON.stringify({ ok: true, data: { items: [{ id: name, name, preferredStyles: [] }], total: 10000, nextCursor, limit: 20 } }), { headers: { 'Content-Type': 'application/json' } });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it('pages on the server, shows the full filtered count, and selects only by explicit action', async () => {
  const choose = vi.fn();
  const fetcher = vi.fn(async (url: string) => page(url.includes('cursor=') ? 'Jordan' : 'Maya', url.includes('cursor=') ? null : 'next-page'));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(PagedCustomerDirectory, { actorId: 'operator', selectedCustomerId: 'Maya', onChoose: choose })));
  await settle();
  expect(container.textContent).toContain('10000 matching customers');
  expect(choose).not.toHaveBeenCalled();
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Next')!.click());
  await settle();
  expect(fetcher.mock.calls.at(-1)![0]).toContain('cursor=next-page');
  expect(container.textContent).toContain('Jordan'); expect(container.textContent).not.toContain('Maya');
  await act(async () => container.querySelector<HTMLButtonElement>('.directory-person')!.click());
  expect(choose).toHaveBeenCalledWith('Jordan');
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Previous')!.click());
  await settle(); expect(container.textContent).toContain('Maya');
});
it('keeps a ten-thousand-row directory bounded to one rendered page', async () => {
  const items = Array.from({ length: 20 }, (_, index) => ({ id: 'customer-' + String(index).padStart(5, '0'), name: 'Customer ' + index, preferredStyles: [] }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { items, total: 10000, nextCursor: 'next-page', limit: 20 } }), { headers: { 'Content-Type': 'application/json' } })));
  await act(async () => root.render(createElement(PagedCustomerDirectory, { actorId: 'operator', selectedCustomerId: 'maya', onChoose: vi.fn() })));
  await settle();
  expect(container.querySelectorAll('.directory-person')).toHaveLength(20);
  expect(container.textContent).toContain('10000 matching customers');
});
it('ignores a late page from a previous staff actor', async () => {
  let finish!: (value: Response) => void;
  let reads = 0;
  vi.stubGlobal('fetch', vi.fn(() => ++reads === 1 ? new Promise<Response>(resolve => { finish = resolve; }) : Promise.resolve(page('Current'))));
  await act(async () => root.render(createElement(PagedCustomerDirectory, { actorId: 'old', selectedCustomerId: '', onChoose: vi.fn() })));
  await settle();
  await act(async () => root.render(createElement(PagedCustomerDirectory, { actorId: 'new', selectedCustomerId: '', onChoose: vi.fn() })));
  await settle();
  await act(async () => finish(page('Foreign')));
  expect(container.textContent).toContain('Current'); expect(container.textContent).not.toContain('Foreign');
});
