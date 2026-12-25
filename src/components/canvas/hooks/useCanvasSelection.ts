import type { EdgeChange, NodeChange } from '@xyflow/react';
import { useCallback, useMemo, useRef } from 'react';
import type { EdgeId, EntityId, GroupId, TPDocument } from '@/domain/types';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import type { Selection } from '@/store/uiSlice/types';
import type { AnyTPNode, TPEdge } from '../edges/flow-types';

/**
 * The store owns the canvas selection; React Flow only proposes changes to it.
 *
 * React Flow runs controlled here (`nodes` / `edges` are props), so it never
 * applies a click itself: it emits `select` changes and expects the owner to feed
 * `selected` back. The canvas used to drop those changes and mirror
 * `onSelectionChange` instead, which only fires on React Flow's NEXT internal
 * update. The store therefore trailed the user by one click (Delete acted on the
 * previously clicked card), and clicking an edge selected nothing.
 *
 * Two halves: `stampSelection` projects the store onto the emitted nodes / edges,
 * and the change handlers fold React Flow's proposals into the store.
 */

type SelectChange = { id: string; selected: boolean };

const selectChanges = (changes: readonly (NodeChange | EdgeChange)[]): SelectChange[] =>
  changes.flatMap((c) => (c.type === 'select' ? [{ id: c.id, selected: c.selected }] : []));

const foldIds = (current: readonly string[], changes: readonly SelectChange[]): string[] => {
  const ids = new Set(current);
  for (const { id, selected } of changes) {
    if (selected) ids.add(id);
    else ids.delete(id);
  }
  return [...ids];
};

const idsOf = (s: Selection): readonly string[] => (s.kind === 'none' ? [] : s.ids);

const sameSelection = (a: Selection, b: Selection): boolean =>
  a.kind === b.kind &&
  idsOf(a).length === idsOf(b).length &&
  idsOf(a).every((id, i) => id === idsOf(b)[i]);

/** Selection after node `select` changes. The store holds ONE kind at a time, so
 *  a marquee that catches both cards and a group frame keeps the cards. */
export const foldNodeChanges = (
  current: Selection,
  changes: readonly SelectChange[],
  doc: TPDocument
): Selection => {
  const pick = (records: object): SelectChange[] =>
    changes.filter((c) => Object.hasOwn(records, c.id));
  const entities = foldIds(current.kind === 'entities' ? current.ids : [], pick(doc.entities));
  const groups = foldIds(current.kind === 'groups' ? current.ids : [], pick(doc.groups));
  const next: Selection =
    entities.length > 0
      ? { kind: 'entities', ids: entities as EntityId[] }
      : groups.length > 0
        ? { kind: 'groups', ids: groups as GroupId[] }
        : current.kind === 'edges'
          ? current // a stale node deselect says nothing about the edges
          : { kind: 'none' };
  return sameSelection(current, next) ? current : next;
};

/** Selection after edge `select` changes. A deselect that arrives while another
 *  kind is selected is stale and changes nothing. */
export const foldEdgeChanges = (
  current: Selection,
  changes: readonly SelectChange[]
): Selection => {
  if (current.kind !== 'edges' && !changes.some((c) => c.selected)) return current;
  const ids = foldIds(current.kind === 'edges' ? current.ids : [], changes);
  const next: Selection =
    ids.length === 0 ? { kind: 'none' } : { kind: 'edges', ids: ids as EdgeId[] };
  return sameSelection(current, next) ? current : next;
};

/** Mark the selected elements; everything else keeps its identity, so React
 *  Flow's per-node memo still holds. */
export const stampSelection = (
  nodes: AnyTPNode[],
  edges: TPEdge[],
  selection: Selection
): { nodes: AnyTPNode[]; edges: TPEdge[] } => {
  if (selection.kind === 'none') return { nodes, edges };
  const ids = new Set<string>(selection.ids);
  if (selection.kind === 'edges') {
    return { nodes, edges: edges.map((e) => (ids.has(e.id) ? { ...e, selected: true } : e)) };
  }
  return { nodes: nodes.map((n) => (ids.has(n.id) ? { ...n, selected: true } : n)), edges };
};

/** React Flow deselects a focused node on Escape by itself. The global Escape
 *  cascade already peels one layer per press, selection last, so a second,
 *  parallel deselect would make one press do two things. */
const isEscapePress = (): boolean => {
  const e = window.event;
  return e instanceof KeyboardEvent && e.key === 'Escape';
};

export const useCanvasSelection = (rawNodes: AnyTPNode[], rawEdges: TPEdge[]) => {
  const selection = useDocumentStore((s) => s.selection);
  const { nodes, edges } = useMemo(
    () => stampSelection(rawNodes, rawEdges, selection),
    [rawNodes, rawEdges, selection]
  );

  // A marquee also proposes the arrows between the cards it catches. Ignore
  // those: with one kind at a time they would replace the cards just selected.
  const marquee = useRef(false);
  const onSelectionStart = useCallback(() => {
    marquee.current = true;
  }, []);
  const onSelectionEnd = useCallback(() => {
    marquee.current = false;
  }, []);

  const apply = useCallback((next: Selection) => {
    const s = useDocumentStore.getState();
    if (next === s.selection) return;
    s.select(next);
    // The history panel shares the right rail with the inspector, which now has
    // something to show.
    if (next.kind !== 'none') s.closeHistoryPanel();
  }, []);

  const onNodeSelectChanges = useCallback(
    (changes: NodeChange[]) => {
      const picked = selectChanges(changes);
      if (picked.length === 0 || isEscapePress()) return;
      const s = useDocumentStore.getState();
      apply(foldNodeChanges(s.selection, picked, currentDoc(s)));
    },
    [apply]
  );
  const onEdgeSelectChanges = useCallback(
    (changes: EdgeChange[]) => {
      const picked = selectChanges(changes);
      if (picked.length === 0 || marquee.current || isEscapePress()) return;
      apply(foldEdgeChanges(useDocumentStore.getState().selection, picked));
    },
    [apply]
  );

  return {
    nodes,
    edges,
    onNodeSelectChanges,
    onEdgeSelectChanges,
    onSelectionStart,
    onSelectionEnd,
  };
};
