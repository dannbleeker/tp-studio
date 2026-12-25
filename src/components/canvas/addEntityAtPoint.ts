import { defaultEntityType } from '@/domain/entityTypeMeta';
import { LAYOUT_STRATEGY } from '@/domain/layoutStrategy';
import type { Entity, EntityType } from '@/domain/types';
import { getCanvasInstance } from '@/services/canvasRef';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';

/**
 * Add an entity (by default of the diagram's usual type) where the user pointed, and start
 * editing it. On a manual-layout diagram (EC) it needs a stored position: without
 * one, every new card lands at the origin on top of the last. Everywhere else the
 * layout engine places it, in Freeform too until the user drags it.
 */
export const addEntityAtPoint = (
  screenPoint: { x: number; y: number } | null,
  type?: EntityType
): Entity => {
  const state = useDocumentStore.getState();
  const { diagramType } = currentDoc(state);
  const position =
    screenPoint && LAYOUT_STRATEGY[diagramType] === 'manual'
      ? getCanvasInstance()?.screenToFlowPosition(screenPoint)
      : undefined;
  return state.addEntity({
    type: type ?? defaultEntityType(diagramType),
    startEditing: true,
    ...(position ? { position } : {}),
  });
};
