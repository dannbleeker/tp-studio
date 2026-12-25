import { act, renderHook } from '@testing-library/react';
import type { NodeChange } from '@xyflow/react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnyTPNode, TPEdge } from '@/components/canvas/edges/flow-types';
import { overlayDrag, useCardDrag } from '@/components/canvas/hooks/useCardDrag';
import type { DiagramType } from '@/domain/types';
import { setCanvasInstance } from '@/services/canvasRef';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { seedEntity } from '../../helpers/seedDoc';

const s = () => useDocumentStore.getState();
const press = (type: 'keydown' | 'keyup', init: KeyboardEventInit, on: EventTarget = document) =>
  act(() => void on.dispatchEvent(new KeyboardEvent(type, { bubbles: true, ...init })));
const evt = (altKey = false) => ({ altKey }) as unknown as ReactMouseEvent;
const rfNode = (id: string, x: number, y: number): AnyTPNode =>
  ({
    id,
    type: 'tp',
    position: { x, y },
    width: 220,
    height: 72,
    data: {},
  }) as unknown as AnyTPNode;
const move = (id: string, x: number, y: number, dragging = true): NodeChange<AnyTPNode> => ({
  id,
  type: 'position',
  position: { x, y },
  dragging,
});
const positionOf = (id: string) => s().doc.entities[id]?.position;

/** A at (0,0) and B at (0,400) with an arrow between them; C loose at (600,0). */
const setup = (type: DiagramType) => {
  s().newDocument(type);
  const a = seedEntity('A');
  const b = seedEntity('B');
  const c = seedEntity('C');
  const edge = s().connect(a.id, b.id)!;
  const nodes = [rfNode(a.id, 0, 0), rfNode(b.id, 0, 400), rfNode(c.id, 600, 0)];
  const edges = [{ id: edge.id, source: a.id, target: b.id, data: {} }] as unknown as TPEdge[];
  setCanvasInstance({ getNodes: () => nodes, getEdges: () => edges } as never);
  const { result, rerender } = renderHook(() => useCardDrag(s().doc, nodes, edges));
  result.current.onNodeDragStart();
  return { a, b, c, edge, nodes, result, rerender };
};

beforeEach(resetStoreForTest);
afterEach(() => {
  setCanvasInstance(null);
  vi.useRealTimers();
});

describe('useCardDrag — when a card can be dragged', () => {
  it('Freeform yes, a logic tree only with Alt, the Cloud never', () => {
    expect(setup('freeform').result.current.nodesDraggable).toBe(true);
    const crt = setup('crt').result;
    expect(crt.current.nodesDraggable).toBe(false);
    press('keydown', { key: 'Alt', altKey: true });
    expect(crt.current.nodesDraggable).toBe(true);
    expect(setup('ec').result.current.nodesDraggable).toBe(false);
  });

  it('not under Browse Lock, and in the radial view only with Alt', () => {
    const { result } = setup('freeform');
    act(() => s().setLayoutMode('radial'));
    expect(result.current.nodesDraggable).toBe(false);
    act(() => {
      s().setLayoutMode('flow');
      s().setBrowseLocked(true);
    });
    expect(result.current.nodesDraggable).toBe(false);
  });

  it('not with Space held, which pans from anywhere, Alt or no Alt', () => {
    const { result } = setup('freeform');
    press('keydown', { key: 'Alt', altKey: true });
    press('keydown', { code: 'Space', key: ' ', altKey: true });
    expect(result.current.nodesDraggable).toBe(false);
    expect(result.current.spaceHeld).toBe(true);
    press('keyup', { code: 'Space', key: ' ' });
    expect(result.current.nodesDraggable).toBe(true);
  });

  it.each(['textarea', 'select'])('Space in a %s is not a pan', (tag) => {
    const { result } = setup('freeform');
    const field = document.body.appendChild(document.createElement(tag));
    press('keydown', { code: 'Space', key: ' ' }, field);
    field.remove();
    expect(result.current.spaceHeld).toBe(false);
  });

  it('Alt still works after a "?", and together with Ctrl', () => {
    const { result } = setup('crt');
    // Shift is let go first, so the release of "?" arrives as "/".
    press('keydown', { code: 'Slash', key: '?', shiftKey: true });
    press('keyup', { code: 'Slash', key: '/' });
    press('keydown', { key: 'Control', ctrlKey: true });
    press('keydown', { key: 'Alt', ctrlKey: true, altKey: true });
    expect(result.current.nodesDraggable).toBe(true);
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(result.current.nodesDraggable).toBe(false);
  });

  it('stays on when Alt is let go halfway', () => {
    const { result, c } = setup('crt');
    press('keydown', { key: 'Alt', altKey: true });
    act(() => result.current.onNodeDragChanges([move(c.id, 610, 10)]));
    press('keyup', { key: 'Alt' });
    expect(result.current.nodesDraggable).toBe(true);
  });
});

describe('useCardDrag — while dragging', () => {
  it('draws the card at the pointer without touching the document', () => {
    const { result, c } = setup('freeform');
    const before = s().doc;
    act(() => result.current.onNodeDragChanges([move(c.id, 700, 50)]));
    const card = result.current.nodes.find((n) => n.id === c.id);
    expect(card).toMatchObject({ position: { x: 700, y: 50 }, dragging: true });
    expect(s().doc).toBe(before);
  });

  it('ignores the arrow-key nudge React Flow proposes', () => {
    const { result, c, nodes } = setup('freeform');
    act(() => result.current.onNodeDragChanges([move(c.id, 605, 0, false)]));
    expect(result.current.nodes).toBe(nodes);
  });

  it('glows the arrow under an Alt-dragged card, not under a plain or a multi drag', () => {
    const { result, c, a, edge } = setup('crt');
    const card = rfNode(c.id, 0, 200);
    result.current.onNodeDrag(evt(true), card, [card]);
    expect(s().spliceTargetEdgeId).toBe(edge.id);
    result.current.onNodeDrag(evt(false), card, [card]);
    expect(s().spliceTargetEdgeId).toBeNull();
    result.current.onNodeDrag(evt(true), card, [card, rfNode(a.id, 0, 0)]);
    expect(s().spliceTargetEdgeId).toBeNull();
  });

  it('the glow follows Alt while the pointer rests', () => {
    const { result, c, edge } = setup('freeform');
    const card = rfNode(c.id, 0, 200);
    result.current.onNodeDrag(evt(false), card, [card]);
    press('keydown', { key: 'Alt', altKey: true });
    expect(s().spliceTargetEdgeId).toBe(edge.id);
    press('keyup', { key: 'Alt' });
    expect(s().spliceTargetEdgeId).toBeNull();
  });

  it('never offers a card its own arrow', () => {
    const { result, a } = setup('crt');
    const card = rfNode(a.id, 0, 200);
    result.current.onNodeDrag(evt(true), card, [card]);
    expect(s().spliceTargetEdgeId).toBeNull();
  });

  it('lets go when the release comes without an end event', () => {
    vi.useFakeTimers();
    const { result, c, nodes } = setup('freeform');
    act(() => result.current.onNodeDragChanges([move(c.id, 700, 50)]));
    act(() => {
      window.dispatchEvent(new MouseEvent('pointerup'));
      vi.runAllTimers();
    });
    expect(result.current.nodes).toBe(nodes);
  });
});

describe('useCardDrag — dropping', () => {
  it('Freeform: several cards stay where dropped, rounded, in one undo step', () => {
    const { result, a, c } = setup('freeform');
    const depth = s().past.length;
    const cards = [rfNode(a.id, 10.4, 20.6), rfNode(c.id, 700, 50)];
    act(() => result.current.onNodeDragStop(evt(), cards[0]!, cards));
    expect(positionOf(a.id)).toEqual({ x: 10, y: 21 });
    expect(positionOf(c.id)).toEqual({ x: 700, y: 50 });
    expect(s().past.length).toBe(depth + 1);
    act(() => s().undo());
    expect(positionOf(a.id)).toBeUndefined();
    expect(positionOf(c.id)).toBeUndefined();
  });

  it('two drops of one card are two undo steps', () => {
    const { result, c } = setup('freeform');
    for (const x of [700, 800]) {
      const card = rfNode(c.id, x, 0);
      act(() => result.current.onNodeDragStop(evt(), card, [card]));
    }
    act(() => s().undo());
    expect(positionOf(c.id)).toEqual({ x: 700, y: 0 });
  });

  it('a logic tree: a drop on nothing changes nothing', () => {
    const { result, c } = setup('crt');
    const before = s().doc;
    const card = rfNode(c.id, 900, 900);
    act(() => result.current.onNodeDragStop(evt(true), card, [card]));
    expect(s().doc).toBe(before);
  });

  it('Alt-drop on an arrow puts the card in between and clears its hand-placed spot', () => {
    const { result, a, b, c } = setup('freeform');
    act(() => s().setEntityPosition(c.id, { x: 600, y: 0 }));
    const card = rfNode(c.id, 0, 200);
    act(() => result.current.onNodeDragStop(evt(true), card, [card]));
    const pairs = Object.values(s().doc.edges).map((e) => [e.sourceId, e.targetId]);
    expect(pairs).toHaveLength(2);
    expect(pairs).toEqual(
      expect.arrayContaining([
        [a.id, c.id],
        [c.id, b.id],
      ])
    );
    expect(positionOf(c.id)).toBeUndefined();
    expect(s().spliceTargetEdgeId).toBeNull();
    act(() => s().undo());
    expect(positionOf(c.id)).toEqual({ x: 600, y: 0 });
    expect(Object.keys(s().doc.edges)).toHaveLength(1);
  });

  it('keeps the card at the drop when both neighbours were placed by hand', () => {
    const { result, a, b, c } = setup('freeform');
    act(() => s().setEntityPositions({ [a.id]: { x: 0, y: 0 }, [b.id]: { x: 0, y: 400 } }));
    const card = rfNode(c.id, 3.4, 200);
    act(() => result.current.onNodeDragStop(evt(true), card, [card]));
    expect(positionOf(c.id)).toEqual({ x: 3, y: 200 });
  });

  it('leaves the stored spot alone where it is not shown (radial view)', () => {
    const { result, c } = setup('freeform');
    act(() => {
      s().setEntityPosition(c.id, { x: 600, y: 0 });
      s().setLayoutMode('radial');
    });
    const card = rfNode(c.id, 0, 200);
    act(() => result.current.onNodeDragStop(evt(true), card, [card]));
    expect(Object.keys(s().doc.edges)).toHaveLength(2);
    expect(positionOf(c.id)).toEqual({ x: 600, y: 0 });
  });

  it('says so when the card loses its old arrows', () => {
    const { result, c } = setup('crt');
    const d = seedEntity('D');
    act(() => void s().connect(c.id, d.id));
    const card = rfNode(c.id, 0, 200);
    act(() => result.current.onNodeDragStop(evt(true), card, [card]));
    expect(s().toasts.at(-1)?.message).toMatch(/old arrows were removed/);
  });

  it('writes nothing if the lock went on during the drag', () => {
    const { result, c } = setup('freeform');
    act(() => s().setBrowseLocked(true));
    const card = rfNode(c.id, 700, 50);
    act(() => result.current.onNodeDragStop(evt(), card, [card]));
    expect(positionOf(c.id)).toBeUndefined();
  });
});

describe('overlayDrag', () => {
  it('lets go, and writes nothing, when the tab changes during the drag', () => {
    const { result, c, nodes, rerender } = setup('freeform');
    const original = s().activeDocId;
    act(() => result.current.onNodeDragChanges([move(c.id, 700, 50)]));
    // The copy holds the same card ids.
    act(() => s().duplicateTab(original));
    rerender();
    expect(s().activeDocId).not.toBe(original);
    expect(result.current.nodes).toBe(nodes);
    act(() => result.current.onNodeDragChanges([move(c.id, 720, 60)]));
    expect(result.current.nodes).toBe(nodes);
    const card = rfNode(c.id, 720, 60);
    act(() => result.current.onNodeDragStop(evt(), card, [card]));
    expect(positionOf(c.id)).toBeUndefined();
    expect(s().docs[original]?.entities[c.id]?.position).toBeUndefined();
  });

  it('is not fooled by a card id that names an Object method', () => {
    const nodes = [rfNode('a', 0, 0), rfNode('toString', 0, 200)];
    expect(overlayDrag(nodes, [], { a: { x: 5, y: 5 } }).nodes[1]).toBe(nodes[1]);
  });

  it('draws the routed arrow of a moving card straight to it and keeps every other object', () => {
    const nodes = [rfNode('a', 0, 0), rfNode('b', 0, 200), rfNode('c', 300, 0)];
    const route = { d: 'M0 0', waypoints: [] };
    const edges = [
      { id: 'ab', source: 'a', target: 'b', data: { route } },
      { id: 'bc', source: 'b', target: 'c', data: { route } },
    ] as unknown as TPEdge[];
    const out = overlayDrag(nodes, edges, { a: { x: 5, y: 5 } });
    expect(out.nodes[1]).toBe(nodes[1]);
    // From the bottom of the moved card to the top of the one below it.
    expect(out.edges[0]?.data?.route?.waypoints).toEqual([
      { x: 115, y: 77 },
      { x: 110, y: 200 },
    ]);
    expect(out.edges[1]).toBe(edges[1]);
  });
});
