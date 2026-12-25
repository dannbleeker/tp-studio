import { defaultEntityType } from '@/domain/entityTypeMeta';
import { createEdge, createEntity, defaultEdgeKind } from '@/domain/factory';
import { type CaptureNode, flattenPreorder, type ParseResult } from '@/domain/quickCapture';
import type { Edge, Entity, EntityId } from '@/domain/types';
import { addBatch } from '@/services/editActiveDoc';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';

/**
 * Apply a parsed Quick Capture tree to the current document.
 *
 * - Each captured node becomes an entity of the diagram's default type.
 * - Parent-child links in the tree become edges (parent.id → child.id).
 * - Roots in the tree are connected as children of `attachToId` if given,
 *   otherwise float free at the canvas root.
 * - When `attachToGroupId` is given (a single group is selected), EVERY
 *   captured entity is added to that group so the whole capture lands as one
 *   cluster. Group attach and entity attach are mutually exclusive — the
 *   selection is either one entity or one group, never both.
 *
 * Returns a summary the caller can surface via toast.
 */
export const applyQuickCapture = (
  result: ParseResult,
  attachToId: string | null,
  attachToGroupId: string | null = null
): { entities: number; edges: number } => {
  if (result.total === 0) return { entities: 0, edges: 0 };

  const state = useDocumentStore.getState();
  const doc = currentDoc(state);
  const type = defaultEntityType(doc.diagramType);

  // Map from the parsed-tree node reference to the freshly-minted entity id.
  const idByNode = new Map<CaptureNode, EntityId>();
  const flat = flattenPreorder(result.roots);

  // Assembled here and committed once (see `addBatch`).
  const entities: Entity[] = [];
  let annotationNumber = doc.nextAnnotationNumber;
  for (const { node } of flat) {
    const entity = createEntity({ type, title: node.title, annotationNumber: annotationNumber++ });
    entities.push(entity);
    idByNode.set(node, entity.id);
  }

  // Connect parents to children + (optionally) attach roots. The children are
  // brand new, so `connect`'s duplicate / self-loop guards cannot trigger; only
  // a vanished anchor has to be checked.
  const anchorId = attachToId ? doc.entities[attachToId]?.id : undefined;
  const edges: Edge[] = [];
  for (const { node, parent } of flat) {
    const sourceId = parent ? idByNode.get(parent) : anchorId;
    if (!sourceId) continue;
    const edge = createEdge({
      sourceId,
      targetId: idByNode.get(node)!,
      kind: defaultEdgeKind(doc.diagramType),
    });
    edges.push(edge);
  }

  // Session 193: drop the whole capture into the selected group, else into the
  // hoisted one. It ends up selected, so it can be grouped or deleted at once.
  addBatch(entities, edges, attachToGroupId);

  return { entities: result.total, edges: edges.length };
};
