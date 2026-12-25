import type { StateCreator } from 'zustand';
import { COALESCE_WINDOW_MS, HISTORY_LIMIT } from '@/domain/constants';
import { persistTabsManifest, saveDocToLocalStorage } from '@/domain/persistence';
import { preserveLinks } from '@/domain/preserveLinks';
import type { DocumentId, TPDocument } from '@/domain/types';
import { persistDebounced } from '@/services/storage/persistDebounced';
import { setActiveDoc } from './activeDoc';
import { activeDocEphemeralReset } from './activeDocEphemeral';
import { reconcileMirrorLinks } from './documentSlice/linkPrune';
import { snapshotSupersededSavedDoc } from './revisionsSlice';
import { currentDoc } from './selectors';
import type { RootStore } from './types';

export type HistoryEntry = {
  doc: TPDocument;
  coalesceKey?: string;
  t: number;
};

/** A single document's undo/redo stacks. The ACTIVE tab's stacks live in
 *  the top-level `past`/`future`; INACTIVE tabs park theirs in
 *  `historyByDoc` (Batch 2.3). */
export type DocHistory = { past: HistoryEntry[]; future: HistoryEntry[] };

export type HistorySlice = {
  past: HistoryEntry[];
  future: HistoryEntry[];
  /** Multi-doc tabs Phase 3 (Batch 2.3) — parked undo/redo stacks for
   *  INACTIVE tabs, keyed by doc id. The ACTIVE tab's stacks stay live in
   *  `past`/`future` (canonical), so single-tab behaviour is unchanged and
   *  every existing undo/redo read works untouched. Phase 5's `switchTab`
   *  calls `applyTabSwitchHistory` to swap a tab's stacks in/out of the
   *  top-level fields on switch. In single-tab this map stays empty. See
   *  `docs/MULTI_DOC_TABS_PLAN.md`. */
  historyByDoc: Record<DocumentId, DocHistory>;
  undo: () => void;
  redo: () => void;
};

/**
 * Pure helper. Returns a new past stack with `entry` appended, except when
 * `entry.coalesceKey` matches the last entry and falls within the coalesce
 * window — in that case the existing "before" snapshot is kept so a burst of
 * same-field edits collapses into one undo step.
 */
export const pushHistoryEntry = (past: HistoryEntry[], entry: HistoryEntry): HistoryEntry[] => {
  const last = past[past.length - 1];
  if (
    entry.coalesceKey &&
    last?.coalesceKey === entry.coalesceKey &&
    entry.t - last.t < COALESCE_WINDOW_MS
  ) {
    return past;
  }
  return [...past, entry].slice(-HISTORY_LIMIT);
};

/** Park `stacks` under `docId` in the per-doc history map. Overwrites any
 *  prior parked stacks for that id. Internal building block of
 *  `applyTabSwitchHistory`. */
export const stashHistory = (
  historyByDoc: Record<DocumentId, DocHistory>,
  docId: DocumentId,
  stacks: DocHistory
): Record<DocumentId, DocHistory> => ({ ...historyByDoc, [docId]: stacks });

/** Parked stacks for `docId`, or empty stacks when the tab has none yet
 *  (freshly opened / never edited). Internal building block of
 *  `applyTabSwitchHistory`. */
const restoreHistory = (
  historyByDoc: Record<DocumentId, DocHistory>,
  docId: DocumentId
): DocHistory => historyByDoc[docId] ?? { past: [], future: [] };

/**
 * Compute the history-slice fields for a tab switch (Batch 2.3 — used by
 * Phase 5's `switchTab`; no caller yet while the app is single-tab).
 *
 * Parks the LEAVING tab's live stacks under its id, promotes the ENTERING
 * tab's parked stacks to the live `past`/`future` (empty if it has none),
 * and drops the entering tab's now-redundant parked copy so it can't go
 * stale. A no-op switch (`leavingId === enteringId`) preserves the live
 * stacks and just cleans the map.
 */
export const applyTabSwitchHistory = (
  historyByDoc: Record<DocumentId, DocHistory>,
  leavingId: DocumentId,
  liveStacks: DocHistory,
  enteringId: DocumentId
): { historyByDoc: Record<DocumentId, DocHistory> } & DocHistory => {
  const parked = stashHistory(historyByDoc, leavingId, liveStacks);
  const entering = restoreHistory(parked, enteringId);
  const { [enteringId]: _promoted, ...rest } = parked;
  return { historyByDoc: rest, past: entering.past, future: entering.future };
};

/**
 * Data-only defaults for this slice. Used by resetStoreForTest.
 */
export const historyDefaults = (): Pick<HistorySlice, 'past' | 'future' | 'historyByDoc'> => ({
  past: [],
  future: [],
  historyByDoc: {},
});

/**
 * Undo / redo can restore a doc with a DIFFERENT id — undoing a replace-mode
 * `setDocument`, or a palette "New diagram". `setActiveDoc` rekeys the active
 * tab's slot in `tabOrder`, but only in memory: `persistDebounced` writes the doc
 * BODY, and `persistActiveDoc` explicitly disclaims manifest ownership. So
 * nothing rewrote the manifest, and a reload reopened the doc the undo had just
 * undone while the user's tree became reachable only from Start → All trees.
 *
 * This is the same hole `performDocumentSwap` closed in Session 206; the history
 * slice performs the same rekey and needed the same write.
 */
const persistManifestIfRekeyed = (
  previousActiveId: DocumentId,
  swapped: { activeDocId: DocumentId; tabOrder: DocumentId[] }
): void => {
  if (swapped.activeDocId === previousActiveId) return;
  persistTabsManifest({ activeDocId: swapped.activeDocId, tabOrder: swapped.tabOrder });
};

/**
 * Forget the coalesce key of the entry now on top. Undo ends the burst that entry
 * belonged to; keeping the key would let the next same-field edit inside the
 * window merge into it and lose the state the user had just gone back to.
 */
const sealTop = (stack: HistoryEntry[]): HistoryEntry[] => {
  const top = stack[stack.length - 1];
  if (!top?.coalesceKey) return stack;
  const { coalesceKey: _drop, ...sealed } = top;
  return [...stack.slice(0, -1), sealed];
};

export const createHistorySlice: StateCreator<RootStore, [], [], HistorySlice> = (set, get) => {
  /** Undo and redo are mirror images: pop `from`, push the live doc on the other. */
  const travel = (direction: 'undo' | 'redo'): void => {
    const state = get();
    const from = direction === 'undo' ? state.past : state.future;
    const entry = from[from.length - 1];
    if (!entry) return;
    const doc = currentDoc(state);
    const isOtherDoc = entry.doc.id !== state.activeDocId;
    // The snapshot is of a DIFFERENT document (undoing a replace-mode load or a
    // palette "New diagram") that has since been opened in its own tab. Restoring
    // the stale body here would overwrite that tab, so go to it instead.
    if (isOtherDoc && state.docs[entry.doc.id]) {
      state.switchTab(entry.doc.id);
      get().showToast('info', 'That document is already open, so its tab was opened instead.');
      return;
    }
    // Same danger when it was reopened, edited and closed again: the saved body is
    // newer than this snapshot. Keep it in that document's history.
    if (isOtherDoc) snapshotSupersededSavedDoc(entry.doc);
    // Session 206 fix — cross-doc links are metadata and deliberately carry no
    // history entry, so a snapshot predating a link would otherwise strip it on
    // restore while the reciprocal mirror survived in the other doc. Carry the
    // live links across. See `preserveLinks`.
    const restored = preserveLinks(entry.doc, doc);
    persistDebounced(restored);
    // Batch 5.1 — the restored doc may have a DIFFERENT id. `setActiveDoc` swaps
    // the ACTIVE tab to it (rekeying if the id changed) while leaving every other
    // open tab untouched.
    const swapped = setActiveDoc(state, restored);
    const mirrors = isOtherDoc
      ? { docs: swapped.docs, changed: [] }
      : reconcileMirrorLinks(swapped.docs, doc, restored);
    const popped = sealTop(from.slice(0, -1));
    const live: HistoryEntry = { doc, t: Date.now() };
    set({
      // Per-doc view state (hoist, compare, speculation…) belongs to the doc
      // being left.
      ...(isOtherDoc ? activeDocEphemeralReset() : {}),
      ...swapped,
      docs: mirrors.docs,
      ...(direction === 'undo'
        ? { past: popped, future: [...state.future, live] }
        : { future: popped, past: [...state.past, live] }),
      editingEntityId: null,
      // Clear selection: the restored doc may not contain the selected ids
      // (e.g. undoing an add, whose id no longer exists), and a stale id
      // would drive the toolbar / bulk actions against a missing entity.
      // Matches how delete + document-swap already reset selection.
      selection: { kind: 'none' },
      // Undoing a group's creation while hoisted into it would leave the canvas
      // empty with no breadcrumb to climb out by (`deleteGroup` guards the same).
      ...(state.hoistedGroupId && !restored.groups[state.hoistedGroupId]
        ? { hoistedGroupId: null }
        : {}),
    });
    for (const d of mirrors.changed) saveDocToLocalStorage(d);
    if (isOtherDoc) {
      persistManifestIfRekeyed(state.activeDocId, swapped);
      get().reloadRevisionsForActiveDoc();
    }
  };

  return {
    past: [],
    future: [],
    historyByDoc: {},
    undo: () => travel('undo'),
    redo: () => travel('redo'),
  };
};
