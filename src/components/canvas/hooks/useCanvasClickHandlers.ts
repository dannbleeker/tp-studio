import { type MouseEvent as ReactMouseEvent, useCallback, useRef } from 'react';
import { findOverlappingEdgeIds } from '@/domain/dragSplice';
import { guardWriteOrToast } from '@/services/browseLock';
import { getCanvasInstance, getEdgeHitCandidates } from '@/services/canvasRef';
import { useDocumentStore } from '@/store';
import type { Selection } from '@/store/uiSlice/types';
import type { AnyTPNode, TPEdge } from '../edges/flow-types';

/**
 * Half the 56-flow-unit edge interaction width. A left-click within this of 2+
 * edges is genuinely ambiguous (React Flow would just grab whichever is on top),
 * so we open a picker instead. Flow units — the click is converted to flow coords
 * and the hit geometry (waypoints / node centres) is flow-space too.
 */
const EDGE_PICK_TOLERANCE = 28;

/**
 * Session 138 — the canvas's special-case click handlers, lifted out of
 * `Canvas.tsx`'s JSX so the gesture logic is unit-testable without mounting
 * the React Flow host. The handlers read live store state via `getState()`
 * (they fire on user clicks, not on render), so the hook itself doesn't
 * subscribe and the returned callbacks are stable.
 *
 * Other plain / shift clicks are NOT handled here: `useCanvasSelection` folds
 * React Flow's `select` changes into the store.
 */
export const useCanvasClickHandlers = () => {
  // React Flow selects the clicked element BEFORE it calls the click handlers, so
  // a gesture about "what was selected" needs the selection from before the click.
  // Called in the capture phase, ahead of React Flow.
  const selectionBeforeClick = useRef<Selection>({ kind: 'none' });
  const rememberSelection = useCallback(() => {
    selectionBeforeClick.current = useDocumentStore.getState().selection;
  }, []);

  // Alt+click an entity while exactly one OTHER entity is selected → create an
  // edge from the selected source to the clicked target. A plain click on one
  // card of a multi-selection narrows to it; React Flow leaves such a click alone.
  const onNodeClick = useCallback((e: ReactMouseEvent, n: AnyTPNode) => {
    const s = useDocumentStore.getState();
    const cur = selectionBeforeClick.current;
    if (!e.altKey) {
      if (e.shiftKey || e.metaKey || e.ctrlKey) return;
      if (cur.kind === 'entities' && cur.ids.length > 1 && cur.ids.some((id) => id === n.id)) {
        s.selectEntity(n.id);
      } else if (cur.kind === 'groups' && cur.ids.length > 1 && cur.ids.some((id) => id === n.id)) {
        s.selectGroup(n.id);
      }
      return;
    }
    if (cur.kind === 'entities' && cur.ids.length === 1 && cur.ids[0] && cur.ids[0] !== n.id) {
      if (guardWriteOrToast()) s.connect(cur.ids[0], n.id);
    }
  }, []);

  // Edge-join mode (Session 133): the next edge click is the second edge to
  // AND-group with the held one. Clicking the source edge again cancels.
  const onEdgeClick = useCallback((e: ReactMouseEvent, ed: TPEdge) => {
    const s = useDocumentStore.getState();
    const joinSource = s.canvasMode.kind === 'edge-join' ? s.canvasMode.edgeId : null;
    if (joinSource) {
      if (joinSource === ed.id) {
        s.cancelEdgeJoinMode();
        s.showToast('info', 'Join mode cancelled.');
        return;
      }
      e.stopPropagation();
      if (!guardWriteOrToast()) {
        s.cancelEdgeJoinMode();
        return;
      }
      const result = s.groupAsAnd([joinSource, ed.id]);
      s.cancelEdgeJoinMode();
      if (result.ok) s.showToast('success', 'AND-joined.');
      else s.showToast('info', result.reason);
      return;
    }
    // Overlapping-edge picker (#1): when the click lands within hit distance of
    // 2+ edges, open a menu to choose which one instead of keeping the topmost
    // one React Flow just selected. A single hit falls through to RF selection.
    const inst = getCanvasInstance();
    if (!inst) return;
    const point = inst.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const hits = findOverlappingEdgeIds({
      point,
      candidates: getEdgeHitCandidates(),
      tolerance: EDGE_PICK_TOLERANCE,
    });
    if (hits.length >= 2) {
      e.stopPropagation();
      s.select(selectionBeforeClick.current);
      s.openContextMenu({ kind: 'edge-picker', ids: hits }, e.clientX, e.clientY);
    }
  }, []);

  // Pane click deselects, and exits edge-join mode first (same cancel
  // semantics as Esc / clicking the source edge again).
  const onPaneClick = useCallback(() => {
    const s = useDocumentStore.getState();
    if (s.canvasMode.kind === 'edge-join') s.cancelEdgeJoinMode();
    s.clearSelection();
  }, []);

  // Double-clicking an edge is a deliberate "inspect this connector" gesture:
  // select it and force the Inspector panel open (even if the user toggled it
  // off via the TopBar). The first click of the double already selects via
  // React Flow's selection model; re-selecting here is idempotent and keeps the
  // gesture self-contained + unit-testable.
  const onEdgeDoubleClick = useCallback((e: ReactMouseEvent, ed: TPEdge) => {
    e.stopPropagation();
    const s = useDocumentStore.getState();
    s.selectEdge(ed.id);
    s.showInspector();
  }, []);

  return { rememberSelection, onNodeClick, onEdgeClick, onEdgeDoubleClick, onPaneClick };
};
