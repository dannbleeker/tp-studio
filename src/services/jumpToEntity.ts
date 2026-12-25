import {
  ancestorChain,
  computeCollapseProjection,
  visibleEntityIdsForHoist,
} from '@/domain/groups';
import { getCanvasInstance } from '@/services/canvasRef';
import { prefersReducedMotion } from '@/services/prefersReducedMotion';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';

/** Frames to wait for a just-revealed node to reach React Flow. */
const CENTRE_ATTEMPTS = 10;
/** Lets a newer jump cancel an older one's pending retries. */
let latestJump = 0;

/**
 * Per-entity collapse hides everything downstream of a collapsed entity, so
 * expand every collapsed entity upstream of the target. Collapsers that are
 * themselves out of view hide nothing and are left alone.
 */
const expandCollapsedUpstream = (targetId: string): void => {
  const state = useDocumentStore.getState();
  const doc = currentDoc(state);
  const inHoist = visibleEntityIdsForHoist(doc, state.hoistedGroupId);
  const { hiddenEntityIds } = computeCollapseProjection(doc);
  const sources = new Map<string, string[]>();
  for (const e of Object.values(doc.edges)) {
    const list = sources.get(e.targetId) ?? [];
    list.push(e.sourceId);
    sources.set(e.targetId, list);
  }
  const seen = new Set([targetId]);
  const queue = [targetId];
  for (let head = 0; head < queue.length; head++) {
    for (const id of sources.get(queue[head]!) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(id);
      if (doc.entities[id]?.collapsed && inHoist.has(id) && !hiddenEntityIds.has(id)) {
        state.toggleEntityCollapsed(id);
      }
    }
  }
};

/**
 * The node is looked up inside the frame callback: a reveal only reaches React
 * Flow after React has re-rendered, so it can be missing for a frame or two.
 */
const centreOn = (id: string, jump: number, attempt = 1): void => {
  window.requestAnimationFrame(() => {
    if (jump !== latestJump) return;
    const inst = getCanvasInstance();
    if (!inst) return;
    const node = inst.getNode(id);
    if (!node) {
      if (attempt < CENTRE_ATTEMPTS) centreOn(id, jump, attempt + 1);
      return;
    }
    inst.setCenter(node.position.x + 140, node.position.y + 40, {
      zoom: inst.getZoom(),
      duration: prefersReducedMotion() ? 0 : 250,
    });
  });
};

/**
 * Reveal + focus an entity (or group) on the canvas: expand any collapsed
 * ancestor groups and upstream collapsed entities, unhoist if the target sits outside the current hoist, select
 * it, and centre the viewport on it. Shared by the Find panel and the command
 * palette's "Go to…" rows so the two navigation surfaces can't drift. Honours
 * the reduced-motion setting for the camera move.
 */
export const jumpToEntity = (id: string): void => {
  const state = useDocumentStore.getState();
  // The palette and Find also work on the Start page, which covers the canvas.
  if (state.startSection !== null) state.closeStart();
  const ancestors = ancestorChain(currentDoc(state), id);
  // Expand collapsed ancestors so the target becomes visible.
  for (const a of ancestors) {
    if (a.collapsed) state.toggleGroupCollapsed(a.id);
  }
  // If hoisted elsewhere, unhoist so the target is reachable.
  if (state.hoistedGroupId) {
    const inHoist = ancestors.some((a) => a.id === state.hoistedGroupId);
    if (!inHoist && id !== state.hoistedGroupId) state.unhoist();
  }
  expandCollapsedUpstream(id);
  state.selectEntity(id);
  latestJump += 1;
  centreOn(id, latestJump);
};
