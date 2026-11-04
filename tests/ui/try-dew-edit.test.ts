// @vitest-environment happy-dom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TryDewEdit from '../../src/components/TryDewEdit';

let root: Root;
let host: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('renders a public, fictional Dew Edit walkthrough without customer or API work', async () => {
  await act(async () => root.render(createElement(TryDewEdit)));

  expect(host.querySelector('h1')?.textContent).toBe('DEW EDIT');
  expect(host.textContent).toContain('Try an SMS-to-card conversation.');
  expect(host.textContent).toContain('Illustrative browser simulation');
  expect(host.querySelector('img[src="/ui/dew-edit/hero.png"]')).not.toBeNull();
  expect(host.querySelector('a[href="/shop/maya"]')?.textContent).toContain('Sign-in required');
  expect(fetchMock).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
});

it('moves from the illustrative SMS link through the real A2UI renderer to a local outcome', async () => {
  await act(async () => root.render(createElement(TryDewEdit)));
  const open = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('Open my edit')) as HTMLButtonElement;

  await act(async () => open.click());
  expect(host.querySelector('[aria-label="Interactive task card"]')).not.toBeNull();
  expect(host.textContent).toContain('A2UI TASK CARD · v0.9.1');
  expect(host.textContent).toContain('Cloud Comfort Travel');

  const confirm = host.querySelector<HTMLButtonElement>('[aria-label="Interactive task card"] button');
  expect(confirm?.textContent).toContain('Confirm fictional $16 item');
  await act(async () => confirm?.click());
  expect(host.querySelector('[role="status"]')?.textContent).toContain('fictional Cloud Comfort Travel for $16.00');
  expect(host.textContent).toContain('Nothing was persisted');
  expect(host.textContent).not.toContain('receipt_');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('resets the local example without storing state', async () => {
  await act(async () => root.render(createElement(TryDewEdit)));
  await act(async () => (Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('Open my edit')) as HTMLButtonElement).click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Interactive task card"] button')?.click());
  await act(async () => (Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('Reset the example')) as HTMLButtonElement).click());

  expect(host.querySelector('[aria-label="Interactive task card"]')).toBeNull();
  expect(host.textContent).toContain('Your edit will appear here.');
  expect(localStorage.length).toBe(0);
});
