import clsx from 'clsx';
import { BookOpen, Eye, GitBranch, History, Link2, Lock, Search, Sparkles } from 'lucide-react';
import { useShallow } from 'zustand/shallow';
import { DataComponent } from '@/components/dataComponentNames';
import { useDocumentStore } from '@/store';

/**
 * Session 87 (S24) — Global status strip.
 *
 * Pre-fix, several "secondary" mode states had no centralized
 * indicator: the user could be browsing a locked doc, hoisted into a
 * group, with the history panel open, with a creation wizard active,
 * with the search panel open, AND in compare mode — and the only
 * signal for each was a distinct piece of chrome scattered across the
 * UI. Easy to lose track.
 *
 * This strip renders a small chip per ACTIVE state, bottom-right of
 * the canvas. Inactive states don't render. When nothing is active
 * the strip itself renders nothing (no empty padding chrome).
 *
 * Each chip is informational only (no interactive controls) — clicking
 * it focuses the relevant primary surface (e.g. clicking the History
 * chip toggles the history panel). The chips are *summaries*; the
 * existing buttons / panels / breadcrumbs remain the authoritative
 * controls.
 *
 * Anchored bottom-RIGHT to stay clear of the bottom-left Controls /
 * MiniMap stack and the centered Toaster.
 */
export function StatusStrip() {
  const {
    browseLocked,
    isReaderMode,
    hoistedGroupId,
    historyPanelOpen,
    creationWizardActive,
    searchOpen,
    compareRevisionId,
    canvasMode,
    setBrowseLocked,
    setAppMode,
    toggleHistoryPanel,
    closeSearch,
    closeCompare,
    unhoist,
    closeCreationWizard,
    cancelEdgeJoinMode,
    cancelPendingEdge,
  } = useDocumentStore(
    useShallow((s) => ({
      browseLocked: s.browseLocked,
      // Session 180 / E6 — reader mode chip (click to exit).
      isReaderMode: s.appMode === 'reader',
      hoistedGroupId: s.hoistedGroupId,
      historyPanelOpen: s.historyPanelOpen,
      creationWizardActive: s.creationWizard !== null,
      searchOpen: s.searchOpen,
      compareRevisionId: s.compareRevisionId,
      canvasMode: s.canvasMode,
      setBrowseLocked: s.setBrowseLocked,
      setAppMode: s.setAppMode,
      toggleHistoryPanel: s.toggleHistoryPanel,
      closeSearch: s.closeSearch,
      closeCompare: s.closeCompare,
      unhoist: s.unhoist,
      closeCreationWizard: s.closeCreationWizard,
      cancelEdgeJoinMode: s.cancelEdgeJoinMode,
      cancelPendingEdge: s.cancelPendingEdge,
    }))
  );

  const chips: {
    key: string;
    label: string;
    /** For a chip whose label is an instruction: what clicking it does instead. */
    cancel?: string;
    Icon: typeof Lock;
    onClick: () => void;
    tone: string;
  }[] = [];

  // Session 180 / E6 — reader mode chip. Appears BEFORE browse lock
  // (it's the primary mode indicator; browse lock is a secondary detail).
  // Click exits reader mode and returns to expert mode.
  if (isReaderMode) {
    chips.push({
      key: 'reader',
      label: 'Reader mode',
      Icon: BookOpen,
      tone: 'indigo',
      onClick: () => setAppMode('expert'),
    });
  }
  if (browseLocked) {
    chips.push({
      key: 'lock',
      label: 'Browse Lock',
      Icon: Lock,
      tone: 'violet',
      onClick: () => setBrowseLocked(false),
    });
  }
  if (hoistedGroupId) {
    // Hoist is shown elsewhere via the Breadcrumb. The chip here is a
    // shortcut to exit; clicking it clears the hoist. (Breadcrumb still
    // works for navigating IN to a group.)
    chips.push({
      key: 'hoist',
      label: 'Hoisted',
      Icon: GitBranch,
      tone: 'amber',
      onClick: unhoist,
    });
  }
  if (historyPanelOpen) {
    chips.push({
      key: 'history',
      label: 'History',
      Icon: History,
      tone: 'sky',
      onClick: toggleHistoryPanel,
    });
  }
  if (creationWizardActive) {
    chips.push({
      key: 'wizard',
      label: 'Wizard',
      Icon: Sparkles,
      tone: 'indigo',
      onClick: closeCreationWizard,
    });
  }
  if (searchOpen) {
    chips.push({
      key: 'search',
      label: 'Search',
      Icon: Search,
      tone: 'neutral',
      onClick: closeSearch,
    });
  }
  if (compareRevisionId) {
    chips.push({
      key: 'compare',
      label: 'Compare',
      Icon: Eye,
      tone: 'emerald',
      onClick: closeCompare,
    });
  }
  // Session 133 — edge-join mode. Active while the user has invoked
  // "AND-join with another edge…" but hasn't yet clicked the second
  // edge. The chip's click cancels the pending join, mirroring the
  // chip-cancels-mode contract of the others.
  if (canvasMode.kind === 'edge-join') {
    chips.push({
      key: 'edge-join',
      label: 'Click another edge to AND-join',
      cancel: 'Cancel the AND-join',
      Icon: Link2,
      tone: 'indigo',
      onClick: cancelEdgeJoinMode,
    });
  }
  // Session 135 — a11y slice 5. Pending keyboard edge-creation: a chip
  // explaining the next step ("select target, palette → Complete edge").
  // Click cancels the pending edge, parallel to the join-mode chip.
  if (canvasMode.kind === 'pending-edge') {
    chips.push({
      key: 'pending-edge',
      label: 'Select target, then palette → Complete edge',
      cancel: 'Cancel the new edge',
      Icon: Link2,
      tone: 'indigo',
      onClick: cancelPendingEdge,
    });
  }

  if (chips.length === 0) return null;

  return (
    <aside
      data-component={DataComponent.StatusStrip}
      aria-label="Active modes"
      className="pointer-events-none absolute right-4 bottom-4 z-10 flex flex-wrap items-center justify-end gap-1.5"
    >
      {chips.map(({ key, label, cancel, Icon, onClick, tone }) => (
        <button
          key={key}
          type="button"
          onClick={onClick}
          // Clicking a chip dismisses the corresponding mode (unlock,
          // exit hoist, close panel, close wizard, etc.). The verb
          // varies, the gesture is consistent — "click to leave this
          // mode."
          title={cancel ?? `Click to exit ${label}`}
          aria-label={cancel ? `${label}. ${cancel}` : `Exit ${label}`}
          className={clsx(
            'pointer-events-auto flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium text-[10px] shadow-xs backdrop-blur-xs transition',
            // Tone palette — keeps the strip readable in both light
            // and dark themes without one-off per-chip Tailwind
            // overrides bleeding into every spot.
            tone === 'violet' &&
              'border-violet-300 bg-violet-50/95 text-violet-800 hover:bg-violet-100 dark:border-violet-800 dark:bg-violet-950/80 dark:text-violet-200 dark:hover:bg-violet-900',
            tone === 'amber' &&
              'border-amber-300 bg-amber-50/95 text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/80 dark:text-amber-200 dark:hover:bg-amber-900',
            tone === 'sky' &&
              'border-sky-300 bg-sky-50/95 text-sky-800 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/80 dark:text-sky-200 dark:hover:bg-sky-900',
            tone === 'indigo' &&
              'border-indigo-300 bg-indigo-50/95 text-indigo-800 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/80 dark:text-indigo-200 dark:hover:bg-indigo-900',
            tone === 'neutral' &&
              'border-neutral-300 bg-neutral-50/95 text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900/80 dark:text-neutral-300 dark:hover:bg-neutral-800',
            tone === 'emerald' &&
              'border-emerald-300 bg-emerald-50/95 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-200 dark:hover:bg-emerald-900'
          )}
        >
          <Icon className="h-3 w-3" aria-hidden />
          {label}
        </button>
      ))}
    </aside>
  );
}
