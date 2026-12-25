import type { Edge, Entity } from '@/domain/types';
import { useDocumentStore } from '@/store';
import { inHoistedGroup, makeApplyDocChange, touch } from '@/store/documentSlice/docMutate';

/**
 * One undoable edit of the active document, for services that assemble a change
 * too big for the slice actions. NOT `setDocument`: that is a document swap, which
 * files a revision each time and pushed the user's named snapshots off the end of
 * the capped list.
 */
export const editActiveDoc = makeApplyDocChange(
  () => useDocumentStore.getState(),
  (partial) => useDocumentStore.setState(partial)
);

/**
 * Add a batch of new entities (numbered from the document's next number) and the
 * links between them as ONE undo step. Going through `addEntity` / `connect` per
 * item pushed a history entry each, so a long import outran HISTORY_LIMIT: it
 * could not be undone, and it evicted the user's earlier history. The batch joins
 * `groupId` when given, else the hoisted group, and becomes the selection.
 */
export const addBatch = (
  entities: readonly Entity[],
  edges: readonly Edge[],
  groupId: string | null = null
): void => {
  const ids = entities.map((e) => e.id);
  editActiveDoc((prev) =>
    touch(
      inHoistedGroup(
        {
          ...prev,
          entities: { ...prev.entities, ...Object.fromEntries(entities.map((e) => [e.id, e])) },
          edges: { ...prev.edges, ...Object.fromEntries(edges.map((e) => [e.id, e])) },
          nextAnnotationNumber: prev.nextAnnotationNumber + entities.length,
        },
        groupId ?? useDocumentStore.getState().hoistedGroupId,
        ids
      )
    )
  );
  useDocumentStore.setState({ editingEntityId: null });
  useDocumentStore.getState().selectEntities(ids);
};
