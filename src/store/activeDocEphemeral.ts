import { speculationDefaults } from './uiSlice/speculationSlice';

/**
 * The per-doc *ephemeral* UI state that must reset whenever the active
 * document changes. Every field keys off the *previous* doc's
 * entities/edges — the selection's ids, the editing-entity id, the
 * walkthrough's targetIds, the speculation overlay's entity→state map, and
 * `searchMatchIndex` (an index into the active doc's match list) — so
 * carrying any of it into a different document is a bug. Each doc-change
 * action (`setDocument` / `newDocument` / `openTab` / `switchTab` /
 * `closeTab`, and a cross-doc undo / redo) spreads this, so a new action physically can't forget one.
 *
 * History (`past` / `future`) is deliberately NOT here — each caller swaps
 * or pushes it differently (tab park/restore vs. a single undo entry).
 */
export const activeDocEphemeralReset = () => ({
  selection: { kind: 'none' as const },
  editingEntityId: null,
  walkthrough: { kind: 'closed' as const },
  searchMatchIndex: 0,
  // Compare / side-by-side are per-doc views of a revision in the CURRENT doc's
  // history. A doc swap must clear them, or the entering tab is stuck in a ghost
  // compare state: its revisions no longer contain the compared id, so the
  // banner renders no diff (and no way to exit) while the canvas stays locked.
  compareRevisionId: null,
  sideBySideRevisionId: null,
  // Session 183 — focusing any document leaves the Start (workspace) surface.
  // Centralised here so every doc-entry path (the palette "New diagram", the
  // diagram / template pickers, a Start tree card, the hero "Build a CRT")
  // exits Start without each call site having to remember to.
  startSection: null,
  // Hoist is a view of ONE group in ONE document. Carried across a swap, the
  // incoming doc doesn't contain that group, so `visibleEntityIdsForHoist`
  // returns an empty set and the canvas renders nothing — while `Breadcrumb`
  // also returns null, removing the affordance that would let the user climb
  // back out. `groupsSlice` already guards this exact shape for `deleteGroup`;
  // a doc swap is the same event by another route.
  hoistedGroupId: null,
  // Same class of bug, opposite symptom: the creation wizard is bound to the
  // diagram type it was opened for, so a wizard left open across a tab switch
  // kept answering into the NEW document — a Goal-Tree wizard minting Goal-Tree
  // entities inside a CRT.
  creationWizard: null,
  // A pin waiting for its comment is a point on the OLD canvas.
  pendingCommentAnchor: null,
  // An armed gesture (edge-join / pending-edge) holds an id from the OLD doc.
  // `duplicateTab` keeps entity ids, so the id can even resolve in the new one.
  canvasMode: { kind: 'idle' as const },
  ...speculationDefaults(),
});
