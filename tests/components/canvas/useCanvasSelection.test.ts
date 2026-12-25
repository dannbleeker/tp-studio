import { act, renderHook } from '@testing-library/react';
import type { EdgeChange, NodeChange } from '@xyflow/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyTPNode, TPEdge } from '@/components/canvas/edges/flow-types';
import { useCanvasSelection } from '@/components/canvas/hooks/useCanvasSelection';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { seedConnectedPair, seedEntity } from '../../helpers/seedDoc';

beforeEach(resetStoreForTest);

const s = () => useDocumentStore.getState();
const pick = (id: string, selected = true): NodeChange & EdgeChange => ({
  id,
  type: 'select',
  selected,
});

/** Mount the hook over bare nodes / edges for everything in the doc. */
const mount = () => {
  const { entities, edges, groups } = s().doc;
  const nodes = [...Object.keys(entities), ...Object.keys(groups)].map(
    (id) => ({ id }) as AnyTPNode
  );
  const rfEdges = Object.keys(edges).map((id) => ({ id }) as TPEdge);
  return renderHook(() => useCanvasSelection(nodes, rfEdges)).result;
};

describe('useCanvasSelection', () => {
  it('selects the clicked node in the same step, and hands `selected` back to React Flow', () => {
    const a = seedEntity('A');
    const b = seedEntity('B');
    s().clearSelection();
    const hook = mount();
    act(() => hook.current.onNodeSelectChanges([pick(a.id)]));
    expect(s().selection).toEqual({ kind: 'entities', ids: [a.id] });
    act(() => hook.current.onNodeSelectChanges([pick(a.id, false), pick(b.id)]));
    expect(s().selection).toEqual({ kind: 'entities', ids: [b.id] });
    expect(hook.current.nodes.filter((n) => n.selected).map((n) => n.id)).toEqual([b.id]);
  });

  it('extends the selection on a shift-click (a lone select change)', () => {
    const a = seedEntity('A');
    const b = seedEntity('B');
    s().selectEntity(a.id);
    const hook = mount();
    act(() => hook.current.onNodeSelectChanges([pick(b.id)]));
    expect(s().selection).toEqual({ kind: 'entities', ids: [a.id, b.id] });
  });

  it('selects a clicked edge, and ignores the stale node deselect that follows it', () => {
    const { a, edge } = seedConnectedPair();
    s().selectEntity(a.id);
    const hook = mount();
    act(() => {
      hook.current.onEdgeSelectChanges([pick(edge.id)]);
      hook.current.onNodeSelectChanges([pick(a.id, false)]);
    });
    expect(s().selection).toEqual({ kind: 'edges', ids: [edge.id] });
    expect(hook.current.edges[0]?.selected).toBe(true);
  });

  it('keeps the cards when a marquee also catches the arrow between them', () => {
    const { a, b, edge } = seedConnectedPair();
    s().clearSelection();
    const hook = mount();
    act(() => {
      hook.current.onSelectionStart();
      hook.current.onNodeSelectChanges([pick(a.id), pick(b.id)]);
      hook.current.onEdgeSelectChanges([pick(edge.id)]);
      hook.current.onSelectionEnd();
    });
    expect(s().selection).toEqual({ kind: 'entities', ids: [a.id, b.id] });
  });

  it('selects a group frame as a group', () => {
    const a = seedEntity('A');
    const g = s().createGroupFromSelection([a.id], { title: 'G' });
    if (!g) throw new Error('setup');
    s().selectEntity(a.id);
    const hook = mount();
    act(() => hook.current.onNodeSelectChanges([pick(a.id, false), pick(g.id)]));
    expect(s().selection).toEqual({ kind: 'groups', ids: [g.id] });
  });

  it('keeps the identity of nodes whose selection did not change', () => {
    const a = seedEntity('A');
    seedEntity('B');
    s().clearSelection();
    const hook = mount();
    const before = hook.current.nodes;
    act(() => s().selectEntity(a.id));
    expect(hook.current.nodes[1]).toBe(before[1]);
  });
});
