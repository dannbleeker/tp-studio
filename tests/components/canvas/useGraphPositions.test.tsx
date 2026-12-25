import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useGraphPositions } from '@/components/canvas/hooks/useGraphPositions';
import type { GraphProjection } from '@/components/canvas/hooks/useGraphProjection';
import { createDocument, createEntity } from '@/domain/factory';
import { resetStoreForTest, useDocumentStore } from '@/store';

/**
 * Session 85 / #16 — direct coverage for `useGraphPositions`. The hook
 * branches three ways:
 *
 *   - **Manual layout** (Evaporating Cloud) reads positions straight from
 *     `entity.position` — synchronous, no dagre.
 *   - **Radial layout** runs the hand-rolled radial algorithm — also
 *     synchronous.
 *   - **Dagre layout** lazy-loads `@/domain/layout` via `await import()`
 *     and only populates positions after the effect resolves.
 *
 * The async branch is the one most likely to regress invisibly: a
 * dependency-array typo or a missing `setDagreState` call would surface
 * as "blank canvas on cold load" — easy to miss in dev (the module is
 * already cached after the first run) and easy to miss in CI without a
 * test that exercises the cold path. The tests below pin both branches:
 *
 *   1. EC doc → positions present synchronously on first render.
 *   2. CRT doc → first render returns an empty map, but `waitFor`
 *      observes populated positions after the dynamic import settles.
 */

/** Build a minimal `GraphProjection` that mirrors what `useGraphProjection`
 *  would produce for a no-groups, no-collapse doc. Identity remap, empty
 *  collapse sets — enough surface area for `useGraphPositions` to run. */
const projectionFor = (entityIds: string[]): GraphProjection => ({
  proj: {
    collapsedRoots: new Set<string>(),
    groupOfEntity: new Map<string, string>(),
    entityCollapseRoot: new Map<string, string>(),
  } as unknown as GraphProjection['proj'],
  visibleEntityIds: new Set(entityIds),
  visibleCollapsedRoots: [],
  visibleCollapsedRootsSet: new Set<string>(),
  hoistVisibleGroups: new Set<string>(),
  remap: (id: string) => id,
  hiddenCountByCollapser: new Map<string, number>(),
});

// Session 216: the cold `import('@/domain/layout')` (vite transforms dagre on
// first touch) is what kept blowing the dagre tests' budgets under a loaded
// full-suite run. It took >10 s once, past the waitFor and close to the 15 s
// test timeout, after two rounds of timeout bumps (Sessions 89 and 134). Paying
// it here, on its own generous budget, takes it off every test's clock. The
// async branch is still exercised: `loadLayoutModule` resolves through a
// promise even when the module is cached, so the first render is still empty
// and the hook still has to commit positions via `setDagreState`.
beforeAll(async () => {
  await import('@/domain/layout');
}, 60_000);
beforeEach(resetStoreForTest);
afterEach(cleanup);

describe('useGraphPositions', () => {
  it('returns synchronous positions for an EC doc (manual layout)', () => {
    // EC seeds 5 boxes at canonical coordinates — they should appear on
    // the very first render without waiting for any async work.
    useDocumentStore.setState({ doc: createDocument('ec') });
    const doc = useDocumentStore.getState().doc;
    const entityIds = Object.keys(doc.entities);
    const projection = projectionFor(entityIds);

    const { result } = renderHook(() => useGraphPositions(doc, projection));

    expect(Object.keys(result.current).length).toBe(entityIds.length);
    for (const id of entityIds) {
      const pos = result.current[id];
      expect(pos).toBeDefined();
      expect(typeof pos!.x).toBe('number');
      expect(typeof pos!.y).toBe('number');
    }
  });

  // Session 134 — bumped the wrapping test timeout to 15 s on top of
  // the inner `waitFor` 10 s. Coverage instrumentation slows the lazy
  // `import('@/domain/layout')` (dagre dynamic-import) enough that the
  // default 5 s test budget can run out before the inner waitFor even
  // gets a chance to do its polling. The flake only appears under
  // --coverage; pinning the wall-clock budget here removes it.
  it('hydrates positions asynchronously for a CRT doc (lazy dagre path)', {
    timeout: 15_000,
  }, async () => {
    // CRT has no manual positions — the hook should kick off the dagre
    // import and replace its initial empty-positions snapshot once the
    // module resolves.
    const seedDoc = createDocument('crt');
    const { addEntity, connect } = useDocumentStore.getState();
    useDocumentStore.setState({ doc: seedDoc });
    const a = addEntity({ type: 'effect', title: 'Cause' });
    const b = addEntity({ type: 'effect', title: 'Effect' });
    connect(a.id, b.id);
    const doc = useDocumentStore.getState().doc;
    const projection = projectionFor([a.id, b.id]);

    const { result } = renderHook(() => useGraphPositions(doc, projection));

    // The dagre module is loaded once per test run. If a previous test
    // already warmed the cache, the effect resolves in a single
    // microtask; if not, `waitFor` polls until it does. Either way, the
    // hook must eventually return both entity positions.
    //
    // Timeout bumped from the @testing-library default (1000 ms) to 5000
    // ms. The lazy `import('@/domain/layout')` legitimately takes >1 s on
    // a cold node-module cache when the full test suite is racing this
    // file against ~130 others. Without the bump, the assertion would
    // intermittently fire before the import resolved — that was the
    // "passes in isolation, fails in the full suite" flake Session 89
    // flagged for follow-up.
    await waitFor(
      () => {
        expect(Object.keys(result.current).sort()).toEqual([a.id, b.id].sort());
      },
      { timeout: 10_000 }
    );
    expect(typeof result.current[a.id]!.x).toBe('number');
    expect(typeof result.current[b.id]!.y).toBe('number');
  });

  // Session 206 (bug hunt) — revealing an archived group widens the VISIBLE set
  // (useGraphProjection reads `showArchivedGroups`) but moves nothing the layout
  // fingerprint was built from, so the dagre effect early-returned and the
  // newly-visible entities never got positions. useGraphNodeEmission then fell
  // back to {x:0,y:0} and stacked them all at the origin.
  it('recomputes positions when showArchivedGroups reveals more entities', {
    timeout: 15_000,
  }, async () => {
    const seedDoc = createDocument('crt');
    useDocumentStore.setState({ doc: seedDoc });
    const { addEntity, connect } = useDocumentStore.getState();
    const a = addEntity({ type: 'effect', title: 'Visible cause' });
    const b = addEntity({ type: 'effect', title: 'Visible effect' });
    const archived = addEntity({ type: 'effect', title: 'Archived member' });
    connect(a.id, b.id);
    connect(archived.id, b.id);
    const doc = useDocumentStore.getState().doc;

    // Pref OFF (the default): the projection hides the archived entity.
    useDocumentStore.setState({ showArchivedGroups: false });
    const { result, rerender } = renderHook(
      ({ projection }) => useGraphPositions(doc, projection),
      { initialProps: { projection: projectionFor([a.id, b.id]) } }
    );
    await waitFor(() => expect(Object.keys(result.current).sort()).toEqual([a.id, b.id].sort()), {
      timeout: 10_000,
    });
    expect(result.current[archived.id]).toBeUndefined();

    // Reveal the archived group: the pref flips and the projection widens.
    useDocumentStore.setState({ showArchivedGroups: true });
    rerender({ projection: projectionFor([a.id, b.id, archived.id]) });

    // Pre-fix this never resolved — `fp` was unchanged, so the dagre effect
    // early-returned and the revealed entity stayed position-less (→ 0,0).
    await waitFor(() => expect(result.current[archived.id]).toBeDefined(), { timeout: 10_000 });
    expect(typeof result.current[archived.id]!.x).toBe('number');
  });

  it('returns synchronous positions for a radial layout', () => {
    // Radial is hand-rolled + synchronous (no dagre import) — positions
    // should be present on the very first render, like the EC path. This is
    // the dark corner the file's own docstring lists but never exercised.
    useDocumentStore.setState({ doc: createDocument('crt'), layoutMode: 'radial' });
    const { addEntity, connect } = useDocumentStore.getState();
    const root = addEntity({ type: 'effect', title: 'Root' });
    const child = addEntity({ type: 'effect', title: 'Child' });
    connect(child.id, root.id);
    const doc = useDocumentStore.getState().doc;
    const projection = projectionFor([root.id, child.id]);

    const { result } = renderHook(() => useGraphPositions(doc, projection));

    expect(Object.keys(result.current).sort()).toEqual([root.id, child.id].sort());
    expect(typeof result.current[root.id]!.x).toBe('number');
    expect(typeof result.current[child.id]!.y).toBe('number');
  });

  // Goal #4 — auto-layout is authoritative: a stored `entity.position` on a
  // dagre diagram is ignored (the map is always a fresh balanced layout).
  it('ignores a stored position on an auto (dagre) diagram', { timeout: 15_000 }, async () => {
    useDocumentStore.setState({ doc: createDocument('crt') });
    const { addEntity, connect, setEntityPosition } = useDocumentStore.getState();
    const a = addEntity({ type: 'effect', title: 'A' });
    const b = addEntity({ type: 'effect', title: 'B' });
    connect(a.id, b.id);
    // Pin A at an extreme coordinate dagre would never produce.
    setEntityPosition(a.id, { x: 9999, y: 9999 });
    const doc = useDocumentStore.getState().doc;
    const projection = projectionFor([a.id, b.id]);

    const { result } = renderHook(() => useGraphPositions(doc, projection));

    await waitFor(
      () => {
        expect(Object.keys(result.current).sort()).toEqual([a.id, b.id].sort());
      },
      { timeout: 10_000 }
    );
    // The pin is ignored; dagre owns the position.
    expect(result.current[a.id]).not.toEqual({ x: 9999, y: 9999 });
  });

  it('keeps a hand-placed Freeform card where it is', { timeout: 15_000 }, async () => {
    useDocumentStore.setState({ doc: createDocument('freeform') });
    const { addEntity, connect, setEntityPosition } = useDocumentStore.getState();
    const a = addEntity({ type: 'effect', title: 'A' });
    const b = addEntity({ type: 'effect', title: 'B' });
    connect(a.id, b.id);
    const projection = projectionFor([a.id, b.id]);
    const { result, rerender } = renderHook((d) => useGraphPositions(d, projection), {
      initialProps: useDocumentStore.getState().doc,
    });
    await waitFor(() => expect(result.current[b.id]).toBeDefined(), { timeout: 10_000 });
    const autoB = result.current[b.id];

    setEntityPosition(a.id, { x: 9999, y: 9999 });
    rerender(useDocumentStore.getState().doc);
    // At once, without waiting for the layout engine, and only the card moved.
    expect(result.current[a.id]).toEqual({ x: 9999, y: 9999 });
    expect(result.current[b.id]).toEqual(autoB);
  });

  it('honors entity.position on a manual (EC) diagram', () => {
    useDocumentStore.setState({ doc: createDocument('ec') });
    const someId = Object.keys(useDocumentStore.getState().doc.entities)[0]!;
    useDocumentStore.getState().setEntityPosition(someId, { x: 1234, y: 5678 });
    const doc = useDocumentStore.getState().doc;
    const projection = projectionFor(Object.keys(doc.entities));

    const { result } = renderHook(() => useGraphPositions(doc, projection));

    // EC is manual — the stored position is read verbatim.
    expect(result.current[someId]).toEqual({ x: 1234, y: 5678 });
  });
});

describe('useGraphPositions — grow-to-fit', () => {
  it('re-runs layout when a title edit changes a card height', () => {
    useDocumentStore.setState({ growCardsToFitText: true, layoutMode: 'radial' });
    const base = createDocument('crt');
    const a = createEntity({ type: 'effect', title: 'a', annotationNumber: 1 });
    const b = createEntity({ type: 'effect', title: 'b', annotationNumber: 2 });
    const doc = { ...base, entities: { [a.id]: a, [b.id]: b } };
    const projection = projectionFor([a.id, b.id]);
    const { result, rerender } = renderHook((d) => useGraphPositions(d, projection), {
      initialProps: doc,
    });
    const before = result.current;
    const tall = { ...a, title: 'a much longer title that has to wrap '.repeat(6) };
    rerender({ ...doc, entities: { ...doc.entities, [a.id]: tall } });
    expect(result.current).not.toEqual(before);
  });
});
