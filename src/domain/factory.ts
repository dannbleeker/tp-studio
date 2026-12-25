import { DIAGRAM_TYPE_LABEL } from './entityTypeMeta';
import { newDocumentId, newEdgeId, newEntityId, newGroupId } from './ids';
import type {
  DiagramType,
  Edge,
  EdgeKind,
  Entity,
  EntityId,
  EntityType,
  Group,
  GroupColor,
  TPDocument,
} from './types';

const titleForDiagram = (diagramType: DiagramType): string =>
  `Untitled ${DIAGRAM_TYPE_LABEL[diagramType]}`;

/**
 * The mutable part of a freshly created document — entities, edges, and the
 * annotation counter. Every other field on `TPDocument` (id, title, type,
 * timestamps, resolvedWarnings, groups, schemaVersion) is mechanical and
 * lives inside `createDocument` itself.
 */
type DocSeed = Pick<TPDocument, 'entities' | 'edges' | 'nextAnnotationNumber'>;

const emptySeed = (): DocSeed => ({ entities: {}, edges: {}, nextAnnotationNumber: 1 });

/**
 * Canonical 5-box Evaporating Cloud layout (mirrored in examples.ts for the
 * example builder). Goal on the left, two needs stacked centrally, two wants
 * stacked on the right. These coordinates are the EC diagnostic — dagre is
 * disabled for this diagram (LAYOUT_STRATEGY.ec === 'manual').
 */
const EC_POSITIONS = {
  a: { x: 100, y: 250 },
  b: { x: 450, y: 100 },
  c: { x: 450, y: 400 },
  d: { x: 800, y: 100 },
  dPrime: { x: 800, y: 400 },
} as const;

/**
 * Seed a blank Evaporating Cloud with the 5 boxes pre-positioned and the
 * 4 sufficiency edges (D→B, D′→C, B→A, C→A) already wired. Box titles are
 * empty placeholders — the user fills them in. Without the seed, the
 * diagnostic structure would be invisible on a fresh canvas.
 */
const seedEC = (now: number): DocSeed => {
  const ids = {
    a: newEntityId(),
    b: newEntityId(),
    c: newEntityId(),
    d: newEntityId(),
    dPrime: newEntityId(),
  };
  const mkEntity = (
    id: EntityId,
    type: Entity['type'],
    n: number,
    pos: { x: number; y: number },
    slot: 'a' | 'b' | 'c' | 'd' | 'dPrime'
  ): Entity => ({
    id,
    type,
    title: '',
    annotationNumber: n,
    createdAt: now,
    updatedAt: now,
    position: pos,
    ecSlot: slot,
  });
  // Session 77: EC edges are necessity-typed ("in order to A, we must B").
  const mkEdge = (sourceId: EntityId, targetId: EntityId): Edge => ({
    id: newEdgeId(),
    sourceId,
    targetId,
    kind: 'necessity',
  });
  const entities: Entity[] = [
    mkEntity(ids.a, 'goal', 1, EC_POSITIONS.a, 'a'),
    mkEntity(ids.b, 'need', 2, EC_POSITIONS.b, 'b'),
    mkEntity(ids.c, 'need', 3, EC_POSITIONS.c, 'c'),
    mkEntity(ids.d, 'want', 4, EC_POSITIONS.d, 'd'),
    mkEntity(ids.dPrime, 'want', 5, EC_POSITIONS.dPrime, 'dPrime'),
  ];
  const edges: Edge[] = [
    mkEdge(ids.d, ids.b),
    mkEdge(ids.dPrime, ids.c),
    mkEdge(ids.b, ids.a),
    mkEdge(ids.c, ids.a),
  ];
  return {
    entities: Object.fromEntries(entities.map((e) => [e.id, e])),
    edges: Object.fromEntries(edges.map((e) => [e.id, e])),
    nextAnnotationNumber: 6,
  };
};

/**
 * Seed a blank Interference Diagram with just the central objective. The ID is
 * defined relative to its hub, so seeding one `goal` gives the radial layout an
 * apex to centre and makes "this is the objective" visible immediately; the
 * user then adds interferences around it (method checklist / example builder).
 * No position is set — ID is forced-radial auto-layout, so `radialLayout`
 * computes coordinates and stored positions are ignored.
 */
const seedID = (now: number): DocSeed => {
  const goalId = newEntityId();
  const goal: Entity = {
    id: goalId,
    type: 'goal',
    title: '',
    annotationNumber: 1,
    createdAt: now,
    updatedAt: now,
  };
  return {
    entities: { [goalId]: goal },
    edges: {},
    nextAnnotationNumber: 2,
  };
};

/**
 * Per-diagram-type initial-content factory. CRT/FRT/PRT/TT all start blank;
 * Evaporating Cloud pre-seeds five boxes at canonical coordinates via
 * `seedEC` above. The `now` argument is the document-level timestamp so
 * all seeded entities share `createdAt` / `updatedAt`.
 *
 * The `Record<DiagramType, _>` shape forces a new diagram type to declare
 * its seed — a missing entry surfaces as a compile error rather than a
 * silently-blank canvas for a diagram that's supposed to ship populated.
 */
export const INITIAL_DOC_BY_DIAGRAM: Record<DiagramType, (now: number) => DocSeed> = {
  crt: () => emptySeed(),
  frt: () => emptySeed(),
  prt: () => emptySeed(),
  tt: () => emptySeed(),
  ec: seedEC,
  // FL-DT4 + FL-DT5: both start empty. S&T users build the tree
  // top-down from a single apex goal; freeform users have no canonical
  // starting shape. Pre-seeding either would be a guess.
  st: () => emptySeed(),
  freeform: () => emptySeed(),
  // Session 77 / brief §5 — Goal Tree starts empty; the guided wizard
  // (Goal → CSFs → NCs) populates it. A seed-with-empty-Goal might
  // feel friendlier, but the wizard is the canonical entry path.
  goalTree: () => emptySeed(),
  // Session 134 / spec major gap #5 — NBR starts empty. The canonical
  // entry path is "select an FRT injection → palette 'Spawn negative
  // branch from selection'"; an unprompted empty-doc start is also
  // valid (a user reasoning forward from a candidate injection
  // already in their head).
  nbr: () => emptySeed(),
  // Interference Diagram — seeds the single central objective; the user
  // radiates interferences (obstacles) outward from it.
  id: seedID,
};

export const createDocument = (diagramType: DiagramType): TPDocument => {
  const now = Date.now();
  const seed = INITIAL_DOC_BY_DIAGRAM[diagramType](now);
  return {
    id: newDocumentId(),
    diagramType,
    title: titleForDiagram(diagramType),
    entities: seed.entities,
    edges: seed.edges,
    groups: {},
    resolvedWarnings: {},
    nextAnnotationNumber: seed.nextAnnotationNumber,
    createdAt: now,
    updatedAt: now,
    schemaVersion: 10,
  };
};

export const createEntity = (params: {
  type: EntityType;
  // Session 117 — explicit `| undefined` so callers passing `title:
  // someValue` where someValue may be undefined (the addEntity action
  // takes `title?: string` which can become undefined when destructured)
  // pass through under exactOptionalPropertyTypes.
  title?: string | undefined;
  annotationNumber: number;
}): Entity => {
  const now = Date.now();
  return {
    id: newEntityId(),
    type: params.type,
    title: params.title ?? '',
    annotationNumber: params.annotationNumber,
    createdAt: now,
    updatedAt: now,
  };
};

/**
 * The logic a new link carries on each diagram type. Goal Trees, Evaporating
 * Clouds and Prerequisite Trees read "in order to X, Y must hold"; everything
 * else reads "Y, therefore X". Every path that makes a link has to agree on
 * this: a link drawn by hand used to be sufficiency everywhere, so each one
 * drawn on a Goal Tree or a cloud immediately tripped `logic-type-mismatch`.
 */
export const defaultEdgeKind = (diagramType: DiagramType): EdgeKind =>
  diagramType === 'ec' || diagramType === 'goalTree' || diagramType === 'prt'
    ? 'necessity'
    : 'sufficiency';

export const createEdge = (params: {
  sourceId: string;
  targetId: string;
  andGroupId?: string;
  orGroupId?: string;
  xorGroupId?: string;
  /** Omit for sufficiency; pass `defaultEdgeKind(doc.diagramType)` for a new link. */
  kind?: EdgeKind;
}): Edge => ({
  id: newEdgeId(),
  sourceId: params.sourceId as EntityId,
  targetId: params.targetId as EntityId,
  kind: params.kind ?? 'sufficiency',
  // Junctor membership fields are mutually exclusive at the call site
  // (an edge belongs to at most one of AND / OR / XOR); spread each one
  // independently so the resulting edge only carries the field the
  // caller asked for.
  ...(params.andGroupId ? { andGroupId: params.andGroupId } : {}),
  ...(params.orGroupId ? { orGroupId: params.orGroupId } : {}),
  ...(params.xorGroupId ? { xorGroupId: params.xorGroupId } : {}),
});

export const createGroup = (params: {
  title?: string;
  color?: GroupColor;
  memberIds?: string[];
}): Group => {
  const now = Date.now();
  return {
    id: newGroupId(),
    title: params.title ?? 'New group',
    color: params.color ?? 'indigo',
    memberIds: params.memberIds ?? [],
    collapsed: false,
    createdAt: now,
    updatedAt: now,
  };
};
