/**
 * Shared helpers for the per-format exporter files.
 *
 * `slug` is exported so tests can pin its edge cases directly; the
 * trigger-download helpers are internal — every per-format file calls one of
 * them at the end of its export pipeline.
 */

/**
 * Slugify a document title for filename use. Lowercase, non-alphanumeric
 * runs collapse to hyphens, leading/trailing hyphens are trimmed, the
 * result is capped at 60 chars, and an empty result falls back to "untitled".
 *
 * Exported for direct test coverage of the edge cases.
 */
export const slug = (s: string): string => {
  const hyphenated = s
    // Composed form, so "Å" typed as A + ring doesn't split the word.
    .normalize('NFC')
    .trim()
    .toLowerCase()
    // Unicode letters and digits, not `[a-z0-9]`. The ASCII-only class stripped
    // every character of a CJK / Cyrillic / Arabic / Greek title, so EVERY such
    // document downloaded as `untitled.<ext>` and they all collided in the
    // downloads folder. The characters excluded here are the ones a filesystem
    // or a shell would object to, which is what the sanitising is for.
    // Marks are part of the word in Devanagari, Thai and the like.
    .replace(/[^\p{Letter}\p{Number}\p{Mark}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  // Cut by code point: `.slice` on the string can strand half a surrogate pair.
  return Array.from(hyphenated).slice(0, 60).join('') || 'untitled';
};

/**
 * Trigger a browser download from a `Blob`. Creates an off-screen `<a>`
 * with an object URL, clicks it, removes it, and revokes the URL on the
 * next tick so the browser has time to start the download.
 */
export const triggerDownload = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 0);
};

/**
 * Same as `triggerDownload` but for `data:` URLs (used by `html-to-image`
 * which returns data URLs directly). No object URL to revoke.
 */
export const triggerDataUrlDownload = (dataUrl: string, filename: string): void => {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
};

/**
 * Cells beginning with one of these are interpreted as a FORMULA by Excel,
 * Google Sheets and LibreOffice — `=cmd|'/c calc'!A1` is the canonical demo, and
 * `@`, `+`, `-` and a leading tab reach the same parser. TP Studio's CSVs exist
 * to be handed to trackers and leadership, so a title a user typed must never
 * execute in the spreadsheet that receives it.
 *
 * The mitigation is the standard one: prefix a single quote, which spreadsheets
 * treat as "this cell is literal text". `csvImport` strips it again, so TP
 * Studio's own CSV round-trip is unchanged.
 */
export const CSV_FORMULA_LEAD = /^[=+\-@\t\r]/;
/** Exported so `csvImport` strips exactly what the exporters add. */
export const CSV_FORMULA_GUARD = "'";

/**
 * Session 135 — RFC 4180-safe CSV cell escaper. Quotes any cell
 * containing `,`, `"`, newline, or CR; doubles up internal quotes.
 * Empty / null / undefined values produce the empty cell. Shared so
 * every CSV exporter (`riskRegister.ts`, `ttTasks.ts`, …) uses one
 * encoder; previously each exporter duplicated this function inline.
 */
export const csvCell = (raw: string | number | undefined | null): string => {
  if (raw === undefined || raw === null) return '';
  const s = String(raw);
  if (s.length === 0) return '';
  // Neutralise the formula lead BEFORE quoting, so the guard character ends up
  // inside the quoted cell rather than outside it.
  // Text that already reads like a guarded cell (`'=x`) is guarded too, or the
  // importer would take the user's own quote for ours.
  const unquoted = s.startsWith(CSV_FORMULA_GUARD) ? s.replace(/^'+/, '') : s;
  const safe = CSV_FORMULA_LEAD.test(unquoted) ? `${CSV_FORMULA_GUARD}${s}` : s;
  if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
};

/**
 * Build one CSV row from an array of cells. Maps each cell through
 * `csvCell` for RFC-4180-correct escaping, then joins with commas.
 * Does NOT add a trailing newline — the caller controls line
 * terminators (Windows-style CRLF vs Unix LF) by joining with their
 * preferred separator.
 */
export const csvRow = (cells: (string | number | undefined | null)[]): string =>
  cells.map(csvCell).join(',');

/** The bytes behind a PNG data URL. Not `fetch(dataUrl)`: the page's CSP
 *  (`connect-src 'self'`) refuses it. */
export const pngBlob = (dataUrl: string): Blob =>
  new Blob(
    [Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), (c) => c.charCodeAt(0))],
    { type: 'image/png' }
  );
