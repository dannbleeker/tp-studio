/**
 * The multi-doc tab engine + whole-document swap/lifecycle actions, split out
 * of `docMetaSlice.ts`. Owns which document/tab is active: open/switch/close/
 * reorder/duplicate tabs, the saved-tree library (open/delete by id), and the
 * full-document swaps (`setDocument` / `newDocument`).
 *
 * These manage history (park/restore per-tab stacks, or a single undo entry on
 * a swap) directly rather than via `applyDocChange`, so `performDocumentSwap`
 * lives here.
 */

import { withoutControlChars } from '@/domain/controlChars';
import { createDocument } from '@/domain/factory';
import { newDocumentId } from '@/domain/ids';
import {
  importFromJSON,
  loadSavedDoc,
  persistTabsManifest,
  removeDocFromStorage,
  saveDocToLocalStorage,
} from '@/domain/persistence';
import type { DiagramType, DocumentId, TPDocument } from '@/domain/types';
import { flushPersist, persistDebounced } from '@/services/storage/persistDebounced';
import { activeDocState, setActiveDoc } from '../../activeDoc';
import { activeDocEphemeralReset } from '../../activeDocEphemeral';
import { applyTabSwitchHistory, pushHistoryEntry, stashHistory } from '../../historySlice';
import { autoSnapshotOutgoing, snapshotSupersededSavedDoc } from '../../revisionsSlice';
import { currentDoc } from '../../selectors';
import { restoreLinksToDoc, stripLinksToDoc } from '../linkPrune';
import type { DocMetaFactoryDeps } from './shared';

export type TabActions = {
  setDocument: (doc: TPDocument) => void;
  newDocument: (diagramType: DiagramType) => void;

  // ── Multi-doc tabs (Phase 5, Batch 5.1) — the tab engine ─────────────
  /** Open `doc` in a NEW tab and activate it. The current tab stays open;
   *  its undo/redo stacks are parked in `historyByDoc`. */
  openTab: (doc: TPDocument) => void;
  /** Switch the active tab to `id` (no-op if already active or unknown).
   *  Swaps the live undo/redo stacks (via `applyTabSwitchHistory`) and
   *  drops any speculation overlay (locked decision #5). */
  switchTab: (id: DocumentId) => void;
  /** Close tab `id`. If it was active, activates the right-hand neighbour
   *  (clamped); if it was the last tab, opens a fresh blank CRT so there is
   *  never zero tabs. Session 184 — the closed doc's body STAYS in storage
   *  (reopenable from the Start "All trees" library via `openSavedDoc`); only
   *  `deleteSavedDoc` / "Forget closed documents" removes it. */
  closeTab: (id: DocumentId) => void;
  /** Reorder the tab strip. `order` must be a permutation of `tabOrder`;
   *  a non-permutation is ignored. */
  reorderTabs: (order: DocumentId[]) => void;
  /** Duplicate tab `id` into a new tab (fresh doc id, deep content copy,
   *  `(copy)` appended to the title) and activate it (locked decision #4). */
  duplicateTab: (id: DocumentId) => void;
  /** Session 138 (Batch 5.3) — open `doc` honouring the
   *  `openDocsInNewTab` preference: a NEW tab when enabled (default,
   *  returns `true`), otherwise replace the active document via
   *  `setDocument` (returns `false`). The boolean lets a caller tailor
   *  its post-load toast — a new tab is "undone" by closing it, so an
   *  "Undo" that restores the previous doc only makes sense in replace
   *  mode. */
  openDocInTab: (doc: TPDocument) => boolean;
  /** Session 184 — open a saved tree by id from the Start library: switches to
   *  it if already open, else loads its body from storage into a new tab.
   *  Returns true if it switched/opened, or false (with a toast) if the tree was
   *  already deleted — so callers that then navigate can skip a dead select. */
  openSavedDoc: (id: DocumentId) => boolean;
  /** Session 184 — permanently delete a saved tree (open or closed): closes its
   *  tab if open, removes its body from storage, and bumps `savedDocsVersion`. */
  deleteSavedDoc: (id: DocumentId) => void;
};

export function createTabActions({ get, set }: DocMetaFactoryDeps): TabActions {
  // Imports and share links keep their document id, so an incoming doc can be an
  // OLDER copy of a tree that is saved but not open. Persisting it overwrites the
  // newer body with no undo step, so keep that body in the tree's history first.
  const keepSupersededSavedDoc = (incoming: TPDocument): void => {
    if (get().docs[incoming.id]) return;
    if (snapshotSupersededSavedDoc(incoming)) {
      get().showToast(
        'info',
        'A different saved copy of this tree was replaced. The earlier copy is in its History.'
      );
    }
  };

  // Shared "swap the active document" sequence used by `setDocument` and
  // `newDocument`: snapshot the outgoing doc as a revision (suppressed on a
  // restore swap; skipped for an empty fresh-boot doc), persist the incoming
  // doc synchronously (explicit user intent), rekey the active tab around it +
  // reset ephemeral UI state, persist the tabs manifest, push the outgoing doc
  // onto history, and refresh the revisions panel. Extracted so the two callers
  // can't drift out of sync.
  const performDocumentSwap = (incoming: TPDocument, reason: string): void => {
    const prev = currentDoc(get());
    const doc = withoutControlChars(incoming, prev);
    keepSupersededSavedDoc(doc);
    autoSnapshotOutgoing(prev, reason);
    persistDebounced(doc);
    flushPersist();
    const swapped = setActiveDoc(get(), doc);
    set({
      ...swapped,
      ...activeDocEphemeralReset(),
      past: pushHistoryEntry(get().past, { doc: prev, t: Date.now() }),
      future: [],
    });
    // Session 206 fix — the swap rekeys `activeDocId` and remaps the active
    // tab's slot in `tabOrder`, but nothing persisted that: `persistDebounced` /
    // `flushPersist` write the doc BODY only, and `persistActiveDoc` explicitly
    // disclaims manifest ownership. Left unwritten, the manifest still named the
    // OUTGOING doc, so a reload silently reverted the swap — including after a
    // plain palette "New diagram" (`newDocument`), which needs no pref flip and
    // so hit every user. Persist the POST-swap ids: take `tabOrder` from
    // `swapped`, never `[doc.id]` — that would drop every background tab.
    persistTabsManifest({ activeDocId: swapped.activeDocId, tabOrder: swapped.tabOrder });
    get().reloadRevisionsForActiveDoc();
  };

  return {
    setDocument: (doc) => {
      const state = get();
      // Same collision guard `openTab` has, which `setDocument` lacked. A
      // replace-mode load whose id names a BACKGROUND tab used to run the
      // rekey in `setActiveDoc`: the active tab took the id, the background
      // tab's in-memory doc was overwritten by the incoming body, its
      // `tabOrder` slot was deduped away, and the reduced order was persisted.
      // Any unsaved edits in that tab were gone. Trigger: doc B open in tab 2,
      // "open documents in new tabs" off, import B.json from tab 1.
      //
      // Switching first turns it into the ordinary same-id replace — the doc
      // lands in the tab that already holds it, which is also what the user
      // means. `openTab`'s guard routes through here after switching, so the
      // recursion is one level deep and terminates on the same-id path.
      if (doc.id !== state.activeDocId && state.docs[doc.id]) {
        state.switchTab(doc.id);
        get().setDocument(doc);
        return;
      }
      performDocumentSwap(doc, 'document swap');
    },

    // Session 184 — the Start "All trees" library. `openSavedDoc` reopens any
    // saved tree by id (switch if already open, else load its body from
    // storage into a new tab); `deleteSavedDoc` permanently removes one.
    openSavedDoc: (id) => {
      const state = get();
      if (state.docs[id]) {
        state.switchTab(id);
        return true;
      }
      const doc = loadSavedDoc(id);
      if (doc) {
        state.openDocInTab(doc);
        return true;
      }
      state.showToast('info', 'That tree is no longer available — it was deleted.');
      return false;
    },
    deleteSavedDoc: (id) => {
      // Closing an open tab clears `startSection` (it exits to the editor), but a
      // delete from the Start library must STAY on Start — snapshot + restore it.
      const section = get().startSection;
      // Capture everything an Undo needs BEFORE we mutate anything: the deleted
      // doc's full body (open tab → in-memory; closed library doc → load from
      // storage) so the tree can be re-persisted verbatim.
      const body = get().docs[id] ?? loadSavedDoc(id);
      if (get().docs[id]) get().closeTab(id);
      removeDocFromStorage(id);
      // The doc is gone for good now (unlike a plain close, which is reopenable),
      // so sweep cross-doc links pointing INTO it out of the still-open tabs and
      // persist those — otherwise they'd linger as dead chips and ride along in
      // exports. closeTab no longer sweeps, so this covers both open + closed docs.
      const { docs, activeDocId, doc } = get();
      const { docs: sweptDocs, changed } = stripLinksToDoc(docs, id);
      // Pre-sweep originals of the docs whose inbound links we're removing, so
      // Undo can put those links back (not just the deleted body).
      const preSweep = changed
        .map((c) => docs[c.id])
        .filter((d): d is TPDocument => d !== undefined);
      for (const d of changed) saveDocToLocalStorage(d);
      set({
        docs: sweptDocs,
        doc: sweptDocs[activeDocId] ?? doc,
        savedDocsVersion: get().savedDocsVersion + 1,
        startSection: section,
      });
      // §C — a permanently deleted tree can't stay a journey member (no-op when
      // it isn't one, or when no journey is running). Capture its enrolment first
      // so Undo can restore it.
      const journeyMember = get().journey?.members.find((m) => m.docId === id);
      get().removeDocFromJourney(id);
      // Undo affordance — deleting a saved tree used to be instant + irreversible
      // (starkly asymmetric with the app's crash-recovery discipline). Re-persist
      // the body + restore the swept inbound links, and refresh the Start library.
      if (body) {
        get().showToast('info', `Deleted “${body.title || 'Untitled'}”.`, {
          action: {
            label: 'Undo',
            run: () => {
              saveDocToLocalStorage(body);
              const restoredOpen: Record<string, TPDocument> = {};
              for (const d of preSweep) {
                // Put back only the links, onto the doc as it is NOW. Restoring
                // the captured body whole would discard any edit made to that
                // doc while the toast was up.
                const live = get().docs[d.id];
                const current = live ?? loadSavedDoc(d.id);
                if (!current) continue;
                const relinked = restoreLinksToDoc(current, d, id);
                saveDocToLocalStorage(relinked);
                if (live) restoredOpen[d.id] = relinked;
              }
              set({
                savedDocsVersion: get().savedDocsVersion + 1,
                docs: { ...get().docs, ...restoredOpen },
                doc: restoredOpen[get().activeDocId] ?? get().doc,
              });
              // §C — fully reverse the delete by re-enrolling the tree in its journey.
              if (journeyMember) {
                get().addDocToJourney(
                  journeyMember.docId,
                  journeyMember.stageId,
                  journeyMember.diagramType
                );
              }
            },
          },
        });
      }
    },

    newDocument: (diagramType) => {
      const base = createDocument(diagramType);
      // FL-TO3: seed the fresh doc with the user's preferred layout
      // direction when set. `'auto'` falls back to the diagram-type
      // default (BT/TB/etc.). Manual-layout diagrams (EC) ignore the
      // field at render time, so seeding it is harmless there.
      const pref = get().defaultLayoutDirection;
      const doc =
        pref && pref !== 'auto'
          ? { ...base, layoutConfig: { ...(base.layoutConfig ?? {}), direction: pref } }
          : base;
      performDocumentSwap(doc, `new ${diagramType} document`);
      // Session 78: open the creation wizard panel when the diagram
      // type has one AND the user hasn't turned it off. Goal Tree +
      // EC are the two that have a wizard today.
      //
      // Session 135 / spec gap #9 Phase 1C — Guided mode forces the
      // wizards to surface even when the per-diagram suppress flag
      // is off. The user explicitly opted into the hand-holding flow
      // by switching to Guided; honour that over their dismissed-by-
      // default state. Expert / Workshop / Presentation keep the
      // user's persisted flag as-is.
      const guidedOverride = get().appMode === 'guided';
      if (diagramType === 'goalTree' && (get().showGoalTreeWizard || guidedOverride)) {
        get().openCreationWizard('goalTree');
      } else if (diagramType === 'ec' && (get().showECWizard || guidedOverride)) {
        get().openCreationWizard('ec');
      } else if (diagramType === 'crt' && (get().showCRTWizard || guidedOverride)) {
        // Session 136 — CRT wizard parallel to GT / EC. Walks the
        // user through capturing the first three UDEs; the causal
        // chain back to a root cause is the user's work.
        get().openCreationWizard('crt');
      } else {
        // Closing covers the case where a wizard from a previous doc
        // was open; switching to a non-wizardable diagram clears it.
        get().closeCreationWizard();
      }
    },

    // ── Multi-doc tabs (Phase 5, Batch 5.1) — the tab engine ─────────────
    openTab: (incoming) => {
      const doc = withoutControlChars(incoming);
      const state = get();
      // Guard: a doc whose id is ALREADY open (e.g. re-importing a file that kept
      // its id, or a colleague's copy that preserved it) must not push a second
      // `tabOrder` entry — a duplicate breaks the tab strip's React keys and lets
      // closeTab drop both copies at once. Switch to that tab and replace its body
      // with the incoming doc via the existing (tested) swap actions.
      if (state.docs[doc.id]) {
        if (state.activeDocId !== doc.id) get().switchTab(doc.id);
        get().setDocument(doc);
        return;
      }
      // Persist the outgoing tab before leaving it: flush any pending
      // debounced write, then force-commit its body — a never-edited tab
      // has no pending write to flush, and its body must be in storage for
      // a reload to restore it (Batch 5.4).
      flushPersist();
      saveDocToLocalStorage(state.doc);
      keepSupersededSavedDoc(doc);
      const tabOrder = [...state.tabOrder, doc.id];
      set({
        doc,
        docs: { ...state.docs, [doc.id]: doc },
        activeDocId: doc.id,
        tabOrder,
        // Park the outgoing tab's live stacks; the new tab starts empty.
        historyByDoc: stashHistory(state.historyByDoc, state.activeDocId, {
          past: state.past,
          future: state.future,
        }),
        past: [],
        future: [],
        ...activeDocEphemeralReset(),
      });
      saveDocToLocalStorage(doc);
      persistTabsManifest({ activeDocId: doc.id, tabOrder });
      get().reloadRevisionsForActiveDoc();
    },

    switchTab: (id) => {
      const state = get();
      if (id === state.activeDocId) return;
      const target = state.docs[id];
      if (!target) return;
      // Persist the outgoing tab (force-commit, not just flush pending) so
      // a reload restores it (Batch 5.4).
      flushPersist();
      saveDocToLocalStorage(state.doc);
      // Park the leaving tab's live stacks; promote the entering tab's.
      const swapped = applyTabSwitchHistory(
        state.historyByDoc,
        state.activeDocId,
        { past: state.past, future: state.future },
        id
      );
      set({
        doc: target,
        activeDocId: id,
        historyByDoc: swapped.historyByDoc,
        past: swapped.past,
        future: swapped.future,
        ...activeDocEphemeralReset(),
      });
      persistTabsManifest({ activeDocId: id, tabOrder: state.tabOrder });
      get().reloadRevisionsForActiveDoc();
    },

    closeTab: (id) => {
      const state = get();
      if (!state.docs[id]) return;
      const idx = state.tabOrder.indexOf(id);
      const remaining = state.tabOrder.filter((t) => t !== id);
      const { [id]: _closedDoc, ...docsRest } = state.docs;
      const { [id]: _closedHist, ...historyRest } = state.historyByDoc;
      flushPersist();

      // Session 184 — closing a tab keeps the doc's body in storage (reopenable
      // from the Start "All trees" library), so cross-doc links pointing INTO it
      // are left intact and reconnect on reopen; the inspector renders them as
      // muted "tab closed" chips meanwhile. Only an explicit delete forgets the
      // doc and sweeps those links (see `deleteSavedDoc`).

      // Last tab closed → never zero tabs; replace with a fresh blank CRT.
      if (remaining.length === 0) {
        const fresh = createDocument('crt');
        set({
          ...activeDocState(fresh),
          historyByDoc: {},
          past: [],
          future: [],
          ...activeDocEphemeralReset(),
        });
        saveDocToLocalStorage(fresh);
        persistTabsManifest({ activeDocId: fresh.id, tabOrder: [fresh.id] });
        // Session 184 — closing a tab no longer deletes the doc's body. It
        // stays in storage so the Start "All trees" library can reopen it;
        // only an explicit delete / "Forget closed documents" removes it.
        get().reloadRevisionsForActiveDoc();
        return;
      }

      // Closing a background tab → the active tab is untouched.
      if (id !== state.activeDocId) {
        const liveActive = docsRest[state.activeDocId] ?? state.doc;
        set({ doc: liveActive, docs: docsRest, tabOrder: remaining, historyByDoc: historyRest });
        persistTabsManifest({ activeDocId: state.activeDocId, tabOrder: remaining });
        // Session 184 — keep the closed doc's body (reopenable from the library).
        return;
      }

      // Closing the active tab → activate the right-hand neighbour (clamped
      // to the new last tab when the closed tab was rightmost).
      const nextActiveId = remaining[Math.min(idx, remaining.length - 1)];
      const target = nextActiveId ? docsRest[nextActiveId] : undefined;
      if (!nextActiveId || !target) return;
      const restored = historyRest[nextActiveId] ?? { past: [], future: [] };
      const { [nextActiveId]: _nowLive, ...historyParked } = historyRest;
      set({
        doc: target,
        docs: docsRest,
        activeDocId: nextActiveId,
        tabOrder: remaining,
        historyByDoc: historyParked,
        past: restored.past,
        future: restored.future,
        ...activeDocEphemeralReset(),
      });
      persistTabsManifest({ activeDocId: nextActiveId, tabOrder: remaining });
      // Session 184 — keep the closed doc's body (reopenable from the library).
      get().reloadRevisionsForActiveDoc();
    },

    reorderTabs: (order) => {
      const state = get();
      // Ignore anything that isn't a permutation of the current open set.
      if (
        order.length !== state.tabOrder.length ||
        new Set(order).size !== order.length ||
        !order.every((tid) => state.docs[tid])
      ) {
        return;
      }
      set({ tabOrder: order });
      persistTabsManifest({ activeDocId: state.activeDocId, tabOrder: order });
    },

    duplicateTab: (id) => {
      const src = get().docs[id];
      if (!src) return;
      // Deep copy via a JSON round-trip (validates + clones nested maps),
      // then a fresh id + `(copy)` title so the duplicate is fully
      // independent — its own history, persistence, share link (decision #4).
      const cloned = importFromJSON(JSON.stringify(src));
      const copy: TPDocument = {
        ...cloned,
        // Cross-document links are two-sided and the partners only point at the
        // original, so the copy starts without any (as paste does).
        entities: Object.fromEntries(
          Object.entries(cloned.entities).map(([entityId, { links: _links, ...e }]) => [
            entityId,
            e,
          ])
        ),
        id: newDocumentId(),
        title: `${src.title} (copy)`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      get().openTab(copy);
    },

    openDocInTab: (doc) => {
      // Decision #6 — loaded documents open in a new tab by default; the
      // `openDocsInNewTab` pref lets users restore the pre-tabs "replace
      // the active document" behavior. Returns whether a new tab opened.
      if (get().openDocsInNewTab) {
        get().openTab(doc);
        return true;
      }
      get().setDocument(doc);
      return false;
    },
  };
}
