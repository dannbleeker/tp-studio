/**
 * Session 135 / spec major gap #4 Phase 1B — entity-state propagation
 * engine.
 *
 * Pure function. Given a document, walk every entity and compute a
 * derived state from the incoming edges. Returns the derived map; the
 * caller decides whether to display it as-is, merge with the manual
 * `entity.state` override, or flag a conflict between the two.
 *
 * No mutation: the doc passed in is not modified. The result is a
 * plain record keyed by entity id, with every entity in the doc
 * present (entities with no incoming edges resolve to `'unknown'` —
 * propagation has nothing to say about them, the user's manual state
 * is the ground truth).
 *
 * Edge contribution model (per incoming edge):
 *   - Source state read from `entity.state` (manual override) if set,
 *     else from the derived map (recursive).
 *   - `weight: 'negative'` inverts true ↔ false; `'disputed'` /
 *     `'unknown'` pass through unchanged. Models counter-causal
 *     edges ("more X causes LESS Y").
 *   - `weight: 'zero'` contributes nothing — the edge declared itself
 *     a no-signal link.
 *   - `isBackEdge: true` skipped — the user flagged the edge as an
 *     intentional reinforcing loop; running propagation through it
 *     would loop forever and isn't what the user wanted to model.
 *   - `isMutualExclusion: true` skipped — EC-only marker, not a
 *     causal contribution.
 *
 * Junctor merge (across a single target's incoming edges):
 *   - `andGroupId` shared → AND-reduce:
 *       all-true → true; any-false → false;
 *       any-disputed (no-false) → disputed; else unknown.
 *   - `xorGroupId` shared → XOR-reduce:
 *       exactly-one-true → true; multiple-true → false;
 *       any-disputed → disputed; all-false → false; else unknown.
 *   - `orGroupId` shared OR no junctor at all (implicit OR) →
 *     OR-reduce:
 *       any-true → true; any-disputed (no-true) → disputed;
 *       all-false → false; else unknown.
 *
 * Each junctor group contributes a single OR-input at the top level —
 * mixing an AND-group with two standalone edges, for example, gives
 * three OR-inputs (one from the AND-group's AND-reduce, two from the
 * standalone edges).
 *
 * Cycle handling: each untagged loop (strongly connected component) starts
 * at `'unknown'` and is iterated to a bounded fixpoint, so it terminates and
 * the result is independent of entity order. Acyclic graphs aren't affected.
 *
 * **Manual override is NOT applied to the returned values.** The
 * caller has `entity.state` already, and is the only one who knows
 * whether to display the authored value, the propagated value, or
 * both side-by-side. `effectiveState()` is the canonical merge helper.
 */

import { isNonCausal } from './graph';
import type { Edge, EdgeWeight, Entity, EntityId, EntityState, TPDocument } from './types';

/**
 * Merge an entity's state with its propagated state. Precedence:
 *   1. speculative `overrides[id]` (Phase 1C what-if overlay), if set
 *   2. the authored manual `entity.state`, if set
 *   3. the propagated `derived[id]`
 *   4. `'unknown'`
 *
 * Returns `'unknown'` if the id isn't in the doc. The `overrides`
 * argument is optional — non-speculation callers omit it and get the
 * Phase 1B manual-wins behaviour unchanged.
 */
export function effectiveState(
  entity: Entity | undefined,
  derived: Record<string, EntityState>,
  overrides?: Record<string, EntityState>
): EntityState {
  if (!entity) return 'unknown';
  const ov = overrides?.[entity.id];
  if (ov) return ov;
  if (entity.state) return entity.state;
  return derived[entity.id] ?? 'unknown';
}

const AND_TIER = 'and' as const;
const OR_TIER = 'or' as const;
const XOR_TIER = 'xor' as const;
type JunctorTier = typeof AND_TIER | typeof OR_TIER | typeof XOR_TIER;

/** Reduce a list of state values via AND semantics. See module-level
 *  comment for the full table. */
function reduceAnd(values: EntityState[]): EntityState {
  if (values.length === 0) return 'unknown';
  if (values.includes('false')) return 'false';
  if (values.includes('disputed')) return 'disputed';
  if (values.every((v) => v === 'true')) return 'true';
  return 'unknown';
}

/** Reduce a list of state values via OR semantics. */
function reduceOr(values: EntityState[]): EntityState {
  if (values.length === 0) return 'unknown';
  if (values.includes('true')) return 'true';
  if (values.includes('disputed')) return 'disputed';
  if (values.every((v) => v === 'false')) return 'false';
  return 'unknown';
}

/** Reduce a list of state values via XOR semantics — exactly-one-true
 *  asserts true, anything else fails the junctor. */
function reduceXor(values: EntityState[]): EntityState {
  if (values.length === 0) return 'unknown';
  if (values.includes('disputed')) return 'disputed';
  const trues = values.filter((v) => v === 'true').length;
  if (trues === 1 && values.every((v) => v === 'true' || v === 'false')) return 'true';
  if (trues >= 2) return 'false';
  if (values.every((v) => v === 'false')) return 'false';
  return 'unknown';
}

/** Apply edge weight to a source state. `'negative'` flips true ↔
 *  false; `'zero'` returns `null` to signal "skip this contribution";
 *  anything else passes the state through unchanged. */
function applyWeight(source: EntityState, weight: EdgeWeight | undefined): EntityState | null {
  if (weight === 'zero') return null;
  if (weight !== 'negative') return source;
  if (source === 'true') return 'false';
  if (source === 'false') return 'true';
  return source;
}

/**
 * The shape `propagateStates` actually needs — just the entities + edges
 * maps. Accepting the narrow shape lets callers subscribe to only those
 * two store fields (instead of the full doc) before invoking the engine.
 */
export type PropagationInput = Pick<TPDocument, 'entities' | 'edges'>;

/**
 * Compute the derived (propagated) state for every entity.
 *
 * `overrides` (Phase 1C what-if overlay) is an optional map of
 * speculative states. When present, an overridden entity contributes
 * its speculative value downstream INSTEAD of its manual state or its
 * own propagated value — so the caller can ask "what cascades if this
 * assumption were false?" without touching the persisted doc. Omit it
 * for the plain Phase 1B pass. The returned map is still the pure
 * propagated value per node (the override is applied to downstream
 * *contributions*, not written back into the result) — pair it with
 * `effectiveState(entity, derived, overrides)` for display.
 */
/**
 * Session 135 / Perf #8 — per-edges-reference incoming-edge index.
 *
 * The engine's incoming map (back-edge / mutex filtered) only depends
 * on the edges map. The store's immutable updates give `doc.edges` a
 * new reference on every edge mutation, so a `WeakMap` keyed on it
 * returns the same filtered index across every `propagateStates` call
 * within a doc state — and across the manual pass, the speculation
 * overlay, action-eligibility, and the exporters that all re-invoke
 * the engine for the same edges. Old refs GC normally.
 */
const incomingIndexCache = new WeakMap<PropagationInput['edges'], Map<string, Edge[]>>();

const incomingIndex = (edgeMap: PropagationInput['edges']): Map<string, Edge[]> => {
  const cached = incomingIndexCache.get(edgeMap);
  if (cached) return cached;
  const incoming = new Map<string, Edge[]>();
  for (const e of Object.values(edgeMap)) {
    // Skip non-causal edges: back-edges (intentional loops) and
    // mutual-exclusion markers carry no propagation signal.
    if (e.isBackEdge || e.isMutualExclusion) continue;
    const list = incoming.get(e.targetId) ?? [];
    list.push(e);
    incoming.set(e.targetId, list);
  }
  incomingIndexCache.set(edgeMap, incoming);
  return incoming;
};

/**
 * Session 135 / Perf #7 — memoize the derived-state result for the
 * non-speculative path. Keyed on `(edges, entities)` references: a hit
 * means neither the topology nor any manual state changed, so the
 * propagated map is provably identical. The speculation overlay path
 * (`overrides` set) is interactive and already memoized at its hook
 * consumer (`usePropagatedStates`), so it skips this cache rather than
 * key on the per-keystroke overrides object.
 */
const propagationResultCache = new WeakMap<
  PropagationInput['edges'],
  WeakMap<PropagationInput['entities'], Record<EntityId, EntityState>>
>();

export function propagateStates(
  doc: PropagationInput,
  overrides?: Record<string, EntityState>
): Record<EntityId, EntityState> {
  const entities = doc.entities;

  // Fast path: no speculative overlay → consult the (edges, entities)
  // result cache before doing any work.
  if (!overrides) {
    const hit = propagationResultCache.get(doc.edges)?.get(entities);
    if (hit) return hit;
  }

  // Incoming-edge index (back-edge / mutex filtered), cached per edges
  // reference so repeated invocations within a doc state are O(1).
  const incoming = incomingIndex(doc.edges);

  const noteIds = new Set<string>();
  for (const e of Object.values(entities)) if (isNonCausal(e)) noteIds.add(e.id);

  const derived: Record<EntityId, EntityState> = {};

  function effective(id: string): EntityState {
    // Phase 1C — a speculative override outranks everything: it's the
    // hypothetical the user is exploring, so it flows downstream in
    // place of the entity's manual or propagated value.
    const ov = overrides?.[id];
    if (ov) return ov;
    const ent = Object.hasOwn(entities, id) ? entities[id] : undefined;
    if (!ent) return 'unknown';
    // Manual override wins when reading the source's contribution to
    // a downstream entity — propagation respects authored claims.
    if (ent.state) return ent.state;
    return derived[id as EntityId] ?? 'unknown';
  }

  /** One evaluation of a node from the current values of its sources. */
  function evaluate(id: string): EntityState {
    // A note's edge is a dotted "see also", not a cause (cf. `causalView`).
    // Filtered here, not in the index: that is cached per edges map, and
    // converting a card to a note doesn't change the edges.
    const inputs = noteIds.has(id)
      ? []
      : (incoming.get(id) ?? []).filter((ed) => !noteIds.has(ed.sourceId));
    if (inputs.length === 0) return 'unknown';

    // Group by junctor: AND / OR / XOR groups become one OR-input
    // each. Edges with no junctor are individual OR-inputs.
    const groups = new Map<string, { tier: JunctorTier; edges: Edge[] }>();
    const standalone: Edge[] = [];
    for (const ed of inputs) {
      if (ed.andGroupId) {
        const key = `and:${ed.andGroupId}`;
        const g = groups.get(key) ?? { tier: AND_TIER, edges: [] };
        g.edges.push(ed);
        groups.set(key, g);
      } else if (ed.xorGroupId) {
        const key = `xor:${ed.xorGroupId}`;
        const g = groups.get(key) ?? { tier: XOR_TIER, edges: [] };
        g.edges.push(ed);
        groups.set(key, g);
      } else if (ed.orGroupId) {
        const key = `or:${ed.orGroupId}`;
        const g = groups.get(key) ?? { tier: OR_TIER, edges: [] };
        g.edges.push(ed);
        groups.set(key, g);
      } else {
        standalone.push(ed);
      }
    }

    const orInputs: EntityState[] = [];
    for (const { tier, edges: groupEdges } of groups.values()) {
      const contribs: EntityState[] = [];
      for (const ed of groupEdges) {
        const src = effective(ed.sourceId);
        const c = applyWeight(src, ed.weight);
        if (c !== null) contribs.push(c);
      }
      if (contribs.length === 0) continue;
      const reduced =
        tier === AND_TIER
          ? reduceAnd(contribs)
          : tier === XOR_TIER
            ? reduceXor(contribs)
            : reduceOr(contribs);
      orInputs.push(reduced);
    }
    for (const ed of standalone) {
      const src = effective(ed.sourceId);
      const c = applyWeight(src, ed.weight);
      if (c !== null) orInputs.push(c);
    }

    return orInputs.length === 0 ? 'unknown' : reduceOr(orInputs);
  }

  /** Sources whose derived value `id` reads (authored values are constants). */
  const dependencies = (id: string): string[] =>
    (incoming.get(id) ?? [])
      .map((e) => e.sourceId as string)
      .filter((src) => Object.hasOwn(entities, src) && !entities[src]?.state && !overrides?.[src]);

  /**
   * Settle one strongly connected component, everything upstream being final.
   * A loop is iterated from all-'unknown' in synchronous rounds, so the answer
   * does not depend on the order of the entity keys. 'disputed' / XOR inside a
   * loop can oscillate, hence the bound; what still moves then is 'unknown'.
   */
  const settle = (component: string[]): void => {
    const members = new Set(component);
    for (const id of component) derived[id as EntityId] = 'unknown';
    let dirty: Iterable<string> = component;
    for (let round = 0; round <= 2 * component.length + 1; round++) {
      const changed: [string, EntityState][] = [];
      for (const id of dirty) {
        const next = evaluate(id);
        if (next !== derived[id as EntityId]) changed.push([id, next]);
      }
      if (changed.length === 0) break;
      const downstream = new Set<string>();
      for (const [id, value] of changed) {
        derived[id as EntityId] = value;
        for (const t of dependents.get(id) ?? []) if (members.has(t)) downstream.add(t);
      }
      dirty = downstream;
    }
    for (const id of [...dirty].filter((d) => evaluate(d) !== derived[d as EntityId])) {
      derived[id as EntityId] = 'unknown';
    }
  };

  const dependents = new Map<string, string[]>();
  for (const id of Object.keys(entities)) {
    for (const src of dependencies(id)) {
      const list = dependents.get(src) ?? [];
      list.push(id);
      dependents.set(src, list);
    }
  }

  // Tarjan's SCC over the dependency edges: it emits each component only after
  // everything it reads, so acyclic graphs cost one evaluation per node.
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const visit = (id: string): void => {
    const own = index.size;
    index.set(id, own);
    low.set(id, own);
    stack.push(id);
    onStack.add(id);
    for (const src of dependencies(id)) {
      if (!index.has(src)) visit(src);
      if (onStack.has(src)) low.set(id, Math.min(low.get(id) ?? own, low.get(src) ?? own));
    }
    if (low.get(id) !== own) return;
    const component = stack.splice(stack.lastIndexOf(id));
    for (const member of component) onStack.delete(member);
    settle(component);
  };
  for (const id of Object.keys(entities)) {
    if (!index.has(id)) visit(id);
  }

  // Memoize the non-speculative result against the (edges, entities)
  // references it was computed from.
  if (!overrides) {
    let byEntities = propagationResultCache.get(doc.edges);
    if (!byEntities) {
      byEntities = new WeakMap();
      propagationResultCache.set(doc.edges, byEntities);
    }
    byEntities.set(entities, derived);
  }

  return derived;
}
