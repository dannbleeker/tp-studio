import type { Node, NodeChange } from '@xyflow/react';
import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { NODE_MIN_HEIGHT, NODE_WIDTH } from '@/domain/constants';
import { findSpliceTargetEdge } from '@/domain/dragSplice';
import { sideBezierSegment } from '@/domain/edgeRouting';
import { selectEdgeSides } from '@/domain/edgeSides';
import { allowsHandPlacement } from '@/domain/handPlacement';
import { LAYOUT_STRATEGY } from '@/domain/layoutStrategy';
import type { TPDocument } from '@/domain/types';
import { useIsCoarsePointer } from '@/hooks/useMediaQuery';
import { guardWriteOrToast } from '@/services/browseLock';
import { getEdgeHitCandidates } from '@/services/canvasRef';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import type { AnyTPNode, TPEdge } from '../edges/flow-types';
import { useHeldKeys } from './useHeldKeys';

/** How close (flow units) a card's centre must come to an arrow to go into it. */
const SPLICE_TOLERANCE = 40;

/** Pointer travel (px) before a press on a card counts as a drag. Without slack,
 *  an unsteady click would place the card by hand. */
export const DRAG_THRESHOLD_PX = 5;

type DragPositions = Readonly<Record<string, { x: number; y: number }>>;

const centreOf = (n: AnyTPNode) => ({
  x: n.position.x + (n.width ?? NODE_WIDTH) / 2,
  y: n.position.y + (n.height ?? NODE_MIN_HEIGHT) / 2,
});

/** The arrow a dragged card would go into: the nearest one as DRAWN, routed
 *  bends included, that isn't one of the card's own. */
const spliceTargetFor = (
  doc: TPDocument,
  card: AnyTPNode,
  drawn: ReturnType<typeof getEdgeHitCandidates>
): string | null => {
  const candidates = drawn.filter(({ id }) => {
    // A collapsed group's bundled arrow stands for several; there is no one
    // arrow to go into.
    const edge = Object.hasOwn(doc.edges, id) ? doc.edges[id] : undefined;
    return edge && edge.sourceId !== card.id && edge.targetId !== card.id;
  });
  return findSpliceTargetEdge({
    point: centreOf(card),
    candidates,
    tolerance: SPLICE_TOLERANCE,
  });
};

const spliceCard = (
  doc: TPDocument,
  cardId: string,
  edgeId: string,
  at: { x: number; y: number }
) => {
  const s = useDocumentStore.getState();
  const edge = doc.edges[edgeId];
  if (!edge) return;
  // The card normally goes back to its automatic place between its two new
  // neighbours. When both of those were placed by hand, the layout engine knows
  // nothing of the gap between them, so the card stays where it was dropped.
  // Where positions aren't shown, a stored one is left alone.
  const shown = allowsHandPlacement(doc.diagramType, s.layoutMode);
  const betweenPlaced =
    doc.entities[edge.sourceId]?.position !== undefined &&
    doc.entities[edge.targetId]?.position !== undefined;
  const lostArrows = Object.values(doc.edges).some(
    (e) => e.sourceId === cardId || e.targetId === cardId
  );
  const place = betweenPlaced ? { x: Math.round(at.x), y: Math.round(at.y) } : null;
  if (!s.spliceEntityIntoEdge(cardId, edgeId, shown ? place : undefined)) return;
  s.showToast(
    'success',
    lostArrows
      ? 'Card moved into the arrow. Its old arrows were removed.'
      : 'Card moved into the arrow.'
  );
};

const boxOf = (n: AnyTPNode) => ({
  ...n.position,
  width: n.width ?? NODE_WIDTH,
  height: n.height ?? NODE_MIN_HEIGHT,
});

/** The plain curve between two cards. Going round other cards waits for the drop:
 *  the router is too slow to run on every pointer move. */
const directRoute = (source: AnyTPNode, target: AnyTPNode) => {
  const s = selectEdgeSides({
    sourceBox: boxOf(source),
    targetBox: boxOf(target),
    axis: 'vertical',
    obstacles: [],
  });
  return {
    d: sideBezierSegment(s.sourceAnchor, s.sourceSide, s.targetAnchor, s.targetSide),
    waypoints: [s.sourceAnchor, s.targetAnchor],
  };
};

/** Draw the dragged cards at the pointer, with their routed arrows following. */
export const overlayDrag = (
  nodes: AnyTPNode[],
  edges: TPEdge[],
  drag: DragPositions | null
): { nodes: AnyTPNode[]; edges: TPEdge[] } => {
  if (!drag) return { nodes, edges };
  const moved = (id: string) => Object.hasOwn(drag, id);
  const drawn = nodes.map((n) => {
    const position = moved(n.id) ? drag[n.id] : undefined;
    // Above its neighbours, so it stays in sight while it crosses them.
    return position ? { ...n, position, dragging: true, zIndex: 1 } : n;
  });
  const byId = new Map(drawn.map((n) => [n.id, n]));
  return {
    nodes: drawn,
    edges: edges.map((e) => {
      if (!e.data?.route || !(moved(e.source) || moved(e.target))) return e;
      const [source, target] = [byId.get(e.source), byId.get(e.target)];
      if (!source || !target) return e;
      return { ...e, data: { ...e.data, route: directRoute(source, target) } };
    }),
  };
};

/**
 * Dragging cards with the mouse.
 *
 *   - Freeform (flow view): the card stays where it is dropped, on top of the
 *     automatic layout of the rest. A selection moves together. One drop is one
 *     undo step.
 *   - Alt + drag, in every diagram but the Cloud: drop a card on an arrow and it
 *     goes in between. Anywhere else in a logic tree it springs back, because
 *     those trees lay themselves out.
 *
 * Off under Browse Lock, and on touch, where dragging moves the canvas.
 *
 * React Flow runs controlled, so it only PROPOSES positions; `drag` holds them
 * for the length of the gesture and nothing reaches the document before the drop.
 */
export const useCardDrag = (doc: TPDocument, settledNodes: AnyTPNode[], settledEdges: TPEdge[]) => {
  const layoutMode = useDocumentStore((s) => s.layoutMode);
  const locked = useDocumentStore((s) => s.browseLocked);
  const isCoarse = useIsCoarsePointer();
  // Space + drag pans, also when it starts on a card.
  const { alt: altHeld, space: spaceHeld } = useHeldKeys();
  const [drag, setDrag] = useState<DragPositions | null>(null);

  const canDrag = !locked && !isCoarse && LAYOUT_STRATEGY[doc.diagramType] !== 'manual';
  const nodesDraggable =
    canDrag &&
    // A drag already under way must stay enabled when Alt is let go: React Flow
    // drops the gesture without an end event otherwise.
    (drag !== null ||
      (!spaceHeld && (allowsHandPlacement(doc.diagramType, layoutMode) || altHeld)));

  const { nodes, edges } = useMemo(
    () => overlayDrag(settledNodes, settledEdges, drag),
    [settledNodes, settledEdges, drag]
  );

  // The document the gesture began in. Tabs can be switched by keyboard while a
  // card is held, and a duplicated tab holds the same card ids: neither the card
  // nor the drop may land in it.
  const dragDocId = useRef<string | null>(null);
  const inDragDoc = useCallback(
    () => currentDoc(useDocumentStore.getState()).id === dragDocId.current,
    []
  );

  const lastDrag = useRef<{ card: Node; cards: Node[] } | null>(null);
  const endDrag = useCallback(() => {
    lastDrag.current = null;
    setDrag(null);
    useDocumentStore.getState().setSpliceTargetEdge(null);
  }, []);

  // React Flow sends no end event when the card vanishes mid-drag (undo, delete).
  // `pointerup` always comes (d3 swallows the `mouseup`); it comes BEFORE a normal
  // drop, hence the delay.
  const dragging = drag !== null;
  // Measured once per gesture: only the card's own arrows move during it.
  const drawnEdges = useRef<ReturnType<typeof getEdgeHitCandidates> | null>(null);
  useEffect(() => {
    if (!dragging) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onRelease = () => {
      timer = setTimeout(endDrag, 50);
    };
    window.addEventListener('pointerup', onRelease, true);
    window.addEventListener('blur', onRelease);
    return () => {
      clearTimeout(timer);
      drawnEdges.current = null;
      window.removeEventListener('pointerup', onRelease, true);
      window.removeEventListener('blur', onRelease);
    };
  }, [dragging, endDrag]);

  useEffect(() => {
    if (dragDocId.current !== null && dragDocId.current !== doc.id) endDrag();
  }, [doc.id, endDrag]);

  const onNodeDragStart = useCallback(() => {
    dragDocId.current = currentDoc(useDocumentStore.getState()).id;
  }, []);

  const onNodeDragChanges = useCallback(
    (changes: NodeChange<AnyTPNode>[]) => {
      // `dragging: true` marks a real pointer drag. React Flow also proposes moves
      // for arrow keys on a selected card; those keys walk the diagram here.
      const moves = changes.flatMap((c) =>
        c.type === 'position' && c.dragging === true && c.position
          ? [[c.id, c.position] as const]
          : []
      );
      if (moves.length > 0 && inDragDoc())
        setDrag((cur) => ({ ...cur, ...Object.fromEntries(moves) }));
    },
    [inDragDoc]
  );

  const spliceTarget = useCallback((live: TPDocument, card: Node) => {
    drawnEdges.current ??= getEdgeHitCandidates();
    return spliceTargetFor(live, card as AnyTPNode, drawnEdges.current);
  }, []);

  // Light up the arrow a drop would go into. Alt can go down or up while the
  // pointer rests, so `lastDrag` is kept to look again.
  const highlight = useCallback(
    (alt: boolean) => {
      if (!lastDrag.current || !inDragDoc()) return;
      const { card, cards } = lastDrag.current;
      const s = useDocumentStore.getState();
      s.setSpliceTargetEdge(alt && cards.length === 1 ? spliceTarget(currentDoc(s), card) : null);
    },
    [inDragDoc, spliceTarget]
  );
  useEffect(() => highlight(altHeld), [highlight, altHeld]);

  const onNodeDrag = useCallback(
    (e: ReactMouseEvent, card: Node, cards: Node[]) => {
      lastDrag.current = { card, cards };
      highlight(e.altKey);
    },
    [highlight]
  );

  const onNodeDragStop = useCallback(
    (e: ReactMouseEvent, card: Node, cards: Node[]) => {
      endDrag();
      const s = useDocumentStore.getState();
      const live = currentDoc(s);
      if (!inDragDoc()) return;
      const dropped = cards.filter((n) => Object.hasOwn(live.entities, n.id));
      if (dropped.length === 0 || !guardWriteOrToast()) return;
      if (e.altKey && dropped.length === 1) {
        const target = spliceTarget(live, card);
        if (target) {
          spliceCard(live, card.id, target, card.position);
          return;
        }
      }
      if (!allowsHandPlacement(live.diagramType, s.layoutMode)) return;
      s.setEntityPositions(Object.fromEntries(dropped.map((n) => [n.id, n.position])));
    },
    [endDrag, inDragDoc, spliceTarget]
  );

  return {
    nodes,
    edges,
    nodesDraggable,
    dragging,
    spaceHeld,
    onNodeDragStart,
    onNodeDragChanges,
    onNodeDrag,
    onNodeDragStop,
  };
};
