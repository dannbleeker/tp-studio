import { ReactFlowProvider } from '@xyflow/react';
import clsx from 'clsx';
import { lazy, Suspense, useEffect } from 'react';
import { ConfirmDialogHost } from './components/ConfirmDialogHost';
import { BlocksRail } from './components/canvas/BlocksRail';
import { Canvas } from './components/canvas/Canvas';
import { CompareBanner } from './components/canvas/overlays/CompareBanner';
import { ContextMenu } from './components/canvas/overlays/ContextMenu';
import { PresentationStepThrough } from './components/canvas/overlays/PresentationStepThrough';
import { SelectionToolbar } from './components/canvas/overlays/SelectionToolbar';
import { SpeculationBanner } from './components/canvas/overlays/SpeculationBanner';
import { DocumentMeta } from './components/DocumentMeta';
import { CLRPanel } from './components/inspector/CLRPanel';
import { Inspector } from './components/inspector/Inspector';
import { PromptDialogHost } from './components/PromptDialogHost';
import { PrintLegend } from './components/print/PrintLegend';
import { Toaster } from './components/toast/Toaster';
import { CommandSearch } from './components/toolbar/CommandSearch';
import { HomeLogo } from './components/toolbar/HomeLogo';
import { MethodStepper } from './components/toolbar/MethodStepper';
import { OfflineIndicator } from './components/toolbar/OfflineIndicator';
import { TabStrip } from './components/toolbar/TabStrip';
import { TitleBadge } from './components/toolbar/TitleBadge';
import { TopBar } from './components/toolbar/TopBar';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { useGlobalKeyboard } from './hooks/useGlobalKeyboard';
import { usePrintCanvas } from './hooks/usePrintCanvas';
import { useThemeClass } from './hooks/useThemeClass';
import { useDocumentStore } from './store';
import { bootRecoveryStatus } from './store/documentSlice/docMetaSlice';
import { currentDoc } from './store/selectors';

// Modal dialogs and the find panel are mounted at the app root but rarely
// open. Defer their code via React.lazy so the initial bundle ships only
// what the user sees on first paint. Suspense fallback is `null` because
// these mount invisible — there's no skeleton to draw.
const HelpDialog = lazy(() =>
  import('./components/help/HelpDialog').then((m) => ({ default: m.HelpDialog }))
);
const AboutDialog = lazy(() =>
  import('./components/about/AboutDialog').then((m) => ({ default: m.AboutDialog }))
);
const DiceGameDialog = lazy(() =>
  import('./components/dice-game/DiceGameDialog').then((m) => ({ default: m.DiceGameDialog }))
);
const SettingsDialog = lazy(() =>
  import('./components/settings/SettingsDialog').then((m) => ({ default: m.SettingsDialog }))
);
const DocumentInspector = lazy(() =>
  import('./components/settings/DocumentInspector').then((m) => ({
    default: m.DocumentInspector,
  }))
);
const SearchPanel = lazy(() =>
  import('./components/search/SearchPanel').then((m) => ({ default: m.SearchPanel }))
);
const QuickCaptureDialog = lazy(() =>
  import('./components/quick-capture/QuickCaptureDialog').then((m) => ({
    default: m.QuickCaptureDialog,
  }))
);
const ThreeCloudWizard = lazy(() =>
  import('./components/three-cloud/ThreeCloudWizard').then((m) => ({
    default: m.ThreeCloudWizard,
  }))
);
const RevisionPanel = lazy(() =>
  import('./components/history/RevisionPanel').then((m) => ({ default: m.RevisionPanel }))
);
const CommentsPanel = lazy(() =>
  import('./components/comments/CommentsPanel').then((m) => ({ default: m.CommentsPanel }))
);
const ReadAllAtOnceDialog = lazy(() =>
  import('./components/walkthrough/ReadAllAtOnceDialog').then((m) => ({
    default: m.ReadAllAtOnceDialog,
  }))
);
const WalkthroughOverlay = lazy(() =>
  import('./components/walkthrough/WalkthroughOverlay').then((m) => ({
    default: m.WalkthroughOverlay,
  }))
);
const SideBySideDialog = lazy(() =>
  import('./components/history/SideBySideDialog').then((m) => ({
    default: m.SideBySideDialog,
  }))
);
const PrintPreviewDialog = lazy(() =>
  import('./components/print/PrintPreviewDialog').then((m) => ({
    default: m.PrintPreviewDialog,
  }))
);
// Session 105 / Tier 1 #5 — `PrintAppendix` only renders during
// browser print (it's `display: none` on screen via `print.css`).
// Was previously eager-loaded, pulling 124 LOC + the
// `structuralEntities` traversal into the index chunk. Lazy-load
// it so the chunk only materializes when print preview / Cmd+P
// fires. Suspense fallback is `null` — the appendix is invisible
// on screen anyway, and by the time the browser print dialog
// opens, the chunk will have loaded.
const PrintAppendix = lazy(() =>
  import('./components/print/PrintAppendix').then((m) => ({ default: m.PrintAppendix }))
);
const PrintReasoning = lazy(() =>
  import('./components/print/PrintReasoning').then((m) => ({ default: m.PrintReasoning }))
);
// Session 90 — diagram-type + export pickers replace 14 + 17 palette
// commands respectively. Both are lazy because they only appear via
// explicit palette commands; their dependency trees (entityTypeMeta,
// EXAMPLE_BY_DIAGRAM, the full exporter list) shouldn't load on first
// paint.
const DiagramTypePickerDialog = lazy(() =>
  import('./components/diagrams/DiagramTypePickerDialog').then((m) => ({
    default: m.DiagramTypePickerDialog,
  }))
);
const ExportPickerDialog = lazy(() =>
  import('./components/export/ExportPickerDialog').then((m) => ({
    default: m.ExportPickerDialog,
  }))
);
const ImportPickerDialog = lazy(() =>
  import('./components/import/ImportPickerDialog').then((m) => ({
    default: m.ImportPickerDialog,
  }))
);
const ImportEntityPickerDialog = lazy(() =>
  import('./components/import/ImportEntityPickerDialog').then((m) => ({
    default: m.ImportEntityPickerDialog,
  }))
);
const LinkEntityPickerDialog = lazy(() =>
  import('./components/import/LinkEntityPickerDialog').then((m) => ({
    default: m.LinkEntityPickerDialog,
  }))
);
const EdgeScrutinyDialog = lazy(() =>
  import('./components/inspector/EdgeScrutinyDialog').then((m) => ({
    default: m.EdgeScrutinyDialog,
  }))
);
const JonahQuickCheckDialog = lazy(() =>
  import('./components/inspector/JonahQuickCheckDialog').then((m) => ({
    default: m.JonahQuickCheckDialog,
  }))
);
const ObstacleIoIntakeDialog = lazy(() =>
  import('./components/prt/ObstacleIoIntakeDialog').then((m) => ({
    default: m.ObstacleIoIntakeDialog,
  }))
);
const AnalysisJourneyDialog = lazy(() =>
  import('./components/journey/AnalysisJourneyDialog').then((m) => ({
    default: m.AnalysisJourneyDialog,
  }))
);
const InjectionFlowerDialog = lazy(() =>
  import('./components/inspector/InjectionFlowerDialog').then((m) => ({
    default: m.InjectionFlowerDialog,
  }))
);
const WhiteboardPasteDialog = lazy(() =>
  import('./components/import/WhiteboardPasteDialog').then((m) => ({
    default: m.WhiteboardPasteDialog,
  }))
);
const PatternLibraryDialog = lazy(() =>
  import('./components/patterns/PatternLibraryDialog').then((m) => ({
    default: m.PatternLibraryDialog,
  }))
);
// Session 88 (Batch 2) — CommandPalette was eagerly imported; its tree
// pulls in every command file (9 files of `*Commands` arrays) plus the
// new icon map. None of that is needed on first paint — the palette
// only renders when the user hits Cmd/Ctrl+K, by which point the
// chunk has had several seconds to lazy-load in the background.
const CommandPalette = lazy(() =>
  import('./components/command-palette/CommandPalette').then((m) => ({
    default: m.CommandPalette,
  }))
);
// Session 183 — the Start (workspace) surface. Only renders when a Start section
// is active (default is the editor), so lazy-load it to keep the whole start/*
// tree + the thumbnail renderer out of the first-paint index chunk.
const StartPage = lazy(() =>
  import('./components/start/StartPage').then((m) => ({ default: m.StartPage }))
);

/**
 * Print-only header. Hidden in normal view by the print.css `.print-only`
 * default; the print stylesheet flips it on. Inserts the document title,
 * optional author, and optional description so a "Save as PDF" capture
 * carries the doc metadata at the top of the first page.
 */
function PrintHeader() {
  const title = useDocumentStore((s) => currentDoc(s).title);
  const author = useDocumentStore((s) => currentDoc(s).author);
  const description = useDocumentStore((s) => currentDoc(s).description);
  return (
    <div className="print-only">
      <h1>{title || 'Untitled'}</h1>
      {author && <div className="print-author">by {author}</div>}
      {description && <div className="print-description">{description}</div>}
    </div>
  );
}

// Captured once at module load. The footer reflects when the app session
// started; that's accurate enough for "Exported on" — re-computing on every
// render is wasted work since the date won't change inside a session, and
// the user can always reload before printing across midnight.
const PRINT_DATE_STAMP = (() => {
  const today = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
})();

function PrintFooter() {
  return <div className="print-footer">Exported {PRINT_DATE_STAMP} · TP Studio</div>;
}

// FL-EX9 / FL-CO1 — module-level guards: StrictMode double-invokes `App`'s
// effects but never the module init. The recovery toast fires once per load;
// the share hash is only held while that link is loading, so the same link
// can be pasted again later.
let recoveryToastShown = false;
let shareHashLoading: string | null = null;

export function App() {
  useThemeClass();
  useGlobalKeyboard();
  usePrintCanvas();
  const showToast = useDocumentStore((s) => s.showToast);
  const openDocInTab = useDocumentStore((s) => s.openDocInTab);
  const setBrowseLocked = useDocumentStore((s) => s.setBrowseLocked);
  // Session 135 / spec gap #9 Phase 1B — read the app-mode at the
  // root so per-mode chrome conditions live next to the components
  // they gate. `'presentation'` hides every chrome surface except
  // the canvas; `'workshop'` adds a body class that bumps text
  // sizes via the stylesheet (see `styles/index.css` for the
  // workshop class rules); `'guided'` is reserved for the next
  // phase (auto-open method checklist + creation wizards).
  const appMode = useDocumentStore((s) => s.appMode);
  const isPresentation = appMode === 'presentation';
  // Session 180 / E6 — reader mode hides the inspector (like presentation),
  // but keeps the tab strip + header visible so the user can navigate docs.
  const isReader = appMode === 'reader';
  // Session 182 — the Logic-check (CLR) panel takes over the right dock from the
  // Inspector when open (mutually exclusive).
  const clrPanelOpen = useDocumentStore((s) => s.clrPanelOpen);
  // Session 183 — the Start (workspace) surface. Non-null → render the Start
  // shell instead of the editor chrome + canvas.
  const startSection = useDocumentStore((s) => s.startSection);
  // Session 188 — the method-path strip is collapsible (persisted); when
  // collapsed it is fully hidden and reopened from the ⋮ overflow menu.
  const methodPathCollapsed = useDocumentStore((s) => s.methodPathCollapsed);

  // FL-EX9: surface a recovery toast when the previous session ended
  // unexpectedly.
  useEffect(() => {
    if (recoveryToastShown) return;
    recoveryToastShown = true;
    if (bootRecoveryStatus.recoveredFromBackup) {
      showToast(
        'info',
        'Recovered from backup — the previous session ended unexpectedly. The latest saved snapshot was used.'
      );
    } else if (bootRecoveryStatus.recoveredFromLiveDraftOnly) {
      showToast(
        'info',
        'Recovered unsaved edits — the committed snapshot was unreadable, but your live draft was intact.'
      );
    }
    // Independent of the two above, which only ever describe the ACTIVE doc. A
    // background tab whose body failed to parse was dropped from the order and
    // never mentioned — two tabs in, one out, in silence.
    if (bootRecoveryStatus.lostTabs > 0) {
      const n = bootRecoveryStatus.lostTabs;
      showToast(
        'error',
        `Couldn't reopen ${n} tab${n === 1 ? '' : 's'} — ${n === 1 ? 'its' : 'their'} saved copy was unreadable. Any other open tabs are unaffected.`
      );
    }
  }, [showToast]);

  // FL-CO1: if the URL fragment carries a share payload, load the
  // shared doc into the store and auto-engage Browse Lock so the
  // receiver can't accidentally edit it. Routed through `openDocInTab`
  // so the shared doc opens in a NEW tab by default (the receiver's own
  // work stays in its own tab); in opt-out "replace" mode `setDocument`'s
  // built-in safety snapshot preserves the outgoing doc as a revision.
  // Runs at boot and on `hashchange` (a link pasted into an open tab's address
  // bar doesn't reload the page). No cancel-on-cleanup: StrictMode's cleanup
  // would discard the only load, and the store outlives the component.
  useEffect(() => {
    const loadShareLink = async () => {
      const hash = window.location.hash;
      if (!hash.startsWith('#!share=') || hash === shareHashLoading) return;
      shareHashLoading = hash;
      // Lazy — `shareLink` (CompressionStream + the doc decoder) only loads on the
      // <1% `#!share=` path, so it leaves the main `index` chunk (bundle #6).
      const { clearShareHash, parseShareHash } = await import('./services/shareLink');
      try {
        const shared = await parseShareHash(hash);
        if (!shared) return;
        openDocInTab(shared);
        setBrowseLocked(true);
        clearShareHash();
        showToast(
          'success',
          'Loaded from share link. Browse Lock is on — toggle it off to edit your own copy.'
        );
      } catch (err) {
        clearShareHash();
        showToast('error', err instanceof Error ? err.message : 'Share link could not be opened.');
      } finally {
        if (shareHashLoading === hash) shareHashLoading = null;
      }
    };
    const onHashChange = () => void loadShareLink();
    onHashChange();
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [openDocInTab, setBrowseLocked, showToast]);

  return (
    <main
      // Session 135 — name the main landmark so screen readers announce
      // "main, TP Studio canvas" when entering, not just "main." Part of
      // the canvas a11y push (slice 3).
      aria-label="TP Studio canvas"
      className={clsx(
        // `relative` makes <main> the containing block for the always-mounted,
        // off-screen slide panels (Comments / Revision, `absolute right-0
        // translate-x-full`), so its `overflow-hidden` clips them and they never
        // add horizontal document scroll — including on the Start surface, which
        // (unlike the editor) has no other positioned ancestor to clip them.
        'relative flex h-screen w-screen flex-col overflow-hidden',
        appMode === 'workshop' && 'app-mode-workshop',
        appMode === 'presentation' && 'app-mode-presentation',
        appMode === 'reader' && 'app-mode-reader'
      )}
    >
      <DocumentMeta />
      <PrintHeader />
      <PrintLegend />
      {/* Session 183 — the Start (workspace) surface replaces the editor chrome
          + canvas when a Start section is active (never in presentation, which
          is a focused projection of one doc). The dialog/overlay block further
          down stays mounted in both views, so ⌘K, toasts, and the pickers work
          on the Start page too. */}
      {startSection !== null && !isPresentation ? (
        <Suspense fallback={null}>
          <StartPage />
        </Suspense>
      ) : (
        <>
          {/* Chrome header — the tab strip + a (title · toolbar) band. A real
          flex-column header now, not floating `absolute` overlays, so it
          never overlaps the canvas or the Inspector. Hidden in presentation
          mode (full-bleed canvas). */}
          {!isPresentation && (
            <header className="relative z-30 shrink-0" data-component="app-chrome">
              <TabStrip />
              {/* Session 182 — three-zone band: home/logo + doc title (left) ·
              command/search (centre) · action clusters (right). */}
              <div className="flex items-center gap-2 border-neutral-200 border-b bg-white px-3 py-1.5 dark:border-neutral-800 dark:bg-neutral-950">
                <div className="flex min-w-0 shrink items-center gap-2">
                  <HomeLogo />
                  <TitleBadge />
                </div>
                <div className="flex min-w-0 flex-1 justify-center">
                  <CommandSearch />
                </div>
                <TopBar />
              </div>
              {/* Session 182 — method-path stepper (hidden in reader's minimal chrome).
                  Session 188 — collapsible; hidden when methodPathCollapsed. */}
              {!isReader && !methodPathCollapsed && <MethodStepper />}
            </header>
          )}
          {/* The canvas, its overlays, and the Inspector live in a flex-1
          content row beneath the header. The Inspector is `absolute` within
          this `relative` row, so it starts below the header — no overlap with
          the TopBar / tab strip. `data-print-canvas` lets print.css pin this
          row to a fixed box while `body.printing` is set (see usePrintCanvas). */}
          <div className="flex flex-1 flex-row overflow-hidden">
            {/* Session 182 — Building Blocks rail: type-led entity creation, left of
            the canvas. Hidden in presentation / reader (chrome). Sibling of the
            print-canvas row so `data-print-canvas` + the Inspector's positioning
            context are untouched. */}
            {!isPresentation && !isReader && <BlocksRail />}
            <div className="relative min-w-0 flex-1 overflow-hidden" data-print-canvas>
              {/* Session 95 — `ReactFlowProvider` hoisted here so the
            SelectionToolbar + future canvas overlays can read React Flow's
            state via `useRFStore` from outside the Canvas component. */}
              <ReactFlowProvider>
                {/* Session 113 — Canvas wrapped in its own ErrorBoundary. React
            Flow is a third-party renderer; an internal crash there
            previously surfaced through the root boundary and froze the
            entire app on the crash screen. Scoped here so a Canvas
            crash leaves the TopBar / Inspector / palette usable and
            the user can at least save / export / load a different
            doc. */}
                <ErrorBoundary label="Canvas">
                  <Canvas />
                </ErrorBoundary>
                {/* Session 95 — selection-anchored floating toolbar.
            Mounted inside the provider but outside Canvas's render
            tree so it doesn't get re-mounted on Canvas re-renders.
            ErrorBoundary scopes any crash so the canvas stays
            usable. */}
                {!isPresentation && (
                  <ErrorBoundary label="Selection toolbar">
                    <SelectionToolbar />
                  </ErrorBoundary>
                )}
                {/* Session 135 / spec gap #9 Phase 1C — Presentation
            step-through control. Self-gated on `appMode ===
            'presentation'` inside the component, so it only mounts
            chrome when the mode is active. Lives inside the
            ReactFlowProvider so `useReactFlow().fitView({...})` is
            available for the focus-on-step behaviour. */}
                <ErrorBoundary label="Presentation step-through">
                  <PresentationStepThrough />
                </ErrorBoundary>
              </ReactFlowProvider>
              <ErrorBoundary label="Compare banner">
                <CompareBanner />
              </ErrorBoundary>
              <ErrorBoundary label="Speculation banner">
                <SpeculationBanner />
              </ErrorBoundary>
              {/* Nested ErrorBoundaries scope a crash to a single panel — the
          canvas stays usable if (say) the Inspector blows up on a bad
          warning derivation, and vice versa. The root boundary wrapping
          all of <App /> still catches anything that escapes a panel. */}
              {!isPresentation &&
                !isReader &&
                (clrPanelOpen ? (
                  <ErrorBoundary label="Logic check">
                    <CLRPanel />
                  </ErrorBoundary>
                ) : (
                  <ErrorBoundary label="Inspector">
                    <Inspector />
                  </ErrorBoundary>
                ))}
              {/* Session 210 — the History and Comments panels use the same
                  `absolute top-0 right-0 h-full` geometry as the Inspector and
                  their own comments say they mirror it, but they were mounted
                  in the dialog Suspense block at the bottom of <main>. Their
                  containing block was therefore the whole viewport, not this
                  content row, so `top-0` put their headers — the "History"
                  title, the close button, most of "Snapshot now" — behind the
                  tab strip and TopBar. Mounted here they resolve against the
                  same box the Inspector does. */}
              <Suspense fallback={null}>
                <ErrorBoundary label="Revision history">
                  <RevisionPanel />
                </ErrorBoundary>
                <ErrorBoundary label="Comments panel">
                  <CommentsPanel />
                </ErrorBoundary>
              </Suspense>
            </div>
          </div>
        </>
      )}
      {/* Mounted here, not in the TopBar, because the TopBar is part of the
          editor chrome that the Start surface *replaces* — and opening the app
          cold with no network lands on Start, which is exactly the moment the
          user needs to be told the network is the problem and not the app. */}
      <OfflineIndicator />
      <ContextMenu />
      <Suspense fallback={null}>
        {/* Session 113 — wrap the remaining lazy dialogs / overlays in
            their own ErrorBoundaries so a render fault in any one
            doesn't escape to the root crash screen. Settings /
            Document-details / Revision-history / Side-by-side /
            Print-preview / Template-picker / Diagram-picker /
            Export-picker already had boundaries; the seven below
            (palette / help / about / search / quick-capture /
            walkthrough) were the remaining gap. Each is a self-
            contained dialog or overlay so the boundary scope matches
            the natural failure boundary. */}
        <ErrorBoundary label="Command palette">
          <CommandPalette />
        </ErrorBoundary>
        <ErrorBoundary label="Help dialog">
          <HelpDialog />
        </ErrorBoundary>
        <ErrorBoundary label="About dialog">
          <AboutDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Dice game">
          <DiceGameDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Settings">
          <SettingsDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Document details">
          <DocumentInspector />
        </ErrorBoundary>
        <ErrorBoundary label="Search panel">
          <SearchPanel />
        </ErrorBoundary>
        <ErrorBoundary label="Quick capture">
          <QuickCaptureDialog />
        </ErrorBoundary>
        <ErrorBoundary label="3-cloud wizard">
          <ThreeCloudWizard />
        </ErrorBoundary>
        <ErrorBoundary label="Walkthrough overlay">
          <WalkthroughOverlay />
        </ErrorBoundary>
        <ErrorBoundary label="Read-all-at-once dialog">
          <ReadAllAtOnceDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Side-by-side compare">
          <SideBySideDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Print preview">
          <PrintPreviewDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Diagram-type picker">
          <DiagramTypePickerDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Export picker">
          <ExportPickerDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Import picker">
          <ImportPickerDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Import-entity picker">
          <ImportEntityPickerDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Link-entity picker">
          <LinkEntityPickerDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Edge scrutiny dialog">
          <EdgeScrutinyDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Jonah quick-check dialog">
          <JonahQuickCheckDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Obstacle/IO intake dialog">
          <ObstacleIoIntakeDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Analysis journey dialog">
          <AnalysisJourneyDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Injection flower dialog">
          <InjectionFlowerDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Whiteboard paste dialog">
          <WhiteboardPasteDialog />
        </ErrorBoundary>
        <ErrorBoundary label="Pattern library dialog">
          <PatternLibraryDialog />
        </ErrorBoundary>
      </Suspense>
      <ConfirmDialogHost />
      <PromptDialogHost />
      <Toaster />
      <Suspense fallback={null}>
        <PrintAppendix />
        <PrintReasoning />
      </Suspense>
      <PrintFooter />
    </main>
  );
}
