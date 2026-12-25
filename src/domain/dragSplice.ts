import type { Point } from './edgeGeometry';

/**
 * Session 83 — geometry helpers for the drag-to-splice gesture.
 *
 * Given a drop point (in canvas coordinates) and the drawn polylines of
 * the edges, find the edge that runs closest to the drop point. Used by
 * `useCardDrag`: when the user Alt-drops an entity, we ask "is this entity
 * close enough to an edge body to splice into it?"
 *
 * Pulled into its own module so the math is unit-testable without
 * mounting React Flow.
 */

// Canonical `Point` lives in `edgeGeometry`; re-exported here so this module's
// public signatures (`pointToSegmentDistanceSq`, `findSpliceTargetEdge`) keep their
// existing `Point` export surface.
export type { Point };

/**
 * Squared distance from point `p` to the line segment running from `a`
 * to `b`. Squared (not the actual distance) because callers compare it
 * to a tolerance squared — avoids the sqrt on every check.
 *
 * Exported for direct test coverage of the geometry edge cases.
 */
export const pointToSegmentDistanceSq = (p: Point, a: Point, b: Point): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    // Degenerate segment — `a` and `b` are the same point.
    const px = p.x - a.x;
    const py = p.y - a.y;
    return px * px + py * py;
  }
  // Parametric `t` along ab; clamp to [0, 1] so we measure to the
  // segment, not the infinite line.
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  const dxp = p.x - projX;
  const dyp = p.y - projY;
  return dxp * dxp + dyp * dyp;
};

type EdgePolyline = { id: string; points: readonly Point[] };

/** Squared distance from `p` to the nearest segment of a polyline. */
const polylineDistanceSq = (p: Point, points: readonly Point[]): number => {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (a && b) best = Math.min(best, pointToSegmentDistanceSq(p, a, b));
  }
  return best;
};

/**
 * The id of the edge whose drawn polyline runs closest to `point`, or `null`
 * when none is within `tolerance`. The caller leaves out edges that can't take
 * the card (its own, bundled ones).
 */
export const findSpliceTargetEdge = (opts: {
  point: Point;
  candidates: readonly EdgePolyline[];
  tolerance: number;
}): string | null => {
  let best: { id: string; distanceSq: number } | null = null;
  for (const { id, points } of opts.candidates) {
    const distanceSq = polylineDistanceSq(opts.point, points);
    if (distanceSq > opts.tolerance * opts.tolerance) continue;
    if (best === null || distanceSq < best.distanceSq) best = { id, distanceSq };
  }
  return best?.id ?? null;
};

/**
 * Every edge whose rendered polyline passes within `tolerance` of `point` (flow
 * coords). Unlike {@link findSpliceTargetEdge} (the single nearest), this returns
 * ALL hits — the canvas edge-picker (#1) uses it to enumerate a click that lands
 * on a stack of overlapping edges so the user can choose which one to select.
 *
 * Each candidate carries its already-resolved polyline (`points`): the smart
 * router's waypoints when present, else a straight `[source, target]` pair. Order
 * of the returned ids follows `candidates`. Exported for direct test coverage.
 */
export const findOverlappingEdgeIds = (opts: {
  point: Point;
  candidates: readonly EdgePolyline[];
  tolerance: number;
}): string[] => {
  const toleranceSq = opts.tolerance * opts.tolerance;
  return opts.candidates
    .filter(({ points }) => polylineDistanceSq(opts.point, points) <= toleranceSq)
    .map(({ id }) => id);
};
