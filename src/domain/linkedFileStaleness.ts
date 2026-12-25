/**
 * Session 193 — the pure predicate behind the linked-file "unsaved since last
 * save" chip. `savedAt` is the `updatedAt` of the version that was written, so
 * any other version is unsaved: a later edit, but also an EARLIER one brought
 * back by undo or a snapshot restore (which keep their old `updatedAt`, so a
 * "newer than" test called them saved). Undoing back to exactly what is on disk
 * reads as saved again.
 *
 * Kept as a leaf domain function — plain numbers in, boolean out, zero browser
 * API surface — so it's unit-testable without the Chromium-only File System
 * Access machinery it ultimately drives.
 */
export const isDirtySinceSave = (updatedAt: number, savedAt: number | undefined): boolean =>
  updatedAt !== savedAt;
