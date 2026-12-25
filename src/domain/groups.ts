import type { Group, TPDocument } from './types';

/**
 * Pure helpers over the `doc.groups` map. None of these mutate; they all
 * derive sets of ids or boolean queries from the snapshot they're given.
 * Layout, collapse / expand, hoist, and cycle detection all consume them.
 */

/**
 * Narrow shape for the membership helpers — anything with a `groups`
 * map. Lets callers that only hold `doc.groups` (e.g. the Breadcrumb,
 * which subscribes to that slice rather than the whole doc) reuse the
 * same cached reverse index. A full `TPDocument` satisfies it.
 */
export type GroupsHost = Pick<TPDocument, 'groups'>;

/**
 * Session 135 / Perf #28 — WeakMap-cached `memberId → parent group`
 * reverse index, keyed on `doc.groups`. `findParentGroup` was an O(G)
 * scan (`.some(includes)`) and `ancestorChain` called it in a loop →
 * O(G²) per ancestor walk; the walk runs per-emission (collapse
 * projection) and in the always-mounted Breadcrumb. One pass per
 * groups-reference builds the index; lookups are then O(1). The store's
 * immutable updates give `doc.groups` a fresh reference on any group
 * mutation, so the cache invalidates exactly when membership changes.
 */
const parentIndexCache = new WeakMap<TPDocument['groups'], Map<string, Group>>();

const parentIndex = (doc: GroupsHost): Map<string, Group> => {
  const cached = parentIndexCache.get(doc.groups);
  if (cached) return cached;
  const index = new Map<string, Group>();
  for (const g of Object.values(doc.groups)) {
    for (const memberId of g.memberIds) index.set(memberId, g);
  }
  parentIndexCache.set(doc.groups, index);
  return index;
};

/** The group (if any) that directly contains `memberId` — entity OR group. */
export const findParentGroup = (doc: GroupsHost, memberId: string): Group | undefined =>
  parentIndex(doc).get(memberId);

/**
 * Ordered ancestor chain: from the direct parent up to the outermost group.
 * Empty when `memberId` is at the root or unknown.
 */
export const ancestorChain = (doc: GroupsHost, memberId: string): Group[] => {
  const chain: Group[] = [];
  let cur: string | undefined = memberId;
  const seen = new Set<string>();
  while (cur) {
    if (seen.has(cur)) break; // defensive — should be impossible after cycle guard
    seen.add(cur);
    const parent = findParentGroup(doc, cur);
    if (!parent) break;
    chain.push(parent);
    cur = parent.id;
  }
  return chain;
};

/**
 * Every member id reachable from `groupId`, including nested groups.
 *
 * Session 108 / Tier 3 — WeakMap-cached on `doc.groups`. The groups
 * map gets a new reference on any group mutation (immutable update
 * pattern), so the cache invalidates exactly when it needs to. Called
 * from `useGraphNodeEmission` (per-emission), the hoist scope check,
 * and group-mutation actions — all of which can be queried multiple
 * times per render frame for the same `(doc, groupId)`.
 */
const descendantIdsCache = new WeakMap<TPDocument['groups'], Map<string, Set<string>>>();

export const descendantIds = (doc: GroupsHost, groupId: string): Set<string> => {
  let inner = descendantIdsCache.get(doc.groups);
  if (!inner) {
    inner = new Map<string, Set<string>>();
    descendantIdsCache.set(doc.groups, inner);
  }
  const cached = inner.get(groupId);
  if (cached !== undefined) return cached;
  const out = new Set<string>();
  const stack: string[] = [groupId];
  while (stack.length) {
    const cur = stack.pop()!;
    // `hasOwn`: an imported member id "toString" is not a nested group.
    const g = Object.hasOwn(doc.groups, cur) ? doc.groups[cur] : undefined;
    if (!g) continue;
    for (const m of g.memberIds) {
      if (out.has(m)) continue;
      out.add(m);
      stack.push(m);
    }
  }
  inner.set(groupId, out);
  return out;
};

/**
 * Session 135 / Perf #40 — number of *entity* (not nested-group)
 * members under `groupId`, transitively. The collapsed-root card needs
 * this count every emission; previously it was
 * `[...descendantIds(doc, groupId)].filter((m) => doc.entities[m]).length`
 * — a fresh array spread + filter allocated per collapsed root per
 * render frame. Cached on `doc.groups` (membership) AND `doc.entities`
 * (which ids resolve to entities), so it invalidates on either change.
 */
const descendantEntityCountCache = new WeakMap<
  TPDocument['groups'],
  WeakMap<TPDocument['entities'], Map<string, number>>
>();

export const descendantEntityCount = (doc: TPDocument, groupId: string): number => {
  let byEntities = descendantEntityCountCache.get(doc.groups);
  if (!byEntities) {
    byEntities = new WeakMap();
    descendantEntityCountCache.set(doc.groups, byEntities);
  }
  let counts = byEntities.get(doc.entities);
  if (!counts) {
    counts = new Map();
    byEntities.set(doc.entities, counts);
  }
  const hit = counts.get(groupId);
  if (hit !== undefined) return hit;
  let count = 0;
  for (const m of descendantIds(doc, groupId)) {
    if (Object.hasOwn(doc.entities, m)) count++;
  }
  counts.set(groupId, count);
  return count;
};

/**
 * Returns true when adding `candidateId` to `groupId`'s memberIds would form
 * a cycle. Cycles can only happen when `candidateId` is itself a group AND
 * its descendant set contains `groupId`, OR `candidateId === groupId`.
 */
export const wouldCreateCycle = (
  doc: GroupsHost,
  groupId: string,
  candidateId: string
): boolean => {
  if (groupId === candidateId) return true;
  if (!doc.groups[candidateId]) return false;
  // If groupId is reachable from candidateId, adding candidateId under
  // groupId would close a loop.
  return descendantIds(doc, candidateId).has(groupId);
};

/**
 * For a given doc, returns:
 *  - hiddenEntityIds: every entity inside a transitively-collapsed group
 *  - collapsedRoots: collapsed groups that have no collapsed ancestor
 *  - entityToCollapsedRoot: maps each hidden entity id to the outermost
 *    collapsed group that visually represents it
 *  - hiddenGroupIds: nested groups inside a collapsed ancestor (which
 *    shouldn't render their own rectangle)
 *
 * Used by useGraphView to derive the visible-node set and to remap edges
 * across collapsed boundaries.
 */
export const computeCollapseProjection = (
  doc: TPDocument
): {
  hiddenEntityIds: Set<string>;
  hiddenGroupIds: Set<string>;
  collapsedRoots: Set<string>;
  entityToCollapsedRoot: Map<string, string>;
  groupToCollapsedRoot: Map<string, string>;
} => {
  const hiddenEntityIds = new Set<string>();
  const hiddenGroupIds = new Set<string>();
  const collapsedRoots = new Set<string>();
  const entityToCollapsedRoot = new Map<string, string>();
  const groupToCollapsedRoot = new Map<string, string>();

  for (const g of Object.values(doc.groups)) {
    if (!g.collapsed) continue;
    // Skip groups whose ancestor is already collapsed (they aren't a root).
    const ancestors = ancestorChain(doc, g.id);
    if (ancestors.some((a) => a.collapsed)) continue;
    collapsedRoots.add(g.id);
    const descendants = descendantIds(doc, g.id);
    for (const id of descendants) {
      if (doc.entities[id]) {
        hiddenEntityIds.add(id);
        entityToCollapsedRoot.set(id, g.id);
      } else if (doc.groups[id]) {
        hiddenGroupIds.add(id);
        groupToCollapsedRoot.set(id, g.id);
      }
    }
  }

  return {
    hiddenEntityIds,
    hiddenGroupIds,
    collapsedRoots,
    entityToCollapsedRoot,
    groupToCollapsedRoot,
  };
};

/**
 * Returns the set of entity ids visible when `hoistedGroupId` is hoisted.
 * Empty `null` hoist returns all entity ids. When a group is hoisted, only
 * its transitive entity members are visible (groups nested inside still
 * render their rectangles, collapsed or not).
 */
export const visibleEntityIdsForHoist = (
  doc: TPDocument,
  hoistedGroupId: string | null
): Set<string> => {
  if (!hoistedGroupId) return new Set(Object.keys(doc.entities));
  const visible = new Set<string>();
  for (const id of descendantIds(doc, hoistedGroupId)) {
    if (doc.entities[id]) visible.add(id);
  }
  return visible;
};
