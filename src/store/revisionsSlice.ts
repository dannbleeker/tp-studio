import type { StateCreator } from 'zustand';
import { newRevisionId } from '@/domain/ids';
import {
  importFromJSON,
  listSavedDocIds,
  loadSavedDoc,
  removeDocFromStorage,
  saveDocToLocalStorage,
} from '@/domain/persistence';
import { preserveLinks } from '@/domain/preserveLinks';
import { computeRevisionDiff, isEmptyDiff, type Revision } from '@/domain/revisions';
import type { DocumentId, TPDocument } from '@/domain/types';
import { readJSON, STORAGE_KEYS, writeJSON } from '@/services/storage/storage';
import { reconcileMirrorLinks, stripLinksToDoc } from './documentSlice/linkPrune';
import { currentDoc } from './selectors';
import type { RootStore } from './types';

/**
 * H1 — Revision history. A new slice that keeps a per-document list of
 * snapshots in localStorage. Snapshots are captured manually (palette
 * command, panel button) or automatically (on `setDocument` /
 * `newDocument` to preserve the doc that's being swapped out).
 *
 * Designed so H2 (visual diff), H3 (named branches), and H4 (side-by-side
 * compare) can build on it later — each revision carries the full doc,
 * an optional label, and an optional `parentRevisionId` pointer that
 * future branch / restore logic threads through.
 *
 * Source of truth is localStorage. The in-memory `revisions` array is a
 * derived view of the *active doc's* history, kept fresh by the slice's
 * actions and by `reloadRevisionsForActiveDoc` (called after a doc swap).
 * Hitting disk on every action keeps the auto-snapshot path
 * (`autoSnapshotOutgoing` below, called by docMetaSlice during a doc
 * swap) consistent with the slice's reads without a shared mutable
 * cache.
 */

/** Hard cap on revisions retained per document. Older snapshots are
 *  dropped first when this is hit. ~5 KB per revision × 50 = ~250 KB per
 *  doc, comfortably under the localStorage 5–10 MB budget shared across
 *  all keys. */
export const REVISIONS_PER_DOC_CAP = 50;

type RevisionsByDoc = Record<string, Revision[]>;

export type RevisionsSlice = {
  /** Active doc's history. Newest first. Derived from per-doc storage on
   *  every doc swap so the panel can iterate without filtering. */
  revisions: Revision[];

  /**
   * Capture the current `doc` as a new revision. Returns the revision id.
   * When `label` is omitted the revision still appears in the panel but
   * with a relative-timestamp label instead.
   *
   * Captures even when nothing has changed since the previous snapshot —
   * the panel surfaces that as "No changes" so the user can intentionally
   * mark a moment.
   */
  /** Capture a snapshot of the active doc. Returns its id, or `null` when the
   *  write didn't land (storage full / disabled) — there is no snapshot to
   *  restore in that case, and the storage listener has already told the user. */
  captureSnapshot: (label?: string) => string | null;

  /**
   * Roll the document back to a revision. Captures a safety snapshot of
   * the *current* doc first (labelled "Auto: before restore of …") so
   * the user can undo via the panel.
   */
  restoreSnapshot: (revisionId: string) => void;

  /** Drop a revision from history. The active doc is unaffected. */
  deleteSnapshot: (revisionId: string) => void;

  /** Rename a revision in place. Empty / whitespace-only labels clear back to undefined. */
  renameSnapshot: (revisionId: string, label: string) => void;

  /** Re-read the active doc's revisions list. Called by the documentSlice
   *  when the doc id changes (newDocument / setDocument) so the panel
   *  always shows the right doc's history. */
  reloadRevisionsForActiveDoc: () => void;

  /**
   * H3 (Session 62) — fork a new revision from an existing one with a
   * named branch tag. The new revision is a clone of `sourceRevisionId`'s
   * doc, gets `parentRevisionId: sourceRevisionId`, and is labelled with
   * `branchName`. The live doc is untouched — branching is record-keeping,
   * not a doc swap. Restoring to the branch's revision is a separate
   * action (the existing `restoreSnapshot`).
   *
   * Returns the new revision id, or null when the source isn't found.
   */
  branchFromRevision: (sourceRevisionId: string, branchName: string) => string | null;

  /**
   * Phase 6 — purge per-doc storage (revisions + any lingering body slots)
   * for every doc NOT currently open in a tab. Frees space held by closed
   * documents; the open tabs (active + background) keep their full history.
   * Returns how many closed docs were forgotten and how many revisions that
   * dropped.
   */
  forgetClosedDocs: () => { docsForgotten: number; revisionsDropped: number };
};

export type RevisionsDataKeys = 'revisions';

export const revisionsDefaults = (): Pick<RevisionsSlice, RevisionsDataKeys> => ({
  revisions: [],
});

/**
 * Session 108 / Tier 3 — fast doc clone for revision snapshots.
 *
 * Replaces the previous `JSON.parse(JSON.stringify(doc))` deep clone
 * with a single-pass shallow-of-each-Record clone. The deep clone was
 * O(N × M) (entities × fields per entity, serialized to JSON and back);
 * the shallow-of-each-Record approach is O(N) (just copies the
 * top-level Record shapes) and shares the underlying Entity / Edge /
 * Group / Assumption object references.
 *
 * Why this is safe: TP Studio's store uses immutable updates throughout.
 * Editing an entity replaces its record with a new reference; the old
 * reference is never mutated. So sharing entity references between the
 * snapshot and the live doc cannot leak edits — the snapshot's
 * `entities[id]` continues to point at the OLD Entity record even
 * after the live doc replaces its slot with a new record.
 *
 * The shallow-copy of each Record gives the snapshot its own MAP, so
 * adding / removing a slot from the snapshot's map (none of which
 * the codebase does today, but defensive) wouldn't affect the live
 * doc.
 *
 * At 200 entities the previous deep clone was ~10–15 ms on a typical
 * laptop. The new path is sub-millisecond at the same size, scaling
 * linearly with field count rather than total entity content size.
 */
const cloneDoc = (doc: TPDocument): TPDocument => ({
  ...doc,
  entities: { ...doc.entities },
  edges: { ...doc.edges },
  groups: { ...doc.groups },
  resolvedWarnings: { ...doc.resolvedWarnings },
  ...(doc.layoutConfig ? { layoutConfig: { ...doc.layoutConfig } } : {}),
  ...(doc.systemScope ? { systemScope: { ...doc.systemScope } } : {}),
  ...(doc.methodChecklist ? { methodChecklist: { ...doc.methodChecklist } } : {}),
  ...(doc.customEntityClasses ? { customEntityClasses: { ...doc.customEntityClasses } } : {}),
  ...(doc.assumptions ? { assumptions: { ...doc.assumptions } } : {}),
  // Comments were the one record not shallow-copied here — aliasing the live
  // comment map, unlike every sibling above. Copy it too so a snapshot / branch
  // can never share the live doc's comment object (defensive: comments are
  // immutable-by-convention today, so this closes a latent gap, not an active leak).
  ...(doc.comments ? { comments: { ...doc.comments } } : {}),
});

/** Read the per-doc revisions map from localStorage. Returns an empty map
 *  if nothing has been saved yet or the JSON failed to parse. */
const loadRevisionsByDoc = (): RevisionsByDoc => {
  const raw = readJSON<RevisionsByDoc>(STORAGE_KEYS.revisions);
  if (!raw || typeof raw !== 'object') return {};
  return raw;
};

/**
 * Write the map back. Returns whether the write actually landed.
 *
 * The boolean used to be discarded, and every caller then `set({ revisions })`
 * regardless — so on a failed write the panel listed snapshots that were not in
 * storage, including the one it had just reported saving. Worse, the quota
 * listener runs SYNCHRONOUSLY inside the failing write: it trims the stored map
 * and calls `reloadRevisionsForActiveDoc()`, and the caller's unconditional
 * `set` immediately overwrote that trimmed list with the untrimmed one.
 *
 * Callers now publish only on success (`setIfSaved`), so in-memory state cannot
 * claim more history than storage holds. Storage errors still surface their own
 * toast via the listener, so no extra reporting is needed here.
 */
const saveRevisionsByDoc = (byDoc: RevisionsByDoc): boolean =>
  writeJSON(STORAGE_KEYS.revisions, byDoc);

/** Persist then publish. The in-memory `revisions` array is the panel's source
 *  of truth, so it must never get ahead of storage. Returns whether it landed. */
const saveAndPublish = (
  set: (partial: { revisions: Revision[] }) => void,
  byDoc: RevisionsByDoc,
  docId: string,
  nextList: Revision[]
): boolean => {
  if (!saveRevisionsByDoc({ ...byDoc, [docId]: nextList })) return false;
  set({ revisions: nextList });
  return true;
};

const trim = (list: Revision[]): Revision[] =>
  list.length <= REVISIONS_PER_DOC_CAP ? list : list.slice(0, REVISIONS_PER_DOC_CAP);

export const createRevisionsSlice: StateCreator<RootStore, [], [], RevisionsSlice> = (set, get) => {
  // The active doc isn't reachable via `get()` from inside a slice creator
  // — slice spreads happen left-to-right and `get()` resolves against the
  // not-yet-final state. Boot with an empty list; `src/store/index.ts`
  // calls `reloadRevisionsForActiveDoc()` once after store construction
  // to populate the active-doc's history from disk.
  /** Take over other tabs' swept links and persist the ones that changed. Links
   *  ride outside history, so this is no undo step. */
  const publishLinkSweep = ({ docs, changed }: ReturnType<typeof stripLinksToDoc>): void => {
    if (changed.length === 0) return;
    const { activeDocId, doc } = get();
    set({ docs, doc: docs[activeDocId] ?? doc });
    for (const d of changed) saveDocToLocalStorage(d);
  };

  return {
    revisions: [],

    captureSnapshot: (label) => {
      const doc = currentDoc(get());
      const docId = doc.id;
      const revision: Revision = {
        id: newRevisionId(),
        docId,
        capturedAt: Date.now(),
        doc: cloneDoc(doc),
        ...(label?.trim() ? { label: label.trim() } : {}),
      };
      const byDoc = loadRevisionsByDoc();
      const existing = byDoc[docId] ?? [];
      const nextList = trim([revision, ...existing]);
      // A failed write returns no id: the caller's contract is "here is the
      // snapshot you can restore", and there is nothing to restore.
      if (!saveAndPublish(set, byDoc, docId, nextList)) return null;
      return revision.id;
    },

    forgetClosedDocs: () => {
      const openIds = new Set<string>(get().tabOrder);
      const byDoc = loadRevisionsByDoc();
      const next: RevisionsByDoc = {};
      let docsForgotten = 0;
      let revisionsDropped = 0;
      const forgotten = new Set<string>();
      // 1. Closed docs that carry revision history — drop the revisions + the body.
      for (const [docId, list] of Object.entries(byDoc)) {
        if (openIds.has(docId)) {
          next[docId] = list;
          continue;
        }
        docsForgotten += 1;
        revisionsDropped += Array.isArray(list) ? list.length : 0;
        removeDocFromStorage(docId as DocumentId);
        forgotten.add(docId);
      }
      // 2. Session 185 — since Session 184 a close KEEPS the doc's body (reopenable
      // from the Start "All trees" library), so a closed tree that was never
      // snapshotted has no revisions and the loop above misses it. Sweep those
      // committed-only bodies too, otherwise "Forget closed documents" leaves most
      // of the closed library behind.
      for (const docId of listSavedDocIds()) {
        if (openIds.has(docId) || forgotten.has(docId)) continue;
        removeDocFromStorage(docId);
        docsForgotten += 1;
        forgotten.add(docId);
      }
      if (docsForgotten > 0) {
        saveRevisionsByDoc(next);
        // The Start library (`useSavedTrees`) re-scans storage on this bump.
        set({ savedDocsVersion: get().savedDocsVersion + 1 });
        // Gone for good, so the same clean-up as `deleteSavedDoc`.
        for (const docId of forgotten) {
          get().removeDocFromJourney(docId as DocumentId);
          publishLinkSweep(stripLinksToDoc(get().docs, docId as DocumentId));
        }
      }
      return { docsForgotten, revisionsDropped };
    },

    restoreSnapshot: (revisionId) => {
      const doc = currentDoc(get());
      const docId = doc.id;
      const byDoc = loadRevisionsByDoc();
      const list = byDoc[docId] ?? [];
      const target = list.find((r) => r.id === revisionId);
      if (!target) return;
      // F1 (security + robustness) — pass the snapshot through the same import
      // boundary every other load path uses, so a tampered `revisions:v1`
      // localStorage entry can't bypass the schema guards (and a stale-schema
      // revision gets migrated). Abort the restore (no swap) if it won't validate.
      let restored: TPDocument;
      try {
        // Links live outside history (see `preserveLinks`), so a snapshot taken
        // before one was made must not strip this side of it.
        restored = preserveLinks(importFromJSON(JSON.stringify(target.doc)), doc);
      } catch {
        // Used to be a bare `return`: the user clicked Restore, the canvas did
        // not change, and nothing said why. A snapshot that won't validate is
        // rare (a tampered or truncated `revisions:v1`) and exactly the case
        // where silence reads as a broken button.
        get().showToast(
          'error',
          "That snapshot can't be restored — its stored copy is damaged or from an unsupported version."
        );
        return;
      }
      // Safety net: capture the current doc first so the user can undo via
      // the panel. Label references the revision being restored to so the
      // history reads as a clear pair of events.
      const safetyLabel = target.label
        ? `Auto: before restoring "${target.label}"`
        : 'Auto: before restoring snapshot';
      const safety: Revision = {
        id: newRevisionId(),
        docId,
        capturedAt: Date.now(),
        doc: cloneDoc(doc),
        label: safetyLabel,
        // H3: wire `parentRevisionId` so the panel can show the lineage
        // ("this was created when we restored snapshot X"). Inherits the
        // target's branch name so the safety record lives in the same
        // bucket as what was restored.
        //
        // Session 113 — `target.id` is the branded RevisionId; use it
        // directly rather than the plain-string `revisionId` parameter
        // so the type checks without a cast.
        parentRevisionId: target.id,
        ...(target.branchName ? { branchName: target.branchName } : {}),
      };
      const nextList = trim([safety, ...list]);
      // The restore goes ahead even if the safety snapshot can't be stored —
      // the user asked for it, and refusing would be a worse surprise. But say
      // so, because the undo affordance the safety net provides won't be there,
      // and don't publish a list storage doesn't hold.
      const safetySaved = saveRevisionsByDoc({ ...byDoc, [docId]: nextList });
      if (!safetySaved) {
        get().showToast(
          'info',
          "Restored — but the 'before restoring' snapshot couldn't be saved, so this step isn't in the history."
        );
      }
      // Swap the doc. setDocument's auto-snapshot would normally fire here,
      // but we already captured the safety snapshot — set the suppression
      // flag so docMetaSlice skips its hook for this one swap.
      suppressNextAutoSnapshot = true;
      get().setDocument(restored);
      // As undo / redo do: linked entities may have vanished or come back.
      publishLinkSweep(reconcileMirrorLinks(get().docs, doc, restored));
      if (safetySaved) set({ revisions: nextList });
    },

    deleteSnapshot: (revisionId) => {
      const docId = currentDoc(get()).id;
      const byDoc = loadRevisionsByDoc();
      const list = byDoc[docId] ?? [];
      const next = list.filter((r) => r.id !== revisionId);
      if (next.length === list.length) return;
      saveAndPublish(set, byDoc, docId, next);
    },

    renameSnapshot: (revisionId, label) => {
      const docId = currentDoc(get()).id;
      const byDoc = loadRevisionsByDoc();
      const list = byDoc[docId] ?? [];
      const trimmedLabel = label.trim();
      let changed = false;
      const next = list.map((r) => {
        if (r.id !== revisionId) return r;
        if (trimmedLabel) {
          if (r.label === trimmedLabel) return r;
          changed = true;
          return { ...r, label: trimmedLabel };
        }
        if (r.label === undefined) return r;
        changed = true;
        const { label: _drop, ...rest } = r;
        return rest as Revision;
      });
      if (!changed) return;
      saveAndPublish(set, byDoc, docId, next);
    },

    reloadRevisionsForActiveDoc: () => {
      const docId = currentDoc(get()).id;
      const byDoc = loadRevisionsByDoc();
      set({ revisions: byDoc[docId] ?? [] });
    },

    branchFromRevision: (sourceRevisionId, branchName) => {
      const docId = currentDoc(get()).id;
      const byDoc = loadRevisionsByDoc();
      const list = byDoc[docId] ?? [];
      const source = list.find((r) => r.id === sourceRevisionId);
      if (!source) return null;
      const tag = branchName.trim();
      if (!tag) return null;
      // The new revision is a clone of the source's doc with a branch tag
      // and parent pointer. The live doc is unchanged — the user has to
      // actively `restoreSnapshot` on the branched revision (or any later
      // snapshot they make on it) to switch the canvas state.
      const branched: Revision = {
        id: newRevisionId(),
        docId,
        capturedAt: Date.now(),
        doc: cloneDoc(source.doc),
        label: `${tag} (forked from "${source.label ?? 'snapshot'}")`,
        // Session 113 — use the branded `source.id` rather than the
        // plain-string `sourceRevisionId` action parameter so the type
        // checks without a cast at the boundary.
        parentRevisionId: source.id,
        branchName: tag,
      };
      const nextList = trim([branched, ...list]);
      if (!saveRevisionsByDoc({ ...byDoc, [docId]: nextList })) return null;
      set({ revisions: nextList });
      return branched.id;
    },
  };
};

/**
 * Module-private flag read by `docMetaSlice` to suppress the next
 * auto-snapshot. Set by `restoreSnapshot` (which captures its own safety
 * snapshot) and cleared once the doc swap completes.
 */
let suppressNextAutoSnapshot = false;

/** Read-and-clear: consume the suppression flag exactly once. */
export const consumeAutoSnapshotSuppression = (): boolean => {
  const was = suppressNextAutoSnapshot;
  suppressNextAutoSnapshot = false;
  return was;
};

/**
 * Auto-snapshot path invoked by `docMetaSlice.setDocument` /
 * `docMetaSlice.newDocument` BEFORE swapping the doc. Captures the
 * outgoing doc with a contextual label so the user can roll back to it.
 *
 * Lives at module level (rather than as a method on the slice) so
 * docMetaSlice can call it during its own setState without the
 * recursive `set()` that a regular action would introduce. Reads / writes
 * localStorage directly to stay consistent with the slice's mutations.
 */
export const autoSnapshotOutgoing = (outgoing: TPDocument, reason: string): void => {
  if (consumeAutoSnapshotSuppression()) return;
  const byDoc = loadRevisionsByDoc();
  const list = byDoc[outgoing.id] ?? [];
  const revision: Revision = {
    id: newRevisionId(),
    docId: outgoing.id,
    capturedAt: Date.now(),
    doc: cloneDoc(outgoing),
    label: `Auto: ${reason}`,
  };
  const next = trim([revision, ...list]);
  saveRevisionsByDoc({ ...byDoc, [outgoing.id]: next });
};

/**
 * Before `incoming` overwrites a saved body with the same id, keep that body as a
 * revision when it holds different content. Returns whether one was captured.
 */
export const snapshotSupersededSavedDoc = (incoming: TPDocument): boolean => {
  const saved = loadSavedDoc(incoming.id);
  if (!saved || isEmptyDiff(computeRevisionDiff(saved, incoming))) return false;
  const byDoc = loadRevisionsByDoc();
  const list = byDoc[saved.id] ?? [];
  const revision: Revision = {
    id: newRevisionId(),
    docId: saved.id,
    capturedAt: Date.now(),
    doc: cloneDoc(saved),
    label: 'Auto: before a different copy was opened',
  };
  return saveRevisionsByDoc({ ...byDoc, [saved.id]: trim([revision, ...list]) });
};
