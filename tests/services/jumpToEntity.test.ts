import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCanvasInstance } from '@/services/canvasRef';
import { jumpToEntity } from '@/services/jumpToEntity';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import { seedChain, seedEntity } from '../helpers/seedDoc';

const s = () => useDocumentStore.getState();
const collapsed = (id: string) => currentDoc(s()).entities[id]?.collapsed === true;

beforeEach(() => {
  resetStoreForTest();
  vi.useFakeTimers();
});
afterEach(() => {
  setCanvasInstance(null);
  vi.useRealTimers();
});

/** A canvas whose node only appears once `ready` says React has rendered it. */
const fakeCanvas = (ready: () => boolean) => {
  const setCenter = vi.fn();
  setCanvasInstance({
    getNode: () => (ready() ? { position: { x: 10, y: 20 } } : undefined),
    getZoom: () => 1,
    setCenter,
  } as unknown as Parameters<typeof setCanvasInstance>[0]);
  return setCenter;
};

describe('jumpToEntity', () => {
  it('centres on a node that only renders a few frames after the jump', () => {
    const a = seedEntity('A');
    let rendered = false;
    const setCenter = fakeCanvas(() => rendered);

    jumpToEntity(a!.id);
    vi.advanceTimersToNextFrame();
    expect(setCenter).not.toHaveBeenCalled();
    rendered = true;
    vi.advanceTimersToNextFrame();
    expect(setCenter).toHaveBeenCalledWith(150, 60, expect.anything());
  });

  it('gives up after a bounded number of frames', () => {
    const a = seedEntity('A');
    const getNode = vi.fn(() => undefined);
    setCanvasInstance({ getNode } as unknown as Parameters<typeof setCanvasInstance>[0]);

    jumpToEntity(a!.id);
    vi.runAllTimers();
    expect(getNode).toHaveBeenCalledTimes(10);
  });

  it('expands every collapsed entity upstream of the target, and no others', () => {
    const [a, b, c, d] = seedChain(['A', 'B', 'C', 'D']).entities;
    s().toggleEntityCollapsed(a!.id);
    s().toggleEntityCollapsed(b!.id);
    s().toggleEntityCollapsed(d!.id);

    jumpToEntity(c!.id);

    expect(collapsed(a!.id)).toBe(false);
    expect(collapsed(b!.id)).toBe(false);
    expect(collapsed(d!.id)).toBe(true);
  });
});
