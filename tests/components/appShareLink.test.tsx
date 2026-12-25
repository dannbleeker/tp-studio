/**
 * FL-CO1 — `App`'s share-link loading. Rendered under StrictMode (as `main.tsx`
 * does in dev), whose mount/cleanup/mount cycle used to discard the only load.
 */

import { act, cleanup, render, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { generateShareLink } from '@/services/shareLink';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { makeDoc, makeEntity } from '../domain/helpers';

// The canvas and its companions need a real layout engine; none of them take
// part in share-link loading.
vi.mock('@/components/canvas/Canvas', () => ({ Canvas: () => null }));
vi.mock('@/components/canvas/overlays/SelectionToolbar', () => ({ SelectionToolbar: () => null }));
vi.mock('@/components/canvas/overlays/PresentationStepThrough', () => ({
  PresentationStepThrough: () => null,
}));

const s = () => useDocumentStore.getState();

const hashFor = async (title: string): Promise<string> => {
  const url = await generateShareLink({ ...makeDoc([makeEntity()], []), title });
  return url.slice(url.indexOf('#'));
};

const renderApp = () =>
  render(
    <StrictMode>
      <App />
    </StrictMode>
  );

beforeEach(() => {
  resetStoreForTest();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('App share links', () => {
  it('loads the boot share link once under StrictMode, locked, and clears the hash', async () => {
    window.history.replaceState({}, '', await hashFor('Shared at boot'));
    renderApp();

    await waitFor(() => expect(s().doc.title).toBe('Shared at boot'));
    expect(s().tabOrder).toHaveLength(2);
    expect(s().browseLocked).toBe(true);
    expect(window.location.hash).toBe('');
  });

  it('loads a link pasted into the address bar of an already-open tab, once', async () => {
    renderApp();
    const hash = await hashFor('Pasted later');

    act(() => {
      window.location.hash = hash;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    await waitFor(() => expect(s().doc.title).toBe('Pasted later'));
    // jsdom also fires its own `hashchange`; let any second load settle.
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(s().tabOrder).toHaveLength(2);
    expect(s().browseLocked).toBe(true);
    expect(window.location.hash).toBe('');
  });
});
