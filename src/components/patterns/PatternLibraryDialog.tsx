import clsx from 'clsx';
import { useEffect, useState } from 'react';
import { diagramLabel } from '@/domain/entityPalettes';
import { PATTERNS } from '@/domain/patterns';
import type { DiagramType } from '@/domain/types';
import { useT } from '@/i18n/useT';
import { getCanvasInstance } from '@/services/canvasRef';
import { mergeDocIntoActive } from '@/services/clipboard';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import { CARD_FOCUS } from '../ui/focusClasses';
import { LargeDialog } from '../ui/LargeDialog';
import { undoRestoreAction } from '../ui/loadToast';

/**
 * Session 134 — pattern-library picker.
 *
 * Closes minor gap #4 (sub-item A) from the spec gap analysis:
 * "reusable domain templates". A growing library of curated starter
 * diagrams for common TOC scenarios. Distinct from the
 * DiagramTypePickerDialog (which loads one example per diagram type)
 * — this dialog lists every pattern in the registry, optionally
 * filtered to one diagram type via the chip row at the top.
 *
 * UX: cards arranged in a 2-3 column grid (matches the diagram
 * picker), each card carrying a diagram-type chip + pattern label +
 * one-line hint. Click → load with an undo toast (same pattern as
 * the diagram picker's "Load example" mode).
 *
 * The filter chip row supports "All" plus every diagram type that has
 * at least one pattern in the registry (computed from `PATTERNS` so
 * future additions auto-surface).
 */

// Diagram types that appear in the chip row, in the same operational
// flow order as the DiagramTypePickerDialog so the two pickers feel
// like the same family. Anything without patterns is filtered out at
// render time.
const FILTER_ORDER: DiagramType[] = [
  'crt',
  'frt',
  'prt',
  'tt',
  'ec',
  'goalTree',
  'st',
  'nbr',
  'id',
  'freeform',
];

const fitViewAfterLoad = (): void => {
  if (typeof window === 'undefined') return;
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      getCanvasInstance()?.fitView({ padding: 0.4, maxZoom: 1.2 });
    });
  });
};

export function PatternLibraryDialog() {
  const t = useT();
  const pl = t.patternLibrary;
  const state = useDocumentStore((s) => s.patternLibraryOpen);
  const close = useDocumentStore((s) => s.closePatternLibrary);
  const setDocument = useDocumentStore((s) => s.setDocument);
  const openDocInTab = useDocumentStore((s) => s.openDocInTab);
  const showToast = useDocumentStore((s) => s.showToast);
  // Session 193 — "Insert into current diagram" is offered only for a pattern
  // whose diagram type matches the open doc AND when that doc already has
  // content (inserting into an empty doc is just the plain "open" case).
  const docType = useDocumentStore((s) => currentDoc(s).diagramType);
  const docHasEntities = useDocumentStore((s) => Object.keys(currentDoc(s).entities).length > 0);

  // Local filter state is seeded from the open-payload but the user can
  // change it afterwards. The component stays mounted between openings, so
  // re-seed whenever a new payload arrives (each open creates one).
  const [filter, setFilter] = useState<DiagramType | 'all'>(state?.filter ?? 'all');
  useEffect(() => {
    if (state) setFilter(state.filter);
  }, [state]);

  if (!state) return null;

  const available = new Set(PATTERNS.map((p) => p.diagramType));
  const chips = ['all' as const, ...FILTER_ORDER.filter((t) => available.has(t))];

  const visible = filter === 'all' ? PATTERNS : PATTERNS.filter((p) => p.diagramType === filter);

  const handlePick = (patternId: string): void => {
    const pattern = PATTERNS.find((p) => p.id === patternId);
    if (!pattern) return;
    const previousDoc = currentDoc(useDocumentStore.getState());
    const openedNewTab = openDocInTab(pattern.build());
    fitViewAfterLoad();
    showToast(
      'success',
      openedNewTab
        ? pl.openedToast({ pattern: pattern.label })
        : pl.loadedToast({ pattern: pattern.label }),
      undoRestoreAction(openedNewTab, previousDoc, setDocument)
    );
    close();
  };

  // Session 193 — merge the template's subgraph into the open document instead
  // of replacing it. `mergeDocIntoActive` is one doc-history step, so Ctrl/Cmd+Z
  // removes the insert — no bespoke undo toast needed (unlike the new-tab path).
  const handleInsert = (patternId: string): void => {
    const pattern = PATTERNS.find((p) => p.id === patternId);
    if (!pattern) return;
    const { entities } = mergeDocIntoActive(pattern.build());
    fitViewAfterLoad();
    showToast('success', pl.insertedToast({ pattern: pattern.label, entities }));
    close();
  };

  return (
    <LargeDialog
      open={true}
      onClose={close}
      title={pl.title}
      subtitle={pl.subtitle}
      closeAriaLabel={pl.close}
    >
      {/* Session 135 — `<fieldset>` + visually-hidden `<legend>` is
          the canonical accessible pattern for "a labelled group of
          related controls." Biome's `useSemanticElements` rule
          replaces a plain `<div role="group">`; the legend names the
          group for screen readers while staying out of the visual
          layout via `sr-only`. UA-default fieldset chrome (border,
          padding, inline margin) is reset with `border-0 p-0 m-0`. */}
      <fieldset className="m-0 mb-3 flex flex-wrap gap-1.5 border-0 p-0">
        <legend className="sr-only">{pl.filterLegend}</legend>
        {chips.map((c) => {
          const isActive = filter === c;
          const label = c === 'all' ? pl.filterAll : diagramLabel(t, c);
          const count =
            c === 'all' ? PATTERNS.length : PATTERNS.filter((p) => p.diagramType === c).length;
          return (
            <button
              key={c}
              type="button"
              onClick={() => setFilter(c)}
              aria-pressed={isActive}
              className={clsx(
                'rounded-full border px-2.5 py-0.5 font-medium text-[11px] transition',
                isActive
                  ? 'border-accent-500 bg-accent-100 text-accent-800 dark:border-accent-400 dark:bg-accent-950 dark:text-accent-200'
                  : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300 hover:bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800'
              )}
            >
              {label} <span className="ml-0.5 opacity-70">({count})</span>
            </button>
          );
        })}
      </fieldset>

      {visible.length === 0 ? (
        <p className="px-1 py-6 text-center text-neutral-500 text-sm dark:text-neutral-400">
          {pl.empty}
        </p>
      ) : (
        <ul
          className="grid min-h-40 grid-cols-1 content-start gap-3 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3"
          aria-label={pl.listLabel}
        >
          {visible.map((pattern) => {
            const canInsert = docHasEntities && pattern.diagramType === docType;
            return (
              <li key={pattern.id} className="relative">
                <button
                  type="button"
                  onClick={() => handlePick(pattern.id)}
                  aria-label={pl.load({ pattern: pattern.label })}
                  className={clsx(
                    'group flex h-full w-full flex-col gap-1.5 rounded-md border border-neutral-200 bg-white p-3 text-left transition',
                    'hover:border-accent-400 hover:bg-accent-50/40',
                    CARD_FOCUS,
                    'dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-accent-500 dark:hover:bg-accent-950/40'
                  )}
                >
                  <span className="self-start rounded-sm bg-accent-100 px-1.5 py-0 font-semibold text-[9px] text-accent-700 uppercase tracking-wide dark:bg-accent-950 dark:text-accent-200">
                    {diagramLabel(t, pattern.diagramType)}
                  </span>
                  <h3 className="font-medium text-neutral-900 text-sm leading-tight dark:text-neutral-100">
                    {pattern.label}
                  </h3>
                  <p className="text-neutral-600 text-xs leading-snug dark:text-neutral-400">
                    {pattern.hint}
                  </p>
                </button>
                {/* Session 193 — insert into the open diagram (same type only).
                    A sibling of the card button (not nested — that's invalid
                    HTML), overlaid at the top-right corner. */}
                {canInsert && (
                  <button
                    type="button"
                    onClick={() => handleInsert(pattern.id)}
                    title={pl.insertTitle}
                    className="absolute top-2 right-2 z-10 rounded-md border border-accent-300 bg-white/95 px-1.5 py-0.5 font-medium text-[10px] text-accent-700 shadow-sm transition hover:bg-accent-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400 dark:border-accent-700 dark:bg-neutral-900/95 dark:text-accent-300 dark:hover:bg-accent-950"
                  >
                    {pl.insertHere}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </LargeDialog>
  );
}
