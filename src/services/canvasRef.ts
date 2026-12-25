import type { ReactFlowInstance } from '@xyflow/react';
import type { AnyTPNode, TPEdge, TPNode } from '@/components/canvas/edges/flow-types';
import type { Point } from '@/domain/edgeGeometry';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';

// The active React Flow instance, parameterized with our concrete node and
// edge types. Set on RF onInit, cleared on canvas unmount. Lets command-palette
// actions and exporters reach into the live canvas from outside React.
type TPFlow = ReactFlowInstance<AnyTPNode, TPEdge>;

let cached: TPFlow | null = null;

export const setCanvasInstance = (instance: TPFlow | null): void => {
  cached = instance;
};

export const getCanvasInstance = (): TPFlow | null => cached;

/** Returns only entity (`tp`) nodes — group nodes are filtered out. */
export const getCanvasNodes = (): TPNode[] =>
  (cached?.getNodes() ?? []).filter((n): n is TPNode => n.type === 'tp');

/**
 * Session 136 + 137 — junctor hover ref. JunctorOverlay paints the
 * AND / OR / XOR circles below each target; when the user is
 * connection-dragging and hovers over a junctor, the overlay writes
 * the junctor's group id here and `useGraphMutations.onConnectEnd`
 * reads it after the hovered-edge check fails. Set to
 * `{ groupId, kind }` to enable the drop-on-junctor gesture; cleared
 * on mouseLeave so a stale hover from a prior drag doesn't trigger on
 * the next.
 *
 * `kind` rides along so the receiver can route to the correct
 * `addCoCauseToEdge(edge, source, kind)` invocation + emit the right
 * toast wording. All three kinds (AND added Session 136; OR + XOR
 * added Session 137) dispatch through the same code path; the kind
 * is mapped to the matching `*GroupId` field on `TPEdgeData`.
 */
export type HoveredJunctor = { groupId: string; kind: 'AND' | 'OR' | 'XOR' };
let hoveredJunctor: HoveredJunctor | null = null;
export const setHoveredJunctor = (value: HoveredJunctor | null): void => {
  hoveredJunctor = value;
};
export const getHoveredJunctor = (): HoveredJunctor | null => hoveredJunctor;

export const getSelectedEdges = (): TPEdge[] =>
  cached?.getEdges().filter((e) => e.selected === true) ?? [];

const PATH_SAMPLES = 16;

/** Points along an edge's rendered path. The SVG lives inside the viewport
 *  transform, so its own coordinates are flow space. `null` without a layout
 *  engine (tests) or before the edge has painted. */
const sampleDrawnPath = (path: SVGPathElement | null | undefined): Point[] | null => {
  if (typeof path?.getTotalLength !== 'function') return null;
  const length = path.getTotalLength();
  if (!(length > 0)) return null;
  return Array.from({ length: PATH_SAMPLES + 1 }, (_, i) => {
    const { x, y } = path.getPointAtLength((length * i) / PATH_SAMPLES);
    return { x, y };
  });
};

/**
 * Flow-space hit geometry for every rendered edge — its smart-routed polyline
 * (`data.route.waypoints`) when present, else points along the curve on screen
 * (junctor arrows, radial view, direct routing), else a straight line between its
 * source and target node centres. The canvas edge-picker (#1) hit-tests a click against
 * these to enumerate overlapping edges. Empty when the instance isn't ready.
 */
export const getEdgeHitCandidates = (): { id: string; points: Point[] }[] => {
  if (!cached) return [];
  const centerById = new Map<string, Point>();
  for (const n of cached.getNodes()) {
    const w = n.measured?.width ?? n.width ?? 0;
    const h = n.measured?.height ?? n.height ?? 0;
    centerById.set(n.id, { x: n.position.x + w / 2, y: n.position.y + h / 2 });
  }
  const wrappers = new Map<string | undefined, HTMLElement>();
  for (const el of document.querySelectorAll<HTMLElement>('.react-flow__edge')) {
    wrappers.set(el.dataset.id, el);
  }
  const drawnPathOf = (id: string) =>
    wrappers.get(id)?.querySelector<SVGPathElement>('path.react-flow__edge-path');
  const out: { id: string; points: Point[] }[] = [];
  for (const e of cached.getEdges()) {
    const waypoints = e.data?.route?.waypoints;
    if (waypoints && waypoints.length >= 2) {
      out.push({ id: e.id, points: waypoints.map((p) => ({ x: p.x, y: p.y })) });
      continue;
    }
    const drawn = sampleDrawnPath(drawnPathOf(e.id));
    if (drawn) {
      out.push({ id: e.id, points: drawn });
      continue;
    }
    const s = centerById.get(e.source);
    const t = centerById.get(e.target);
    if (s && t) out.push({ id: e.id, points: [s, t] });
  }
  return out;
};

/**
 * Session 95 — viewport-coords bounding rect of the current selection.
 *
 * Used by the SelectionToolbar to anchor itself above whatever the
 * user has selected. Returns the union bounding box of the selected
 * entity nodes (group / edge selections fall back to the group / edge
 * endpoints) in CSS viewport coordinates.
 *
 * **DOM-first.** Phase 2's first attempt computed coords by feeding
 * React Flow's `getNodesBounds()` into `flowToScreenPosition()`. That
 * path turned out to race in Playwright on a fresh canvas — the RF
 * viewport transform wasn't fully measured by the time the toolbar
 * tried to position itself, so `flowToScreenPosition` returned NaN-ish
 * values and the toolbar effectively rendered off-screen.
 *
 * The DOM is the source of truth for "where is this element on
 * screen." Each TPNode carries `data-component="tp-node"` and a
 * `data-id={entity.id}` attribute (already used by the e2e splice
 * tests), so we can `querySelector` the selected nodes and union
 * their `getBoundingClientRect()` directly. No transform math
 * required, no race against React Flow's measure pass.
 *
 * Returns `null` when:
 *   - the React Flow instance hasn't initialised yet
 *   - nothing is selected
 *   - the selected elements aren't yet in the DOM (one render tick
 *     after the selection lands — the toolbar's effect retries)
 *
 * **Selection source.** Reads `selection.ids` from the zustand store
 * (canonical source), not React Flow's `n.selected` flag (one tick
 * behind our store as the prop reconciles).
 */
export const getSelectionViewportRect = (): DOMRect | null => {
  if (typeof document === 'undefined') return null;
  if (!cached) return null;
  const state = useDocumentStore.getState();
  const sel = state.selection;
  const ids = collectSelectionEntityIds(state, sel);
  if (ids.length === 0) return null;
  return unionRectsByEntityIds(ids);
};

/**
 * Map a Selection union into the entity ids the toolbar wants to
 * anchor on:
 *   - entities: the entity ids themselves
 *   - groups: the group's id (group nodes carry the same id)
 *   - edges: the endpoint entity ids (we anchor across the edge)
 */
const collectSelectionEntityIds = (
  state: ReturnType<typeof useDocumentStore.getState>,
  sel: ReturnType<typeof useDocumentStore.getState>['selection']
): string[] => {
  if (sel.kind === 'entities') return [...sel.ids];
  if (sel.kind === 'groups') return [...sel.ids];
  if (sel.kind === 'edges') {
    const endpointIds = new Set<string>();
    for (const edgeId of sel.ids) {
      const edge = currentDoc(state).edges[edgeId];
      if (edge) {
        endpointIds.add(edge.sourceId);
        endpointIds.add(edge.targetId);
      }
    }
    return Array.from(endpointIds);
  }
  return [];
};

/**
 * Look up the DOM nodes that represent the given entity ids and
 * return their union bounding rect. React Flow renders each TPNode
 * inside a `.react-flow__node[data-id]` wrapper; we target the
 * wrapper since it holds the canonical screen geometry.
 */
const unionRectsByEntityIds = (entityIds: string[]): DOMRect | null => {
  const rects: DOMRect[] = [];
  for (const id of entityIds) {
    // Quote the id for CSS — entity ids are nanoid-style URL-safe,
    // but defensive quoting is cheap insurance against any future
    // id scheme that includes punctuation.
    const escaped = id.replace(/"/g, '\\"');
    const el = document.querySelector(`.react-flow__node[data-id="${escaped}"]`);
    if (el) rects.push((el as HTMLElement).getBoundingClientRect());
  }
  if (rects.length === 0) return null;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const r of rects) {
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  return new DOMRect(left, top, right - left, bottom - top);
};
