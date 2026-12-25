import { defaultEntityType } from '@/domain/entityTypeMeta';
import { LAYOUT_STRATEGY } from '@/domain/layoutStrategy';
import type { Entity, EntityType } from '@/domain/types';
import { getCanvasInstance } from '@/services/canvasRef';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';

/**
 * Add an entity (by default of the diagram's usual type) where the user pointed, and start
 * editing it. Only manual-layout diagrams (EC) honour `Entity.position`: without
 * one there, every new card lands at the origin on top of the last. Auto-layout
 * diagrams let dagre place it.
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
