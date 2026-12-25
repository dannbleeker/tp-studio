import { X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { NODE_HALF_HEIGHT, NODE_HALF_WIDTH, NODE_MIN_HEIGHT, NODE_WIDTH } from '@/domain/constants';
import { resolveEntityTypeMeta } from '@/domain/entityTypeMeta';
import { structuralEntities } from '@/domain/graph';
import { allowsHandPlacement, applyHandPlacement } from '@/domain/handPlacement';
import {
  computeDetailedRevisionDiff,
  type DetailedRevisionDiff,
  type EntityDiffStatus,
  entityStatusFromDiff,
} from '@/domain/revisions';
import type { Entity, TPDocument } from '@/domain/types';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';

// Outer padding around the laid-out content so cards near the edge don't
// clip the panel's scroll container. Card dimensions themselves come from
// the central `@/domain/constants` module so a tweak to NODE_WIDTH /
// NODE_MIN_HEIGHT propagates here without manual sync.
const PANEL_PAD = 50;

const CARD_SIZE = { width: NODE_WIDTH, height: NODE_MIN_HEIGHT };

type Positions = Record<string, { x: number; y: number }>;
type PanelLayout = { positions: Positions; width: number; height: number };
const EMPTY_LAYOUT: PanelLayout = { positions: {}, width: 0, height: 0 };

/** Shift both layouts by the same amount, so that no card sits at a negative
 *  coordinate, which a scroll container can't reach. A hand-placed card can. One
 *  shared shift: a card nobody moved must sit at the same spot in both panels. */
const fromSharedOrigin = (layouts: readonly Positions[]): PanelLayout[] => {
  let minX = 0;
  let minY = 0;
  for (const p of layouts.flatMap((l) => Object.values(l))) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
  }
  return layouts.map((layout) => {
    const positions: Positions = {};
    let width = 0;
    let height = 0;
    for (const [id, p] of Object.entries(layout)) {
      const at = { x: p.x - minX, y: p.y - minY };
      positions[id] = at;
      width = Math.max(width, at.x + NODE_WIDTH);
      height = Math.max(height, at.y + NODE_MIN_HEIGHT);
    }
    return { positions, width, height };
  });
};

/**
 * H4 — side-by-side compare dialog. Two read-only panels render the
 * compared revision (left) and the live doc (right). Each entity is
 * tinted by its diff status (added / removed / changed / unchanged) so
 * the user can spot what shifted at a glance. Esc closes; clicking the
 * backdrop closes; the X button closes.
 *
 * Implementation note — rather than mount two `<ReactFlowProvider>`
 * instances (heavy + their internal stores can race), each panel runs
 * `computeLayout` once for its doc and renders entities as plain
 * absolute-positioned cards inside a scrollable container. Edges render
 * as straight SVG lines between card centers. Read-only by construction.
 */
export function SideBySideDialog() {
  const sideBySideRevisionId = useDocumentStore((s) => s.sideBySideRevisionId);
  const closeSideBySide = useDocumentStore((s) => s.closeSideBySide);
  const revisions = useDocumentStore((s) => s.revisions);
  const liveDoc = useDocumentStore((s) => currentDoc(s));
  const dialogRef = useRef<HTMLDialogElement>(null);

  const rev = revisions.find((r) => r.id === sideBySideRevisionId);
  const diff = useMemo(
    () => (rev ? computeDetailedRevisionDiff(rev.doc, liveDoc) : null),
    [rev, liveDoc]
  );

  const visible = Boolean(sideBySideRevisionId && rev && diff);

  // `showModal()` gives us Esc handling, the focus trap and an inert page behind.
  // It must open the dialog itself: on an element that already has the `open`
  // attribute it is refused, and the page behind stays reachable. jsdom and older
  // browsers lack it, hence the plain `open` (mirrors LargeDialog).
  useEffect(() => {
    const el = dialogRef.current;
    if (!visible || !el) return;
    if (typeof el.showModal !== 'function') {
      el.open = true;
      return;
    }
    el.showModal();
    return () => el.close();
  }, [visible]);

  if (!sideBySideRevisionId || !rev || !diff) return null;

  const revLabel =
    rev.label?.trim() || `Snapshot from ${new Date(rev.capturedAt).toLocaleString()}`;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: native <dialog> handles Esc itself; the `onClose` prop receives that and fires `closeSideBySide`. The `onClick` is only here for the backdrop-click dismissal niceness.
    <dialog
      ref={dialogRef}
      aria-label="Side-by-side compare"
      // `onClose` fires on Esc or on `el.close()`. Wiring it here means
      // a single source of truth handles all close paths.
      onClose={closeSideBySide}
      // Backdrop-click dismissal — native <dialog> doesn't do this on its
      // own. The check `e.target === e.currentTarget` ensures only clicks
      // on the dialog's own backdrop area (not its child content)
      // trigger close.
      onClick={(e) => {
        if (e.target === e.currentTarget) closeSideBySide();
      }}
      className="fixed inset-0 z-50 m-0 flex h-screen max-h-screen w-screen max-w-none flex-col bg-black/40 p-0 backdrop-blur-xs"
    >
      <div className="flex flex-1 flex-col bg-white shadow-2xl dark:bg-neutral-950">
        <header className="flex items-center justify-between border-neutral-200 border-b px-4 py-3 dark:border-neutral-800">
          <h2 className="font-semibold text-neutral-900 text-sm dark:text-neutral-100">
            Side-by-side: {revLabel}{' '}
            <span className="ml-2 font-normal text-neutral-500 dark:text-neutral-400">
              vs. live
            </span>
          </h2>
          <button
            type="button"
            onClick={closeSideBySide}
            className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            aria-label="Close side-by-side"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="flex flex-1 overflow-hidden">
          <Panels prev={rev.doc} next={liveDoc} diff={diff} />
        </div>
      </div>
    </dialog>
  );
}

/** Lays both documents out together, so they can share one origin. */
function Panels({
  prev,
  next,
  diff,
}: {
  prev: TPDocument;
  next: TPDocument;
  diff: DetailedRevisionDiff;
}) {
  // Session 81 — dagre is lazy-loaded; useGraphPositions and this dialog
  // share the same dynamically-imported `@/domain/layout` chunk. The
  // initial render shows empty panels for ~1 paint frame while the
  // module loads; once it arrives, positions appear.
  const [layouts, setLayouts] = useState<readonly PanelLayout[]>([]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const mod = await import('@/domain/layout');
      if (cancelled) return;
      const layOut = (doc: TPDocument): Positions => {
        const { nodes, edges } = mod.docToLayoutModel(doc);
        const auto = mod.computeLayout(nodes, edges, mod.layoutConfigToOptions(doc.layoutConfig));
        return allowsHandPlacement(doc.diagramType, 'flow')
          ? applyHandPlacement(doc, auto, () => CARD_SIZE)
          : auto;
      };
      setLayouts(fromSharedOrigin([layOut(prev), layOut(next)]));
    })();
    return () => {
      cancelled = true;
    };
  }, [prev, next]);

  return (
    <>
      <Panel
        label="Snapshot"
        doc={prev}
        layout={layouts[0] ?? EMPTY_LAYOUT}
        diff={diff}
        sideKind="prev"
      />
      <div className="w-px bg-neutral-200 dark:bg-neutral-800" aria-hidden />
      <Panel
        label="Live"
        doc={next}
        layout={layouts[1] ?? EMPTY_LAYOUT}
        diff={diff}
        sideKind="next"
      />
    </>
  );
}

function Panel({
  label,
  doc,
  layout,
  diff,
  sideKind,
}: {
  label: string;
  doc: TPDocument;
  layout: PanelLayout;
  diff: DetailedRevisionDiff;
  /** Which side of the diff this panel represents. The snapshot side
   *  shows removed-not-added entities (entities that existed in `prev`);
   *  the live side shows added-and-changed (entities that exist in `next`). */
  sideKind: 'prev' | 'next';
}) {
  const entities = useMemo(() => structuralEntities(doc), [doc]);

  return (
    <div className="relative flex-1 overflow-auto">
      <div className="sticky top-0 z-10 border-neutral-200 border-b bg-neutral-50/95 px-3 py-1.5 font-semibold text-[10px] text-neutral-500 uppercase tracking-wider backdrop-blur-sm dark:border-neutral-800 dark:bg-neutral-900/95 dark:text-neutral-400">
        {label}
      </div>
      <div
        className="relative"
        style={{ width: layout.width + 2 * PANEL_PAD, height: layout.height + 2 * PANEL_PAD }}
      >
        {/* Edges first so cards layer over them. */}
        <svg
          className="pointer-events-none absolute inset-0"
          width={layout.width + 2 * PANEL_PAD}
          height={layout.height + 2 * PANEL_PAD}
        >
          <title>{`${label} edges`}</title>
          {Object.values(doc.edges).map((edge) => {
            const src = layout.positions[edge.sourceId];
            const tgt = layout.positions[edge.targetId];
            if (!src || !tgt) return null;
            // Center the line on each box.
            const x1 = src.x + NODE_HALF_WIDTH + PANEL_PAD;
            const y1 = src.y + NODE_HALF_HEIGHT + PANEL_PAD;
            const x2 = tgt.x + NODE_HALF_WIDTH + PANEL_PAD;
            const y2 = tgt.y + NODE_HALF_HEIGHT + PANEL_PAD;
            const isAdded = diff.edgesAdded.has(edge.id);
            const isRemoved = diff.edgesRemoved.has(edge.id);
            const isChanged = diff.edgesChanged.has(edge.id);
            const stroke = isAdded
              ? '#10b981'
              : isRemoved
                ? '#ef4444'
                : isChanged
                  ? '#f59e0b'
                  : '#a3a3a3';
            return (
              <line
                key={edge.id}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={stroke}
                strokeWidth={isAdded || isRemoved || isChanged ? 2 : 1}
                strokeDasharray={isRemoved ? '4 4' : undefined}
              />
            );
          })}
        </svg>
        {entities.map((e) => {
          const pos = layout.positions[e.id];
          if (!pos) return null;
          const status = entityStatusFromDiff(diff, e.id);
          // Filter what to render per side: snapshot panel skips entities
          // *added* in live (they don't exist in this snapshot); live
          // panel skips entities *removed* from live (they don't exist
          // here either). Catch-all `unchanged` shows on both.
          if (sideKind === 'prev' && status === 'added') return null;
          if (sideKind === 'next' && status === 'removed') return null;
          return (
            <EntityCard
              key={e.id}
              entity={e}
              x={pos.x + PANEL_PAD}
              y={pos.y + PANEL_PAD}
              status={status}
              customClasses={doc.customEntityClasses}
            />
          );
        })}
      </div>
    </div>
  );
}

function EntityCard({
  entity,
  x,
  y,
  status,
  customClasses,
}: {
  entity: Entity;
  x: number;
  y: number;
  status: EntityDiffStatus;
  customClasses?: TPDocument['customEntityClasses'];
}) {
  const meta = resolveEntityTypeMeta(entity.type, customClasses);
  const ring =
    status === 'added'
      ? 'ring-2 ring-emerald-400 dark:ring-emerald-500'
      : status === 'removed'
        ? 'ring-2 ring-red-400 dark:ring-red-500 opacity-70'
        : status === 'changed'
          ? 'ring-2 ring-amber-400 dark:ring-amber-500'
          : '';
  return (
    <div
      className={`absolute flex items-stretch rounded-lg border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-900 ${ring}`}
      style={{ left: x, top: y, width: NODE_WIDTH, minHeight: NODE_MIN_HEIGHT }}
    >
      <div
        className="w-1.5 shrink-0 rounded-l-lg"
        style={{ backgroundColor: meta.stripeColor }}
        aria-hidden
      />
      <div className="flex flex-1 flex-col gap-1 px-3 py-2">
        <span className="font-medium text-[10px] text-neutral-500 uppercase tracking-wide dark:text-neutral-400">
          {meta.label}
          {status !== 'unchanged' && (
            <span className="ml-2 rounded-sm px-1 font-bold text-[9px] uppercase">
              {status === 'added' && (
                <span className="text-emerald-700 dark:text-emerald-300">added</span>
              )}
              {status === 'removed' && (
                <span className="text-red-700 dark:text-red-300">removed</span>
              )}
              {status === 'changed' && (
                <span className="text-amber-700 dark:text-amber-300">changed</span>
              )}
            </span>
          )}
        </span>
        <span
          className={`line-clamp-2 text-neutral-900 text-sm leading-snug dark:text-neutral-100 ${status === 'removed' ? 'line-through' : ''}`}
        >
          {entity.title || <span className="text-neutral-400 italic">Untitled</span>}
        </span>
      </div>
    </div>
  );
}
