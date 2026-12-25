import { pinnedEntities } from '@/domain/graph';
import { allowsHandPlacement } from '@/domain/handPlacement';
import { guardWriteOrToast } from '@/services/browseLock';
import { getCanvasInstance } from '@/services/canvasRef';
import { prefersReducedMotion } from '@/services/prefersReducedMotion';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';

/** True when the open diagram has cards the user placed by hand. */
export const hasHandPlacedCards = (): boolean => {
  const s = useDocumentStore.getState();
  const doc = currentDoc(s);
  return allowsHandPlacement(doc.diagramType, s.layoutMode) && pinnedEntities(doc).length > 0;
};

/**
 * Put every card back in the automatic layout, in one undo step, and fit the
 * view. Browse Lock stops it only where it would move something the user placed;
 * elsewhere it is a plain view operation.
 */
export const tidyUp = (): void => {
  const s = useDocumentStore.getState();
  const { diagramType } = currentDoc(s);
  if (hasHandPlacedCards() && !guardWriteOrToast()) return;
  // The radial view doesn't show hand placement, so it must not lose it silently.
  if (diagramType !== 'freeform' || allowsHandPlacement(diagramType, s.layoutMode)) {
    s.clearAllEntityPositions();
  }
  // Give the auto-layout effect a tick to recompute, then fit.
  setTimeout(() => {
    getCanvasInstance()?.fitView({
      padding: 0.4,
      maxZoom: 1.2,
      duration: prefersReducedMotion() ? 0 : 200,
    });
  }, 50);
};
