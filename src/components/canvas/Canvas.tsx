import {
  Background,
  BackgroundVariant,
  type EdgeChange,
  MiniMap,
  type Node,
  type NodeChange,
  ReactFlow,
} from '@xyflow/react';
import { lazy, Suspense, useCallback, useEffect, useMemo } from 'react';
import { useShallow } from 'zustand/shallow';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import {
  ACCENT,
  type EdgePaletteId,
  ENTITY_STRIPE_COLOR,
  GRID_DOT,
  NODE_STRIPE_PALETTES,
} from '@/domain/tokens';
import type { EntityType } from '@/domain/types';
import { useIsCoarsePointer } from '@/hooks/useMediaQuery';
import { guardWriteOrToast } from '@/services/browseLock';
import { setCanvasInstance } from '@/services/canvasRef';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import { addEntityAtPoint } from './addEntityAtPoint';
import { AssumptionAnchorOverlay } from './edges/AssumptionAnchorOverlay';
import type { AnyTPNode, TPEdge as TPEdgeType } from './edges/flow-types';
import { JunctorOverlay } from './edges/JunctorOverlay';
import { TPEdge } from './edges/TPEdge';
import { useArrowKeyNodeNav } from './hooks/useArrowKeyNodeNav';
import { useCanvasClickHandlers } from './hooks/useCanvasClickHandlers';
import { useCanvasContextMenuHandlers } from './hooks/useCanvasContextMenuHandlers';
import { useCanvasSelection } from './hooks/useCanvasSelection';
import { DRAG_THRESHOLD_PX, useCardDrag } from './hooks/useCardDrag';
import { useCloudEvaporation } from './hooks/useCloudEvaporation';
import { useGraphMutations } from './hooks/useGraphMutations';
import { useGraphView } from './hooks/useGraphView';
import { useLongPressContextMenu } from './hooks/useLongPressContextMenu';
import { useSearchDimming } from './hooks/useSearchDimming';
import { TPAssumptionNode } from './nodes/TPAssumptionNode';
import { TPCollapsedGroupNode } from './nodes/TPCollapsedGroupNode';
import { TPGroupNode } from './nodes/TPGroupNode';
import { TPNode } from './nodes/TPNode';
import { Breadcrumb } from './overlays/Breadcrumb';
import { CanvasNav } from './overlays/CanvasNav';
import { CommentPinsOverlay } from './overlays/CommentPinsOverlay';
import { EmptyHint } from './overlays/EmptyHint';
import { FirstEntityTip } from './overlays/FirstEntityTip';
import { ReaderModeBanner } from './overlays/ReaderModeBanner';
import { StatusStrip } from './overlays/StatusStrip';

// Lazy-loaded so the EC-only chrome + the creation wizard split OUT of the main
// `index` chunk — they render only on EC docs / on an explicit wizard action
// (bundle-size backlog #15 / #16 / #17). Each render site wraps its own Suspense
// with a null fallback, so a non-EC diagram never pays for them.
const VerbalisationStrip = lazy(() =>
  import('../inspector/VerbalisationStrip').then((m) => ({ default: m.VerbalisationStrip }))
);
const ECReadingInstructions = lazy(() =>
  import('./overlays/ECReadingInstructions').then((m) => ({ default: m.ECReadingInstructions }))
);
const ECInjectionChip = lazy(() =>
  import('./overlays/ECInjectionChip').then((m) => ({ default: m.ECInjectionChip }))
);
const CreationWizardPanel = lazy(() =>
  import('./wizards/CreationWizardPanel').then((m) => ({ default: m.CreationWizardPanel }))
);

/** React Flow refuses to pan from a card that can be dragged, whatever the mouse
 *  button. Its check reads a class on the card; the class is off just while the
 *  press is handled, so a right-button drag pans from anywhere. */
const letRightDragPan = (target: Element): void => {
  const card = target.closest('.react-flow__node.nopan');
  if (!card) return;
  card.classList.remove('nopan');
  setTimeout(() => card.classList.add('nopan'), 0);
};

const nodeTypes = {
  tp: TPNode,
  tpAssumption: TPAssumptionNode,
  tpGroup: TPGroupNode,
  tpCollapsedGroup: TPCollapsedGroupNode,
};
const edgeTypes = { tp: TPEdge };

// Session 135 / Perf #1 + #2 — hoist props that were fresh object /
// function literals on every `CanvasInner` render. A new identity each
// render makes React Flow + MiniMap treat them as changed; module-scope
// constants are stable for the component's lifetime.
/** React Flow announces "moved selected node" for an arrow key on a draggable
 *  card. Here those keys walk to the next card and move nothing. */
const ARIA_LABELS = { 'node.a11yDescription.ariaLiveMessage': () => '' };
const FIT_VIEW_OPTIONS = { padding: 0.4, maxZoom: 1.2 };
// Colour minimap thumbnails by entity type (its stripe colour) so the minimap
// is a semantic map, not a field of identical grey dots. Groups keep the indigo
// tint; a custom-class or unknown type falls back to neutral grey.
// Session 193 — a factory (not a bare module-scope function) so the minimap
// honours the active colour palette; `default` reproduces the canonical stripe
// colours. Memoized on the (rarely-changing) palette in CanvasInner, so the ref
// stays stable across normal renders — keeping the no-identity-churn property
// the module-scope version had.
const makeMiniMapNodeColor =
  (palette: EdgePaletteId) =>
  (n: Node): string => {
    if (n.type === 'tpGroup' || n.type === 'tpCollapsedGroup') return '#a5b4fc';
    const type = (n.data as { entity?: { type?: string } } | undefined)?.entity?.type;
    if (type && Object.hasOwn(ENTITY_STRIPE_COLOR, type))
      return NODE_STRIPE_PALETTES[palette][type as EntityType];
    return '#737373';
  };

function CanvasInner() {
  // Projection HOST: the whole doc feeds `useGraphView`, whose projection depends
  // on entities + edges + groups + diagramType + assumptions — effectively the
  // entire doc. There's no sound narrowing here (assessed S170/S177); it re-renders
  // per doc mutation by design, and the cost is absorbed downstream (the hoisted
  // props below + the memoised projection + React Flow's node memo). Accepted.
  const doc = useDocumentStore((s) => currentDoc(s));
  const { nodes: rawNodes, edges: rawEdges } = useGraphView(doc);
  const dimmed = useSearchDimming(doc, rawNodes, rawEdges);
  const {
    nodes: settledNodes,
    edges: settledEdges,
    onNodeSelectChanges,
    onEdgeSelectChanges,
    onSelectionStart,
    onSelectionEnd,
  } = useCanvasSelection(dimmed.nodes, dimmed.edges);
  // Last in the chain: a drag frame must not re-run layout, routing or dimming.
  const {
    nodes,
    edges,
    nodesDraggable,
    dragging,
    spaceHeld,
    onNodeDragStart,
    onNodeDragChanges,
    onNodeDrag,
    onNodeDragStop,
  } = useCardDrag(doc, settledNodes, settledEdges);
  // Session 193 — minimap thumbnails honour the active colour palette. Memoized
  // on the (rarely-changing) palette so the function ref stays stable.
  const edgePalette = useDocumentStore((s) => s.edgePalette);
  const miniMapNodeColor = useMemo(() => makeMiniMapNodeColor(edgePalette), [edgePalette]);
  const {
    onConnect,
    onConnectStart,
    onConnectEnd,
    onReconnect,
    onNodesChange: onNodeMutations,
    onEdgesChange: onEdgeMutations,
    onEdgeMouseEnter,
    onEdgeMouseLeave,
  } = useGraphMutations();
  const onNodesChange = useCallback(
    (changes: NodeChange<AnyTPNode>[]) => {
      onNodeSelectChanges(changes);
      onNodeDragChanges(changes);
      onNodeMutations(changes);
    },
    [onNodeSelectChanges, onNodeDragChanges, onNodeMutations]
  );
  const onEdgesChange = useCallback(
    (changes: EdgeChange<TPEdgeType>[]) => {
      onEdgeSelectChanges(changes);
      onEdgeMutations(changes);
    },
    [onEdgeSelectChanges, onEdgeMutations]
  );
  const { rememberSelection, onNodeClick, onEdgeClick, onEdgeDoubleClick, onPaneClick } =
    useCanvasClickHandlers();
  const { onNodeContextMenu, onEdgeContextMenu, onPaneContextMenu } =
    useCanvasContextMenuHandlers();
  // Touch long-press → context menu (mouse keeps React Flow's right-click path).
  const longPress = useLongPressContextMenu();
  // Coarse pointer (finger / stylus): one-finger drag pans the canvas rather
  // than drawing a marquee — panning is the primary navigation gesture on touch,
  // and multi-select-by-rubber-band has no natural one-finger equivalent there.
  const isCoarse = useIsCoarsePointer();

  // Session 135 — canvas a11y slice 4. Arrow keys, when a node has
  // focus, walk to the connected neighbour in that direction.
  useArrowKeyNodeNav();

  // Session 195 easter egg — one-shot celebration when an EC conflict arrow
  // is broken by an implemented injection. No-op on non-EC docs.
  useCloudEvaporation(doc);

  useEffect(() => {
    return () => setCanvasInstance(null);
  }, []);

  const isEmpty = nodes.length === 0;
  // One shallow-equal bundle instead of four separate store subscriptions.
  // Each value is a primitive, so the bundle re-emits only when one actually
  // changes — vs four selector walks on every unrelated store tick.
  //   - ecChromeCollapsed (Session 88/89): gates the EC reading-guide chrome
  //     (ECReadingInstructions + VerbalisationStrip) on EC docs; default
  //     `true` (hidden) for the cleanest first-load canvas. Toggle via the
  //     "Show / Hide EC reading guide" palette command.
  //   - isPresentation (Session 135): presentation mode hides the zoom chip so
  //     the canvas reads as a clean read-only surface (structure overlays —
  //     junctors / assumption anchors — stay, as they're diagram content).
  const { locked, showMinimap, ecChromeCollapsed, isPresentation, isReaderMode } = useDocumentStore(
    useShallow((s) => ({
      locked: s.browseLocked,
      showMinimap: s.showMinimap,
      ecChromeCollapsed: s.ecChromeCollapsed,
      isPresentation: s.appMode === 'presentation',
      // Session 180 / E6 — reader mode orientation banner.
      isReaderMode: s.appMode === 'reader',
    }))
  );

  // React Flow canvas wrapper: the double-click is a workspace gesture ("create
  // entity on empty canvas"). The canvas itself isn't a button or other interactive
  // widget; React Flow owns all keyboard navigation for entities/edges below this
  // layer. Equivalent keyboard path: command-palette "Add entity" or the Tab
  // shortcut documented in the keyboard help.
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: see comment above the return.
    <div
      className="h-full w-full"
      onDoubleClick={(e) => {
        // Only the bare pane. The nav buttons, minimap, banners, wizard and edge
        // chips all sit inside this wrapper, and double-clicking one of those is
        // not a request for an entity.
        if (!(e.target as HTMLElement).classList.contains('react-flow__pane')) return;
        if (!guardWriteOrToast()) return;
        addEntityAtPoint({ x: e.clientX, y: e.clientY });
      }}
      onPointerDownCapture={(e) => {
        // React Flow swallows the mousedown that would drop a text highlight
        // elsewhere on the page, and a leftover one makes Ctrl+C / X copy that
        // text instead of the card just clicked.
        const el = e.target as Element;
        if (el.closest('input, textarea')) return;
        if (el.closest('.react-flow__node, .react-flow__edge')) {
          window.getSelection()?.removeAllRanges();
        }
      }}
      onMouseDownCapture={(e) => {
        if (e.button === 2) letRightDragPan(e.target as Element);
      }}
      onPointerDown={longPress.onPointerDown}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={longPress.onPointerUp}
      onPointerCancel={longPress.onPointerCancel}
      onContextMenuCapture={longPress.onContextMenuCapture}
      onClickCapture={rememberSelection}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={setCanvasInstance}
        onConnect={onConnect}
        onConnectStart={onConnectStart}
        // Session 49 fallback: when the user drags a connection and
        // releases over the *body* of a target node (not its handle dot),
        // React Flow's `onConnect` doesn't fire — but `onConnectEnd`
        // does, with `toNode` set to the hovered node. The hook bridges
        // that to the same `connect()` action so dragging-over-the-box
        // works as the user expects.
        onConnectEnd={onConnectEnd}
        // Re-target an existing edge: drag one endpoint onto a different node.
        // The handler is OMITTED under Browse Lock (React Flow only enables the
        // reconnection gesture when an `onReconnect` handler is present),
        // mirroring `nodesConnectable={!locked}`. Spread rather than passing
        // `undefined` — `exactOptionalPropertyTypes` rejects an explicit
        // `undefined` for this prop.
        {...(locked ? {} : { onReconnect })}
        // Backlog — make grabbing an edge endpoint to re-target it far more
        // forgiving (React Flow's default catch radius is 10px). Pairs with the
        // wider per-edge interaction band so edges are easier to both select
        // and re-drag.
        reconnectRadius={24}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        // Dragging cards (hand placement, Alt-drag into an arrow) lives in
        // `useCardDrag`.
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        // TOC-reading direct-manipulation: track hovered edge during a
        // connection drag so `onConnectEnd` can detect "released on an
        // edge body" and AND-group the new edge with the existing one.
        onEdgeMouseEnter={onEdgeMouseEnter}
        onEdgeMouseLeave={onEdgeMouseLeave}
        onNodeClick={onNodeClick}
        // Edge-join mode + the Alt-click / pane-deselect gestures live in
        // `useCanvasClickHandlers` (unit-tested there).
        onEdgeClick={onEdgeClick}
        onEdgeDoubleClick={onEdgeDoubleClick}
        onPaneClick={onPaneClick}
        onSelectionStart={onSelectionStart}
        onSelectionEnd={onSelectionEnd}
        // `useSelectionShortcuts` owns Delete / Backspace, with its confirm for
        // connected entities. React Flow's own Backspace would delete without it.
        deleteKeyCode={null}
        // The emitted z-indexes are deliberate; raising a selected group frame
        // would put it on top of its own members.
        elevateNodesOnSelect={false}
        onNodeContextMenu={onNodeContextMenu}
        onEdgeContextMenu={onEdgeContextMenu}
        onPaneContextMenu={onPaneContextMenu}
        multiSelectionKeyCode="Shift"
        // Session 87 UX fix #6 — lock-mode left-click pans the canvas.
        // Outside lock, left-click drag stays a marquee selection
        // (`selectionOnDrag`); middle/right drag is always pan. When
        // locked, marquee selection is meaningless (the user can't
        // edit anyway) so we hand left-click to the panner instead so
        // the canvas stays navigable without reaching for a different
        // mouse button.
        // Locked or coarse-pointer: left-drag (button 0) pans. On a fine
        // pointer while unlocked, left-drag stays a marquee selection
        // (`selectionOnDrag`) and pan is on middle/right — the desktop
        // power-user default.
        selectionOnDrag={!locked && !isCoarse}
        panOnDrag={spaceHeld || (locked || isCoarse ? [0, 1, 2] : [1, 2])}
        // Space pans (above, and scrolling too). React Flow's own detection misses
        // it at times; see `useHeldKeys`.
        panActivationKeyCode={null}
        panOnScroll={spaceHeld}
        nodesDraggable={nodesDraggable}
        // Off between drags: React Flow never stops the scroll it started if the
        // card disappears (Delete) while it is held at the canvas edge.
        autoPanOnNodeDrag={dragging}
        ariaLabelConfig={ARIA_LABELS}
        // Moving a card is not selecting it: the inspector would slide in under
        // the pointer halfway through the drag.
        selectNodesOnDrag={false}
        nodeDragThreshold={DRAG_THRESHOLD_PX}
        // Same slack for the click, or an unsteady press would do nothing at all.
        nodeClickDistance={DRAG_THRESHOLD_PX}
        nodesConnectable={!locked}
        // Goal #2 — raise React Flow's 20px snap-to-handle window so a
        // connection released NEAR a target handle still lands on it.
        connectionRadius={120}
        zoomOnDoubleClick={false}
        proOptions={{ hideAttribution: true }}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color={GRID_DOT} />
        {/* Session 133 — the built-in `<Controls>` (zoom in / zoom
            out / fit-view buttons) used to live bottom-left. Per user
            feedback that the corner was getting crowded (MiniMap,
            Toaster spill, selection-toolbar gesture targets), those
            three actions moved into the new `<CanvasNav>` chip
            centred at bottom-centre alongside the zoom percent.
            MiniMap stays bottom-left as the only chrome in that
            corner now. */}
        {showMinimap && (
          <MiniMap
            // Bottom-LEFT, now solo in this corner (Controls moved
            // bottom-centre Session 133). The Inspector occupies the
            // right edge whenever the user has a selection, so the
            // thumbnail stays on the opposite side for spatial
            // separation.
            position="bottom-left"
            pannable
            zoomable
            ariaLabel="Diagram minimap"
            // Hidden on phone-narrow viewports; the controls bar and zoom pct
            // are enough for navigation when there's no room for a thumbnail.
            className="!hidden sm:!block !rounded-lg !border !border-neutral-200 !bg-white/90 !shadow-xs dark:!border-neutral-800 dark:!bg-neutral-900/90"
            // Session 87 UX fix #1 — the viewport rectangle was
            // effectively invisible at 8% indigo. Bump opacity so the
            // currently-visible window reads clearly on the thumbnail,
            // and add a 1.5-px indigo stroke so the rectangle has a
            // hard edge regardless of background.
            // Accent at ~18% alpha (hex8 `2e` ≈ 0.18) so the viewport mask
            // tracks the brand token; the stroke is the full accent.
            maskColor={`${ACCENT}2e`}
            maskStrokeColor={ACCENT}
            maskStrokeWidth={1.5}
            nodeColor={miniMapNodeColor}
            // Border on each node thumbnail — without it, neutral-grey
            // nodes blend into the off-white minimap background. The
            // 1-px slate stroke gives every node a visible silhouette.
            nodeStrokeColor="#525252"
            nodeStrokeWidth={1}
          />
        )}
        {!isPresentation && <CanvasNav />}
        <JunctorOverlay />
        <AssumptionAnchorOverlay />
        <CommentPinsOverlay />
        {/* Session 77: EC verbalisation strip overlays the canvas top
            edge on EC docs only. Session 87: stacked under the new
            ECReadingInstructions strip (PPT comparison item #1) and
            paired with the top-right ECInjectionChip (item #7). The
            child components are themselves EC-gated, so the
            conditional in this JSX is purely for the wrapper class. */}
        {doc.diagramType === 'ec' && (
          <>
            {/* Session 89 EC chrome cleanup — the outer V2 wrapper +
                "EC CHROME" label row is gone. When the reading guide
                is shown, the two inner strips render directly (each
                with its own dismiss / collapse). When hidden (default),
                the canvas reclaims all vertical chrome — re-show via
                the palette command. Positioning rationale below kept
                from Session 87 (V10): at xs (< 640 px) the strip drops
                below the TopBar; at sm+ it sits in the top band. */}
            {!ecChromeCollapsed && (
              // Session 138 — the chrome moved to a real header row, so the
              // strip no longer has to dodge floating toolbar buttons; it
              // sits just inside the canvas top.
              <div className="pointer-events-none absolute top-2 right-0 left-0 z-10 flex flex-col items-stretch gap-1 px-4">
                <div className="pointer-events-auto">
                  <ErrorBoundary fallback={null}>
                    <Suspense fallback={null}>
                      <ECReadingInstructions />
                    </Suspense>
                  </ErrorBoundary>
                </div>
                <div className="pointer-events-auto w-full">
                  <ErrorBoundary fallback={null}>
                    <Suspense fallback={null}>
                      <VerbalisationStrip />
                    </Suspense>
                  </ErrorBoundary>
                </div>
              </div>
            )}
            {/* Injection chip, top-right of the canvas. Session 138 — with
                the chrome in a header row it no longer shares a band with the
                toolbar buttons, so it sits just inside the canvas top. */}
            <div className="pointer-events-none absolute top-2 right-4 z-10 flex justify-end">
              <ErrorBoundary fallback={null}>
                <Suspense fallback={null}>
                  <ECInjectionChip />
                </Suspense>
              </ErrorBoundary>
            </div>
          </>
        )}
      </ReactFlow>
      <Breadcrumb />
      {isEmpty && <EmptyHint />}
      {!isEmpty && <FirstEntityTip />}
      {/* Session 180 / E6 — reader mode orientation banner (floating top-centre
          of the canvas). Reuses `printLegendFor` so the reading-direction copy
          stays in one place. Dismissible per session. Freeform = no banner. */}
      {isReaderMode && <ReaderModeBanner diagramType={doc.diagramType} />}
      <StatusStrip />
      {/* Session 78 — Goal Tree / EC creation wizard panel. The
          component returns null when no wizard is active, so the
          unconditional mount is safe; renders top-left over the
          canvas otherwise. Lazy-loaded (bundle #17) — null until first opened. */}
      <ErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <CreationWizardPanel />
        </Suspense>
      </ErrorBoundary>
    </div>
  );
}

/**
 * Session 95 — `<ReactFlowProvider>` hoisted out of `<Canvas />`
 * into `App.tsx` so the selection-anchored toolbar (and any future
 * canvas-aware overlay mounted alongside it) can read React Flow's
 * state via `useRFStore`. Canvas itself doesn't need to wrap the
 * provider anymore — the provider is the App's responsibility now.
 */
export function Canvas() {
  return <CanvasInner />;
}
