import type { LayoutMode } from '@/store/uiSlice/types';
import { pinnedEntities } from './graph';
import { effectiveLayoutMode } from './layoutStrategy';
import type { DiagramType, TPDocument } from './types';

/**
 * Hand placement on top of the automatic layout (Freeform only).
 *
 * A Freeform diagram is a board as much as a graph, so a dragged card keeps the
 * spot it was dropped on (`Entity.position`) while every other card stays where
 * the layout engine puts it. The logic trees don't get this: there, height IS
 * the cause-and-effect order, and a hand-moved card would say something the
 * arrows don't.
 */

type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Rect = Point & Size;

/** True when a dragged card keeps its place. The radial view draws its own rings
 *  and ignores hand placement, as it does for every other diagram type. */
export const allowsHandPlacement = (diagramType: DiagramType, mode: LayoutMode): boolean =>
  diagramType === 'freeform' && effectiveLayoutMode(diagramType, mode) === 'flow';

/** Clear space left around an automatic card that had to step aside. */
const CLEARANCE = 16;

const collides = (a: Rect, b: Rect, gap: number): boolean =>
  a.x < b.x + b.width + gap &&
  b.x < a.x + a.width + gap &&
  a.y < b.y + b.height + gap &&
  b.y < a.y + a.height + gap;

/** No card needs to be further out than this, and beyond it the arithmetic of the
 *  camera and the arrows falls apart. */
const LIMIT = 1_000_000;
const clamp = (n: number): number => Math.min(LIMIT, Math.max(-LIMIT, n));

/** Side of a grid square: about one card, so a look-up meets a handful of cards. */
const CELL = 256;

/** Cards by grid square. Testing every card against every other one froze the tab
 *  for seconds on a board with thousands of cards. */
const createCardGrid = () => {
  const cells = new Map<string, Map<string, Rect>>();
  // Clamped, because counting up from a number like 1e300 never gets anywhere.
  const cellOf = (n: number) => Math.floor(clamp(n) / CELL);
  const eachCell = (r: Rect, gap: number, visit: (key: string) => void) => {
    const right = cellOf(r.x + r.width + gap);
    const bottom = cellOf(r.y + r.height + gap);
    for (let cx = cellOf(r.x - gap); cx <= right; cx++) {
      for (let cy = cellOf(r.y - gap); cy <= bottom; cy++) visit(`${cx},${cy}`);
    }
  };
  return {
    add: (id: string, r: Rect) =>
      eachCell(r, 0, (key) => {
        const cell = cells.get(key) ?? new Map<string, Rect>();
        cells.set(key, cell.set(id, r));
      }),
    remove: (id: string, r: Rect) => eachCell(r, 0, (key) => cells.get(key)?.delete(id)),
    /** The cards within `gap` of `r`. A card spanning squares can come up twice. */
    near: (r: Rect, gap: number): Rect[] => {
      const found: Rect[] = [];
      eachCell(r, gap, (key) => {
        for (const o of cells.get(key)?.values() ?? []) if (collides(r, o, gap)) found.push(o);
      });
      return found;
    },
  };
};
type CardGrid = ReturnType<typeof createCardGrid>;

/**
 * Slide `rect` right, left, down or up until nothing is in its way, or until it
 * has gone `limit` far (null). Each step clears every card now in the way, in
 * whole pixels, and a step that gets nowhere ends the slide: the coordinates come
 * from files other people made, and a rounding error must not loop for ever.
 */
const slideClear = (
  rect: Rect,
  grid: CardGrid,
  axis: 'x' | 'y',
  dir: 1 | -1,
  limit: number
): Rect | null => {
  const extent = axis === 'x' ? 'width' : 'height';
  const cur = { ...rect };
  while (Math.abs(cur[axis] - rect[axis]) < limit) {
    const blockers = grid.near(cur, CLEARANCE);
    if (blockers.length === 0) return cur;
    let next = cur[axis];
    for (const o of blockers) {
      next =
        dir === 1
          ? Math.max(next, Math.ceil(o[axis] + o[extent] + CLEARANCE))
          : Math.min(next, Math.floor(o[axis] - rect[extent] - CLEARANCE));
    }
    if (next === cur[axis]) return cur;
    cur[axis] = next;
  }
  return null;
};

/** Ways an automatic card can step aside; the first of equals wins. */
const SLIDES = [
  ['y', 1],
  ['y', -1],
  ['x', 1],
  ['x', -1],
] as const;

/**
 * Lay the hand-placed positions over the automatic ones. The automatic layout is
 * computed as if nothing had been moved, so dropping a card leaves the rest of
 * the diagram still. The exception is an automatic card that would sit under a
 * hand-placed one: it steps aside to the nearest free spot, or a card added
 * later could land invisibly behind one the user placed.
 */
export const applyHandPlacement = (
  doc: TPDocument,
  auto: Record<string, Point>,
  sizeOf: (id: string) => Size
): Record<string, Point> => {
  const out: Record<string, Point> = { ...auto };
  const rects = new Map<string, Rect>(
    Object.entries(auto).map(([id, p]) => [id, { ...p, ...sizeOf(id) }])
  );
  const placed = new Map<string, Rect>();
  for (const { id, position } of pinnedEntities(doc)) {
    // Hidden cards (collapsed, archived, outside the hoist) take no space.
    const rect = rects.get(id);
    if (!position || !rect) continue;
    out[id] = { x: clamp(position.x), y: clamp(position.y) };
    placed.set(id, { ...rect, ...out[id] });
    rects.set(id, { ...rect, ...out[id] });
  }
  if (placed.size === 0) return auto;

  const placedGrid = createCardGrid();
  for (const [id, r] of placed) placedGrid.add(id, r);
  const grid = createCardGrid();
  for (const [id, r] of rects) grid.add(id, r);
  for (const id of Object.keys(auto)) {
    const rect = rects.get(id);
    if (!rect || placed.has(id) || placedGrid.near(rect, 0).length === 0) continue;
    grid.remove(id, rect);
    let best: Rect | null = null;
    let travel = Number.POSITIVE_INFINITY;
    for (const [axis, dir] of SLIDES) {
      const spot = slideClear(rect, grid, axis, dir, travel);
      if (!spot) continue;
      const distance = Math.abs(spot[axis] - rect[axis]);
      if (distance >= travel) continue;
      best = spot;
      travel = distance;
    }
    const next = best ?? rect;
    out[id] = { x: next.x, y: next.y };
    grid.add(id, next);
  }
  return out;
};
