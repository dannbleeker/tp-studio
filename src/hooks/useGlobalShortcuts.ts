import { useEffect } from 'react';
import { useShallow } from 'zustand/shallow';
import { createDocument } from '@/domain/factory';
import { guardWriteOrToast } from '@/services/browseLock';
import { getCanvasInstance } from '@/services/canvasRef';
import {
  copySelection,
  cutSelection,
  duplicateSelection,
  pasteClipboard,
} from '@/services/clipboard';
import { prefersReducedMotion } from '@/services/prefersReducedMotion';
import { isStandalonePWA } from '@/services/pwa';
import { saveToLinkedFile } from '@/services/saveToLinkedFile';
import { flushPersist } from '@/services/storage/persistDebounced';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import { hasEscapeLayer } from './escapeLayers';
import { isEditableTarget, isImeComposing, isInteractiveTarget } from './keyboardUtils';
import { isDialogOpen, isDocumentKeyboardBlocked } from './useCanvasInteractionState';

/**
 * Selection-agnostic global keyboard shortcuts. Everything that does not
 * depend on what the user has selected lives here — palette open, save,
 * settings, find, quick capture, clipboard, undo/redo, the Esc cascade,
 * and the +/-/0 zoom keys. Shortcuts that ONLY make sense while
 * something is selected (Enter, Tab, Arrow nav, Delete, the Cmd+Shift+
 * Arrow successor/predecessor expansion) live in
 * `useSelectionShortcuts`.
 *
 * Each branch carries a `// reg: <id>` marker that the registry-link
 * test (`tests/hooks/shortcutRegistry.test.ts`) cross-checks against
 * `SHORTCUTS` in `@/domain/shortcuts`. Adding a new branch here without
 * the marker fails CI.
 */
export function useGlobalShortcuts() {
  // One shallow-equal selector for all the actions we bind. Zustand actions
  // are stable references, so this effectively runs once and stops re-rendering
  // this hook on every store mutation.
  const { togglePalette, closePalette, closeHelp, undo, redo, clearSelection, showToast } =
    useDocumentStore(
      useShallow((s) => ({
        togglePalette: s.togglePalette,
        closePalette: s.closePalette,
        closeHelp: s.closeHelp,
        undo: s.undo,
        redo: s.redo,
        clearSelection: s.clearSelection,
        showToast: s.showToast,
      }))
    );

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const cmdOrCtrl = e.metaKey || e.ctrlKey;
      const inField = isEditableTarget(e.target);
      // The two BARE-key shortcuts below (Quick Capture `e`, zoom +/-/0)
      // additionally defer to a focused control — a button / menu owns the
      // keystroke, same as the canvas-selection shortcuts. The CHORDS keep using
      // `inField` (text-only) so undo / redo / copy / save still fire while a
      // control has focus; `Escape` stays global on purpose.
      const onControl = inField || isInteractiveTarget(e.target);
      // The shortcuts that act on the document check this first.
      const blocked = isDocumentKeyboardBlocked(useDocumentStore.getState(), e.target);

      // These open a surface of their own. Over a dialog it would mount underneath,
      // invisible but live.
      if (
        cmdOrCtrl &&
        ['k', 'e', 'f', ','].includes(e.key.toLowerCase()) &&
        isDialogOpen(useDocumentStore.getState())
      ) {
        e.preventDefault();
        return;
      }

      // reg: palette
      // Cmd/Ctrl+K — palette (works anywhere)
      if (cmdOrCtrl && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePalette();
        return;
      }

      // reg: new-tab / close-tab / switch-tab
      // Multi-doc tab management. Browsers reserve Cmd/Ctrl+T / +W / +1–9 for
      // their own tab strip and won't let a page override them, so these bind
      // ONLY inside an installed PWA (display-mode: standalone); in a normal
      // browser tab the palette commands are the portable path.
      if (cmdOrCtrl && !e.altKey && isStandalonePWA()) {
        const k = e.key.toLowerCase();
        // An open dialog belongs to the tab it was opened on.
        const dialogOpen = isDialogOpen(useDocumentStore.getState());
        if (k === 't' && !e.shiftKey) {
          e.preventDefault();
          if (dialogOpen) return;
          if (!guardWriteOrToast()) return;
          useDocumentStore.getState().openTab(createDocument('crt'));
          return;
        }
        if (k === 'w' && !e.shiftKey) {
          e.preventDefault();
          if (blocked) return;
          const st = useDocumentStore.getState();
          st.closeTab(st.activeDocId);
          return;
        }
        // Cmd/Ctrl+1–9 — jump to the Nth tab; 9 = last tab (browser convention).
        if (/^[1-9]$/.test(e.key)) {
          e.preventDefault();
          if (dialogOpen) return;
          const st = useDocumentStore.getState();
          const order = st.tabOrder;
          const target = e.key === '9' ? order[order.length - 1] : order[Number(e.key) - 1];
          if (target && target !== st.activeDocId) st.switchTab(target);
          return;
        }
      }

      // reg: save / swap-entities
      // Cmd/Ctrl+S — flush any debounced write synchronously, then toast.
      // Cmd/Ctrl+Shift+S — swap two selected entities (mnemonic from PRD).
      if (cmdOrCtrl && e.key.toLowerCase() === 's') {
        if (e.shiftKey) {
          if (inField || blocked) return;
          e.preventDefault();
          if (!guardWriteOrToast()) return;
          const state = useDocumentStore.getState();
          const sel = state.selection;
          if (sel.kind === 'entities' && sel.ids.length === 2 && sel.ids[0] && sel.ids[1]) {
            state.swapEntities(sel.ids[0], sel.ids[1]);
            showToast('success', 'Swapped entities.');
          } else {
            showToast('info', 'Select exactly two entities to swap.');
          }
          return;
        }
        e.preventDefault();
        // Session 193 — when the doc is linked to an on-disk file (File System
        // Access, Chromium), write straight through to it; otherwise flush the
        // debounced localStorage write. `preventDefault` already fired above so
        // the browser's own Save dialog never shows during the async hop.
        void (async () => {
          const result = await saveToLinkedFile(useDocumentStore.getState());
          if (result === 'no-link' || result === 'permission-denied') {
            flushPersist();
            showToast('success', 'Saved to this browser.');
          }
        })();
        return;
      }

      // reg: export-menu
      // Cmd/Ctrl+E — open the palette pre-filtered to Export commands.
      if (cmdOrCtrl && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        useDocumentStore.getState().openPaletteWithQuery('Export');
        return;
      }

      // reg: settings
      // Cmd/Ctrl+, — open Settings dialog.
      if (cmdOrCtrl && e.key === ',') {
        e.preventDefault();
        useDocumentStore.getState().openSettings();
        return;
      }

      // reg: find
      // Cmd/Ctrl+F — open / focus the Find panel.
      if (cmdOrCtrl && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        useDocumentStore.getState().openSearch();
        return;
      }

      // reg: toggle-inspector
      // Cmd/Ctrl+\ — close the inspector (brief §9). Inspector is
      // selection-driven; this shortcut clears the selection, which
      // slides the panel off-screen. Reopening it means clicking an
      // entity or edge again. No-op when nothing is selected — the
      // ergonomic loss (vs. a forced-show flag) is small.
      if (cmdOrCtrl && e.key === '\\') {
        e.preventDefault();
        if (blocked) return;
        clearSelection();
        return;
      }

      // reg: quick-capture
      // E (bare) — Quick Capture (FL-QC1). Skip when typing or modifier'd.
      if (
        !cmdOrCtrl &&
        !e.shiftKey &&
        !e.altKey &&
        !onControl &&
        !blocked &&
        e.key.toLowerCase() === 'e'
      ) {
        e.preventDefault();
        if (!guardWriteOrToast()) return;
        useDocumentStore.getState().openQuickCapture();
        return;
      }

      // reg: zoom
      // Zoom shortcuts (FL-DI1). Only fire outside text fields so the OS
      // browser zoom (Cmd+- / Cmd+=) still works while typing.
      const inst = getCanvasInstance();
      if (!onControl && !blocked && cmdOrCtrl === false && inst) {
        if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          inst.zoomIn();
          return;
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          inst.zoomOut();
          return;
        }
        if (e.key === '0') {
          e.preventDefault();
          inst.fitView({ padding: 0.4, maxZoom: 1.2, duration: prefersReducedMotion() ? 0 : 200 });
          return;
        }
      }

      // reg: copy-cut-paste
      // Cut / Copy / Paste — entity multi-selection within-document clipboard.
      // Highlighted page text belongs to the browser's own copy / cut.
      const textSelected = window.getSelection()?.isCollapsed === false;
      const onDoc = cmdOrCtrl && !inField && !blocked;
      if (onDoc && !textSelected && e.key.toLowerCase() === 'c') {
        const n = copySelection();
        if (n > 0) {
          e.preventDefault();
          showToast('info', `Copied ${n} entit${n === 1 ? 'y' : 'ies'}.`);
        }
        return;
      }
      if (onDoc && !textSelected && e.key.toLowerCase() === 'x') {
        if (!guardWriteOrToast()) return;
        const n = cutSelection();
        if (n > 0) {
          e.preventDefault();
          showToast('info', `Cut ${n} entit${n === 1 ? 'y' : 'ies'}.`);
        }
        return;
      }
      if (onDoc && e.key.toLowerCase() === 'v') {
        if (!guardWriteOrToast()) return;
        const result = pasteClipboard();
        if (result.ok) {
          e.preventDefault();
          showToast('success', `Pasted ${result.entities} entities, ${result.edges} edges.`);
        }
        return;
      }

      // reg: duplicate
      // Cmd/Ctrl+D — duplicate the entity selection in place (no clipboard
      // write, so it never clobbers what was copied). Always preventDefault so
      // the browser's "bookmark this page" dialog can't fire over the canvas.
      if (onDoc && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (!guardWriteOrToast()) return;
        const r = duplicateSelection();
        if (r.ok) {
          showToast('success', `Duplicated ${r.entities} entit${r.entities === 1 ? 'y' : 'ies'}.`);
        }
        return;
      }

      // reg: select-all
      // Cmd/Ctrl+A — select every entity in the active document (the gateway to
      // the MultiInspector's bulk operations). Skipped while typing so the
      // native "select all text" still works in fields.
      if (onDoc && e.key.toLowerCase() === 'a') {
        const st = useDocumentStore.getState();
        const ids = Object.keys(currentDoc(st).entities);
        if (ids.length > 0) {
          e.preventDefault();
          st.selectEntities(ids);
        }
        return;
      }

      // reg: escape
      // Escape — single source of truth for "what does Esc close right now."
      // Cascades through dismissable UI state in z-index priority order
      // (topmost-visible first) so each press peels back exactly one layer.
      //
      // Session 92 — bigger asks #23 ("Esc handling consistency"). The
      // cascade was previously missing the picker dialogs (template /
      // diagram-type / export) and the print-preview / compare modes
      // shipped after the original list was authored. Each had its own
      // `useEscapeKey` call inside the dialog component, which still
      // works but means the global cascade silently fell through those
      // states. Pulling them into this single ordered list makes it
      // possible to reason about Esc priority from one place, and gives
      // the user a deterministic sequence when multiple surfaces are
      // open.
      //
      // Priority order (topmost first):
      //   confirmDialog (synchronously blocking) → prompt → any mounted
      //   escape layer (dialogs / menus, which dismiss themselves) →
      //   contextMenu → quickCapture → diagramPicker → exportPicker →
      //   printPreview → docSettings → settings → search → about → help →
      //   palette → sideBySide compare → visual-diff compare → speculation →
      //   comments → history → walkthrough → editing (let the textarea cancel
      //   its own edit) → pending edge → edge join → hoist → clearSelection.
      //
      // Session 111 — `about` inserted just above `help` since the Help
      // dialog's footer link closes Help and opens About; if both
      // somehow ended up open the About dialog is the topmost and
      // should peel back first.
      if (e.key === 'Escape') {
        // A field, popup or layer nearer the key already peeled its layer.
        if (e.defaultPrevented) return;
        // Claim the press so later window listeners don't peel a second one.
        const consume = () => e.preventDefault();
        const state = useDocumentStore.getState();
        // Synchronous confirm-dialog: resolve as 'cancel' so the
        // Promise the caller is awaiting settles, then return.
        if (state.confirmDialog !== null) {
          consume();
          state.resolveConfirm(false);
          return;
        }
        // Prompt dialog is synchronously blocking like confirm — Esc cancels it
        // (resolve null) before anything else in the cascade.
        if (state.promptDialog !== null) {
          consume();
          state.resolvePrompt(null);
          return;
        }
        if (hasEscapeLayer()) return;
        // An IME cancelling its candidate is not a dismissal.
        if (isImeComposing(e)) return;
        consume();
        if (state.contextMenu.open) {
          state.closeContextMenu();
          return;
        }
        if (state.quickCaptureOpen) {
          state.closeQuickCapture();
          return;
        }
        if (state.diagramPickerOpen !== null) {
          state.closeDiagramPicker();
          return;
        }
        if (state.exportPickerOpen) {
          state.closeExportPicker();
          return;
        }
        if (state.printOpen) {
          state.closePrintPreview();
          return;
        }
        if (state.docSettingsOpen) {
          state.closeDocSettings();
          return;
        }
        if (state.settingsOpen) {
          state.closeSettings();
          return;
        }
        if (state.searchOpen) {
          state.closeSearch();
          return;
        }
        if (state.aboutOpen) {
          state.closeAbout();
          return;
        }
        if (state.helpOpen) {
          closeHelp();
          return;
        }
        if (state.paletteOpen) {
          closePalette();
          return;
        }
        if (state.sideBySideRevisionId !== null) {
          state.closeSideBySide();
          return;
        }
        if (state.compareRevisionId !== null) {
          state.closeCompare();
          return;
        }
        if (state.speculationOverlay !== null) {
          state.revertSpeculation();
          return;
        }
        if (state.commentsPanelOpen) {
          state.closeCommentsPanel();
          return;
        }
        if (state.historyPanelOpen) {
          state.closeHistoryPanel();
          return;
        }
        // Walkthrough overlay is a modal surface — Esc closes it and must NOT
        // also fall through to unhoist / clearSelection. Stacking dialogs are
        // handled above, so they peel back before the walkthrough does.
        if (state.walkthrough.kind !== 'closed') {
          state.closeWalkthrough();
          return;
        }
        if (state.editingEntityId !== null) {
          // node textarea will handle its own escape; let it bubble
          return;
        }
        // Session 135 — a11y slice 5. Pending-keyboard-edge wins over
        // join + hoist + deselect, same rationale as join-mode below.
        // Esc cancels the "pick a target" prompt without dropping
        // the current selection.
        if (state.canvasMode.kind === 'pending-edge') {
          state.cancelPendingEdge();
          return;
        }
        // Session 133 — edge-join mode wins over hoist + deselect.
        // Pressing Esc while the "click another edge to AND-join"
        // prompt is up should cancel the join, not navigate out of
        // the hoist nor clear the source-edge selection.
        if (state.canvasMode.kind === 'edge-join') {
          state.cancelEdgeJoinMode();
          return;
        }
        // Hoist takes precedence over deselect, so Esc rises out of nested
        // groups one level at a time.
        if (state.hoistedGroupId !== null) {
          state.unhoist();
          return;
        }
        clearSelection();
        return;
      }

      // reg: undo / redo
      // Cmd/Ctrl+Z — undo / Cmd/Ctrl+Shift+Z — redo (skip when typing)
      if (cmdOrCtrl && e.key.toLowerCase() === 'z') {
        if (inField || blocked) return;
        e.preventDefault();
        if (!guardWriteOrToast()) return;
        if (e.shiftKey) redo();
        else undo();
        return;
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [togglePalette, closePalette, closeHelp, undo, redo, clearSelection, showToast]);
}
