import {
  docBackupKey,
  docCommittedKey,
  docLiveKey,
  tabsManifestKey,
} from '@/services/storage/keys';
import { readString, removeKey, STORAGE_KEYS, writeString } from '@/services/storage/storage';
import { isObject } from './guards';
import { importFromJSON } from './persistenceJson';
import type { DocumentId, TPDocument } from './types';

/**
 * localStorage persistence for the active document + the multi-doc tab slots.
 * Built on the pure `importFromJSON` round-trip in `persistenceJson.ts`; both
 * are re-exported from `persistence.ts` so `@/domain/persistence` stays the
 * single import site for every consumer.
 *
 * Split out of `persistence.ts` (Session 165). See the multi-doc banner lower
 * in the file for the per-doc storage model.
 */

/** Re-exported for tests and any consumer that needs the literal key. */
export const STORAGE_KEY = STORAGE_KEYS.doc;

/**
 * Session 135 / Perf #27 — in-memory copy of the last committed
 * serialized doc. The backup-slot write needs the *prior* committed
 * payload; keeping it here avoids a full `localStorage` read (and JSON
 * re-parse-free string fetch) on every save. `null` until the first
 * save of the session, where we fall back to reading the slot once.
 */
let lastCommittedRaw: string | null = null;

export const saveToLocalStorage = (doc: TPDocument, serialized?: string): void => {
  // Perf #26 — store the COMPACT serialization (no `null, 2`
  // indentation). Pretty-printing is for human-facing file exports
  // (`exportToJSON`); the localStorage payload is machine-read only, so
  // indentation just doubles the string size and serialize time on a
  // path that runs on every committed save. `importFromJSON` parses
  // compact and pretty identically.
  // Session 144 — accept a pre-built body so `persistActiveDoc` can stringify
  // the doc ONCE and feed both this and the per-doc writer; standalone callers
  // omit it and serialize here (unchanged behaviour, byte-identical output).
  const raw = serialized ?? JSON.stringify(doc);
  // FL-EX9: copy the prior committed doc into the backup slot BEFORE
  // overwriting the main slot. If the new write fails mid-flight (quota
  // error, mid-write tab kill, partial JSON), the backup still points at
  // the last known-good state. Perf #27: prefer the in-memory prior over
  // a fresh slot read.
  const prior = lastCommittedRaw ?? readString(STORAGE_KEYS.doc);
  if (prior !== null) writeString(STORAGE_KEYS.docBackup, prior);
  // Only advance the in-memory "last committed" cache when the write actually
  // landed. On a quota-exceeded write `writeString` returns false; updating the
  // cache anyway would let the NEXT save copy a never-committed payload into the
  // backup slot, breaking the FL-EX9 invariant that `docBackup` tracks a
  // known-good snapshot. Keep the cache pinned to the last payload that committed.
  if (writeString(STORAGE_KEYS.doc, raw)) lastCommittedRaw = raw;
};

/**
 * FL-EX9 — load result surfaces how the document was reconstructed so the
 * boot path can show a recovery toast when something unusual happened.
 *
 *   - `recoveredFromBackup` — main slot was unreadable; we loaded the
 *     previous-save snapshot from `docBackup`. The user lost at most one
 *     save's worth of changes.
 *   - `recoveredFromLiveDraftOnly` — both main and backup were unreadable;
 *     the synchronously-written live-draft slot was the only thing left.
 *     The user kept their edits but the committed snapshot was lost.
 *
 * `doc` is the reconstructed document or `null` when nothing usable
 * survived. At most one of the recovery flags is set.
 */
export type LoadResult = {
  doc: TPDocument | null;
  recoveredFromBackup: boolean;
  recoveredFromLiveDraftOnly: boolean;
};

/** Parse a stored doc payload, returning `null` on absent or invalid JSON. */
const tryParseDoc = (raw: string | null): TPDocument | null => {
  if (raw === null) return null;
  try {
    return importFromJSON(raw);
  } catch {
    return null;
  }
};

/**
 * Pure committed / live / backup precedence resolver. Extracted in
 * Batch 2.2 so the legacy single-doc loader and the per-doc loader
 * (`loadDocByIdWithStatus`) share ONE proven recovery policy instead of
 * duplicating it. Precedence:
 *
 *   1. committed intact → committed, unless a live draft has a newer
 *      `updatedAt` (un-committed edits from the previous session win).
 *   2. committed unreadable → backup (recoveredFromBackup), unless the
 *      live draft is newer than the backup → live (still a backup-tier
 *      recovery: the most recent committed snapshot was lost).
 *   3. only the live draft survived → live (recoveredFromLiveDraftOnly).
 *   4. nothing usable → `{ doc: null }`.
 */
const pickBestDoc = (
  committedRaw: string | null,
  liveRaw: string | null,
  backupRaw: string | null
): LoadResult => {
  const committed = tryParseDoc(committedRaw);
  const live = tryParseDoc(liveRaw);
  const backup = tryParseDoc(backupRaw);

  if (committed) {
    if (live && live.updatedAt > committed.updatedAt) {
      return { doc: live, recoveredFromBackup: false, recoveredFromLiveDraftOnly: false };
    }
    return { doc: committed, recoveredFromBackup: false, recoveredFromLiveDraftOnly: false };
  }
  if (backup) {
    if (live && live.updatedAt > backup.updatedAt) {
      return { doc: live, recoveredFromBackup: true, recoveredFromLiveDraftOnly: false };
    }
    return { doc: backup, recoveredFromBackup: true, recoveredFromLiveDraftOnly: false };
  }
  if (live) {
    return { doc: live, recoveredFromBackup: false, recoveredFromLiveDraftOnly: true };
  }
  return { doc: null, recoveredFromBackup: false, recoveredFromLiveDraftOnly: false };
};

export const loadFromLocalStorageWithStatus = (): LoadResult =>
  pickBestDoc(
    readString(STORAGE_KEYS.doc),
    readString(STORAGE_KEYS.docLive),
    readString(STORAGE_KEYS.docBackup)
  );

/**
 * Backwards-compatible wrapper that drops the recovery metadata. New
 * code should prefer {@link loadFromLocalStorageWithStatus}; tests and
 * legacy callers can keep using this.
 */
export const loadFromLocalStorage = (): TPDocument | null => loadFromLocalStorageWithStatus().doc;

export const clearLocalStorage = (): void => {
  removeKey(STORAGE_KEYS.doc);
  removeKey(STORAGE_KEYS.docBackup);
  // The legacy LIVE draft too. Leaving it behind meant a "cleared" document was
  // resurrected on the next boot through the legacy recovery path.
  removeKey(STORAGE_KEYS.docLive);
  // Session 135 security audit — also drop the in-memory Perf #27 cache.
  // Otherwise a subsequent `saveToLocalStorage` would write the stale
  // pre-clear payload to the backup slot (the canonical state at that
  // point is empty, not the cached prior value). Currently unreachable
  // from the UI (no production caller), but the cache should match the
  // canonical storage state for future-safety + test correctness.
  lastCommittedRaw = null;
  // Batch 2.2 — also drop the per-doc slots the manifest knows about, plus
  // the manifest itself, so a clear leaves no stale per-doc body that the
  // multi-doc boot path (`loadAllTabsWithStatus`) would resurrect.
  // (Phase 5: enumerate by the `tp-studio:doc:` key prefix once tabs can
  // exist beyond a single-entry manifest.)
  const manifest = readTabsManifest();
  if (manifest) {
    for (const id of manifest.tabOrder) {
      removeKey(docCommittedKey(id));
      removeKey(docLiveKey(id));
      removeKey(docBackupKey(id));
    }
  }
  removeKey(tabsManifestKey);
};

// ───────────────────────────────────────────────────────────────────────
// Multi-doc tabs — Phase 2, Batch 2.2: per-doc persistence + tab manifest.
// See docs/MULTI_DOC_TABS_PLAN.md.
//
// Storage model (the app is still SINGLE-TAB in Phase 2, so `tabOrder`
// always holds exactly one id — the plumbing is exercised under single-tab
// before Phase 5 turns on the real tab strip):
//
//   tp-studio:doc:<id>:committed:v2   per-doc committed body (debounced)
//   tp-studio:doc:<id>:live:v2        per-doc live draft (sync / keystroke)
//   tp-studio:doc:<id>:backup:v2      per-doc prior-commit rotation
//   tp-studio:tabs:v1                 manifest { activeDocId, tabOrder }
//
// DUAL-WRITE: every committed save ALSO writes the legacy single-doc slots
// (via `saveToLocalStorage`). That keeps a pre-2.2 build (a rollback, or an
// older cached PWA shell) bootable from the same browser — eliminating the
// downgrade-data-loss risk of a hard format switch. Phase 5 drops the
// legacy write (one line in `persistActiveDoc`) once tabs ship for real.
// ───────────────────────────────────────────────────────────────────────

/** Tab manifest payload — which docs are open and which one is active. */
export type TabsManifest = {
  activeDocId: DocumentId;
  tabOrder: DocumentId[];
};

/**
 * Per-doc committed write with backup rotation — the per-doc analogue of
 * `saveToLocalStorage`. Copies the prior committed body into the per-doc
 * backup slot BEFORE overwriting committed, so a mid-write failure (quota,
 * tab kill) leaves the last good snapshot intact.
 *
 * Reads the prior body straight from storage rather than caching it in
 * memory: this runs on the debounced path (not per-keystroke), so one
 * extra `getItem` is negligible, and it sidesteps the stale-cache bug
 * class that a per-doc `lastCommitted` map would introduce across doc
 * swaps / tab closes.
 */
export const saveDocToLocalStorage = (doc: TPDocument, serialized?: string): boolean => {
  const committedKey = docCommittedKey(doc.id);
  const prior = readString(committedKey);
  if (prior !== null) writeString(docBackupKey(doc.id), prior);
  // Session 144 — accept a pre-built body so `persistActiveDoc` serializes once
  // for both slots; standalone callers (docMetaSlice rename / create / swap)
  // omit it and serialize here.
  // Returns whether the committed body landed. `writeString` has always reported
  // that, and every caller here dropped it — which is how the debounced
  // scheduler came to delete the live drafts after a write that never happened.
  return writeString(committedKey, serialized ?? JSON.stringify(doc));
};

/**
 * Drop a single doc's per-doc slots (committed / live / backup) — Batch 5.1,
 * used by `closeTab` so a closed tab leaves no orphaned body in storage.
 * The tab manifest is rewritten separately by the calling tab action.
 */
export const removeDocFromStorage = (id: DocumentId): void => {
  removeKey(docCommittedKey(id));
  removeKey(docLiveKey(id));
  removeKey(docBackupKey(id));
};

/**
 * Drop the revision history of one or more docs, in a single rewrite of the
 * shared `revisions:v1` map.
 *
 * Separate from `removeDocFromStorage` on purpose: that runs per doc, and
 * folding a whole-map rewrite into it would make the bulk paths (eviction,
 * "Forget closed documents") quadratic. `forgetClosedDocs` builds its own
 * surviving map and does not need this; the callers that delete a doc one at a
 * time do.
 *
 * Without this, deleting a tree left up to 50 full document snapshots behind —
 * the single largest per-doc payload — so a "deleted" tree kept most of its
 * bytes, and re-importing the same file (ids are preserved on export) brought
 * its history back from the dead.
 */
export const dropRevisionsForDocs = (ids: readonly string[]): void => {
  if (ids.length === 0) return;
  const drop = new Set<string>(ids);
  rewriteRevisions((docId) => !drop.has(docId));
};

/**
 * Quota mitigation, tier 1a — drop revision history belonging to docs that no
 * longer have a body in storage and aren't open in a tab.
 *
 * This is where the "deleting a tree leaves its revisions behind" leak is
 * reclaimed. It is NOT reclaimed at delete time on purpose: `deleteSavedDoc`
 * offers an Undo that re-persists the body, and dropping the history there
 * would make that Undo lossy. Sweeping orphans under storage pressure gets the
 * bytes back at the only moment it matters, and cannot lose anything the user
 * can still reach. Returns how many docs' histories were dropped.
 */
export const dropOrphanedRevisions = (openIds: ReadonlySet<string>): number => {
  const alive = new Set<string>([...listSavedDocIds(), ...openIds]);
  return rewriteRevisions((docId) => alive.has(docId));
};

/** Rewrite `revisions:v1`, keeping only doc ids for which `keep` is true.
 *  Returns the number of dropped entries; writes nothing when none matched. */
const rewriteRevisions = (keep: (docId: string) => boolean): number => {
  const raw = readString(STORAGE_KEYS.revisions);
  if (raw === null) return 0;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (!isObject(parsed)) return 0;
  const next: Record<string, unknown> = {};
  let removed = 0;
  for (const [docId, list] of Object.entries(parsed)) {
    if (keep(docId)) next[docId] = list;
    else removed += 1;
  }
  if (removed > 0) writeString(STORAGE_KEYS.revisions, JSON.stringify(next));
  return removed;
};

/**
 * Phase 6 quota mitigation — drop ONLY the backup slot for one doc (the
 * lowest-value per-doc data; its committed + live bodies remain). Returns
 * whether a backup slot actually existed, so callers can count what they
 * freed.
 */
export const removeDocBackup = (id: DocumentId): boolean => {
  const key = docBackupKey(id);
  const existed = readString(key) !== null;
  removeKey(key);
  return existed;
};

/** Per-doc loader — committed / live / backup precedence for ONE doc id. */
const loadDocByIdWithStatus = (id: DocumentId): LoadResult =>
  pickBestDoc(
    readString(docCommittedKey(id)),
    readString(docLiveKey(id)),
    readString(docBackupKey(id))
  );

/**
 * Session 184 — every saved doc id in storage (open OR closed). Closing a tab
 * no longer deletes the body, so the Start "All trees" library reads these to
 * keep closed trees reachable; only an explicit delete (or "Forget closed
 * documents") removes one. The committed slot is the source of truth — a doc
 * without one is treated as not-saved.
 */
const DOC_COMMITTED_KEY_RE = /^tp-studio:doc:(.+):committed:v2$/;
export const listSavedDocIds = (): DocumentId[] => {
  if (typeof localStorage === 'undefined') return [];
  const ids: DocumentId[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    const match = key ? DOC_COMMITTED_KEY_RE.exec(key) : null;
    if (match?.[1]) ids.push(match[1] as DocumentId);
  }
  return ids;
};

/** Load one saved doc by id (committed / live / backup precedence); `null` if
 *  nothing usable is stored under that id. */
export const loadSavedDoc = (id: DocumentId): TPDocument | null => loadDocByIdWithStatus(id).doc;

/**
 * Quota mitigation, final tier (Session 185) — evict up to `batch` of the oldest
 * CLOSED saved trees (ids NOT in `openIds`), oldest `updatedAt` first, to free
 * localStorage when the cheaper tiers (trim revisions, drop inactive backups)
 * freed nothing. This is the only tier that drops a user's primary saved
 * document, so the caller keeps it last + conservative and tells the user to
 * export anything they want to keep. Returns how many trees were removed.
 */
export const evictOldestClosedTrees = (openIds: ReadonlySet<string>, batch: number): number => {
  const closed: { id: DocumentId; updatedAt: number }[] = [];
  for (const id of listSavedDocIds()) {
    if (openIds.has(id)) continue;
    const doc = loadSavedDoc(id);
    // A doc we cannot parse is SKIPPED, not evicted first. The old code used
    // `?? 0` for the sort key, which put every unreadable doc at the front of
    // the deletion queue — and the most likely reason a doc is unreadable is
    // that a NEWER build wrote it (`applyMigrations` throws for a version above
    // ours, and the PWA's `registerType: 'prompt'` means a stale shell can run
    // for days). So the first thing deleted was the user's newest work, exactly
    // the data we understand least well. If nothing parseable is closed, this
    // tier frees nothing and the caller falls through to telling the user.
    if (!doc) continue;
    closed.push({ id, updatedAt: doc.updatedAt });
  }
  closed.sort((a, b) => a.updatedAt - b.updatedAt);
  const victims = closed.slice(0, Math.max(0, batch));
  for (const { id } of victims) removeDocFromStorage(id);
  // Revisions are the LARGEST payload per doc (up to 50 full document
  // snapshots), so evicting bodies while leaving them behind freed little and
  // guaranteed the cascade re-fired and ate more trees.
  dropRevisionsForDocs(victims.map((v) => v.id));
  return victims.length;
};

/** Validate a parsed manifest shape. Returns `null` if absent / malformed. */
const parseTabsManifest = (raw: string | null): TabsManifest | null => {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  const { activeDocId, tabOrder } = parsed as { activeDocId?: unknown; tabOrder?: unknown };
  if (typeof activeDocId !== 'string') return null;
  if (!Array.isArray(tabOrder) || !tabOrder.every((t) => typeof t === 'string')) return null;
  return { activeDocId: activeDocId as DocumentId, tabOrder: tabOrder as DocumentId[] };
};

/** Read + validate the tab manifest. `null` when absent or malformed. */
export const readTabsManifest = (): TabsManifest | null =>
  parseTabsManifest(readString(tabsManifestKey));

/** Write the tab manifest (tiny payload — callers write synchronously). */
export const persistTabsManifest = (manifest: TabsManifest): void => {
  writeString(tabsManifestKey, JSON.stringify(manifest));
};

/**
 * Persist the active document's BODY on the debounce scheduler's committed
 * write: per-doc committed + backup rotation (`saveDocToLocalStorage`) plus
 * the legacy single-doc dual-write (downgrade safety; drop in a later
 * cleanup).
 *
 * It deliberately does NOT touch the tab manifest. The manifest is owned by
 * the tab actions (openTab / switchTab / closeTab / reorderTabs /
 * duplicateTab), which know the real `tabOrder`. Writing a single-tab
 * manifest here (as Batch 2.2 did, when single-tab) would clobber a
 * multi-tab manifest on the very next committed edit — which silently
 * dropped every tab but the active one on reload (Batch 5.4 fix).
 */
export const persistActiveDoc = (doc: TPDocument): boolean => {
  // Serialize ONCE and feed both writers. The per-doc committed slot and the
  // legacy single-doc slot store the byte-identical compact body, so a single
  // `JSON.stringify` (the costly part on a large doc — ~30–50 ms at 200
  // entities) replaces the two this used to do. Mirrors the live-draft path,
  // which already serializes once and writes both its slots.
  const serialized = JSON.stringify(doc);
  // The per-doc slot is the one that decides. The legacy single-doc slot is a
  // downgrade-safety duplicate, so its failure is survivable; losing the per-doc
  // committed body while the live draft is being deleted is not. Both writes
  // still run — `&&` would skip the second and silently drop the dual-write.
  const committed = saveDocToLocalStorage(doc, serialized);
  saveToLocalStorage(doc, serialized);
  return committed;
};

/**
 * Boot loader for the multi-doc world. The result mirrors the store's
 * Batch-2.1 fields (`docs` / `activeDocId` / `tabOrder`) plus the
 * active-doc recovery flags.
 *
 *   - Manifest present → load each listed doc from its per-doc slots (the
 *     new canonical path, exercised here under single-tab before Phase 5
 *     depends on it). Tabs whose body was lost are dropped from the order.
 *   - Manifest absent → legacy single-doc format (pre-2.2) or a first-ever
 *     run. Load via the legacy slots and, if a doc survived, MIGRATE it
 *     into the per-doc format + write the manifest so the next boot takes
 *     the manifest path.
 *
 * Phase 5 will (a) build true multi-tab state from `docs` / `tabOrder`
 * rather than collapsing to the active doc at the boot call site, and
 * (b) lazy-parse non-active bodies (locked decision #3). In single-tab
 * there is at most one body, so the eager load here is already optimal.
 */
export type TabsLoadResult = {
  docs: Record<DocumentId, TPDocument>;
  activeDocId: DocumentId | null;
  tabOrder: DocumentId[];
  recoveredFromBackup: boolean;
  recoveredFromLiveDraftOnly: boolean;
  migratedFromLegacy: boolean;
  /**
   * Tabs the manifest listed whose body could not be loaded from ANY slot.
   *
   * The recovery flags above only describe the ACTIVE doc, so a background tab
   * that failed to parse was dropped from `tabOrder` and never mentioned: two
   * tabs in, one tab out, nothing said. The boot handler surfaces this.
   */
  lostTabs: number;
};

export const loadAllTabsWithStatus = (): TabsLoadResult => {
  const manifest = readTabsManifest();
  if (manifest) {
    const docs: Record<DocumentId, TPDocument> = {};
    let recoveredFromBackup = false;
    let recoveredFromLiveDraftOnly = false;
    for (const id of manifest.tabOrder) {
      const res = loadDocByIdWithStatus(id);
      if (res.doc) {
        docs[id] = res.doc;
        if (id === manifest.activeDocId) {
          recoveredFromBackup = res.recoveredFromBackup;
          recoveredFromLiveDraftOnly = res.recoveredFromLiveDraftOnly;
        }
      }
    }
    // Resolve the active id: the manifest's choice if its body survived,
    // else the first surviving tab so a lost active body still boots to
    // something the user had open.
    const survivingOrder = manifest.tabOrder.filter((id) => Object.hasOwn(docs, id));
    const activeDocId =
      manifest.activeDocId && Object.hasOwn(docs, manifest.activeDocId)
        ? manifest.activeDocId
        : (survivingOrder[0] ?? null);
    return {
      docs,
      activeDocId,
      tabOrder: survivingOrder,
      recoveredFromBackup,
      recoveredFromLiveDraftOnly,
      migratedFromLegacy: false,
      lostTabs: manifest.tabOrder.length - survivingOrder.length,
    };
  }

  // No manifest — legacy single-doc format or a first-ever run.
  const legacy = loadFromLocalStorageWithStatus();
  if (legacy.doc) {
    const { doc } = legacy;
    // One-time migration: establish the per-doc format + a single-tab
    // manifest so the next boot takes the manifest path above. The manifest
    // write is explicit here because `persistActiveDoc` no longer touches it
    // (it's the tab actions' job). Idempotent for this doc.
    persistActiveDoc(doc);
    persistTabsManifest({ activeDocId: doc.id, tabOrder: [doc.id] });
    return {
      docs: { [doc.id]: doc },
      activeDocId: doc.id,
      tabOrder: [doc.id],
      recoveredFromBackup: legacy.recoveredFromBackup,
      recoveredFromLiveDraftOnly: legacy.recoveredFromLiveDraftOnly,
      migratedFromLegacy: true,
      lostTabs: 0,
    };
  }

  // Nothing stored at all.
  return {
    docs: {},
    activeDocId: null,
    tabOrder: [],
    recoveredFromBackup: false,
    recoveredFromLiveDraftOnly: false,
    migratedFromLegacy: false,
    lostTabs: 0,
  };
};
