import { entityMeta } from '@/domain/entityTypeMeta';
import { findPath, reachableBackward, reachableForward } from '@/domain/graph';
import { LAYOUT_STRATEGY } from '@/domain/layoutStrategy';
import type { EntityId } from '@/domain/types';
import { getCanvasInstance } from '@/services/canvasRef';
import { prefersReducedMotion } from '@/services/prefersReducedMotion';
import { currentDoc } from '@/store/selectors';
import type { Command } from './types';

export const navigateCommands: Command[] = [
  {
    id: 'open-search',
    label: 'Find in document…',
    group: 'View',
    run: (s) => s.openSearch(),
  },
  {
    // Type is a primary TP navigation axis ("show me every UDE / obstacle / IO").
    // Operates on the selected entity's type so it needs no type picker, and
    // matches on the raw `type` string so custom classes work identically to
    // built-ins. Pure selection — not write-guarded.
    id: 'select-all-of-type',
    label: 'Select all entities of the same type as the selection',
    group: 'View',
    run: (s) => {
      const sel = s.selection;
      if (sel.kind !== 'entities' || sel.ids.length !== 1) {
        s.showToast('info', 'Select a single entity first.');
        return;
      }
      const doc = currentDoc(s);
      const type = doc.entities[sel.ids[0]!]?.type;
      if (!type) return;
      const ids = Object.values(doc.entities)
        .filter((e) => e.type === type)
        .map((e) => e.id);
      s.selectEntities(ids);
      const label = entityMeta(type, doc).label;
      s.showToast(
        'info',
        `Selected ${ids.length} “${label}” entit${ids.length === 1 ? 'y' : 'ies'}.`
      );
    },
  },
  {
    id: 'select-path-between',
    label: 'Select path between selected entities',
    group: 'View',
    run: (s) => {
      const sel = s.selection;
      if (sel.kind !== 'entities' || sel.ids.length !== 2) {
        s.showToast('info', 'Select exactly two entities to find a path.');
        return;
      }
      const [a, b] = sel.ids;
      if (!a || !b) return;
      const path = findPath(currentDoc(s), a, b);
      if (!path) {
        s.showToast('info', 'No path found between selected entities.');
        return;
      }
      s.selectEntities(path.entityIds);
      s.showToast(
        'success',
        `Path: ${path.entityIds.length} entities, ${path.edgeIds.length} edges.`
      );
    },
  },
  {
    id: 'select-successors',
    label: 'Select all successors',
    group: 'View',
    run: (s) => {
      const sel = s.selection;
      if (sel.kind !== 'entities' || sel.ids.length === 0) {
        s.showToast('info', 'Select one or more entities first.');
        return;
      }
      // `Selection.ids` is `string[]` by design (it can hold ids from
      // React Flow events that haven't been brand-typed yet) — every
      // value that survives the `doc.entities[id]` filter is an existing
      // entity, so the EntityId cast is safe.
      const doc = currentDoc(s);
      const seed = sel.ids.filter((id) => doc.entities[id]) as EntityId[];
      const reached = reachableForward(doc, seed);
      const ids = new Set<string>(seed);
      for (const r of reached) ids.add(r);
      s.selectEntities([...ids]);
    },
  },
  {
    id: 'select-predecessors',
    label: 'Select all predecessors',
    group: 'View',
    run: (s) => {
      const sel = s.selection;
      if (sel.kind !== 'entities' || sel.ids.length === 0) {
        s.showToast('info', 'Select one or more entities first.');
        return;
      }
      const doc = currentDoc(s);
      const seed = sel.ids.filter((id) => doc.entities[id]) as EntityId[];
      const reached = reachableBackward(doc, seed);
      const ids = new Set<string>(seed);
      for (const r of reached) ids.add(r);
      s.selectEntities([...ids]);
    },
  },
  {
    id: 'zoom-fit',
    label: 'Fit view',
    group: 'View',
    run: () => {
      const inst = getCanvasInstance();
      inst?.fitView({ padding: 0.4, maxZoom: 1.2, duration: prefersReducedMotion() ? 0 : 200 });
    },
  },
  {
    // Session 136 — explicit user-triggered relayout. The auto-layout
    // already fires on every structural edit (see `useGraphPositions` +
    // `fingerprint.ts`) and ignores stored positions; this drops any left over
    // from an import or a generated tree, in one undo step, then fits the view.
    // Browse Lock does NOT block this — it's a view operation the user
    // explicitly asked for.
    id: 're-layout',
    label: 'Re-layout diagram',
    group: 'View',
    run: (s) => {
      // Manual-layout diagrams (EC) have no auto-layout to fall back on:
      // clearing their positions would stack every box at 0,0.
      if (LAYOUT_STRATEGY[currentDoc(s).diagramType] === 'manual') {
        s.showToast('info', 'This diagram is laid out by hand — there is no auto-layout to apply.');
        return;
      }
      s.clearAllEntityPositions();
      // Give the auto-layout effect a tick to recompute, then fit.
      setTimeout(() => {
        const inst = getCanvasInstance();
        inst?.fitView({ padding: 0.4, maxZoom: 1.2, duration: prefersReducedMotion() ? 0 : 200 });
      }, 50);
    },
  },
];
