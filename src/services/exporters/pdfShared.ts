/**
 * Session 94 (Top-30 #4) — shared infrastructure for PDF exporters.
 *
 * Both `src/services/pdfExport.ts` (the canvas vector PDF) and
 * `src/services/ecWorkshopExport.ts` (the one-page EC workshop sheet)
 * lazy-import `jspdf` the same way. The `import('jspdf')` dynamic-import
 * sits in one place so the bundle splitter consistently emits a single
 * jspdf chunk; a future PDF exporter calls `loadJsPdf()` and gets the
 * same lazy-loaded constructor.
 *
 * Session 112 knip pass — `PAGE_DIMENSIONS_MM` / `dimensionsFor` /
 * `sanitizeForLatin1Pdf` / `PdfPageSize` / `PdfOrientation` were
 * authored alongside `loadJsPdf` but the two exporters declare their
 * own page-dimensions and don't use the sanitizer. Removed as
 * unused; add back from real call-site demand if a third PDF
 * exporter ever wants them.
 */
import type { jsPDF } from 'jspdf';

/**
 * Lazy-load jspdf and return a ready-to-construct `jsPDF` class. The
 * caller decides orientation / unit / format. Awaited in async export
 * paths so the import lands only when the user actually invokes a
 * PDF export — keeping the eager bundle under the 200-KB-gz target.
 */
export const loadJsPdf = async (): Promise<typeof jsPDF> => {
  const { jsPDF: ctor } = await import('jspdf');
  return ctor;
};

/**
 * jsPDF's built-in fonts only encode WinAnsi. One character outside it does not
 * just print wrong: jsPDF switches the whole run to a two-byte encoding the font
 * can't read, so the entire string comes out as noise. Every string drawn into a
 * PDF therefore goes through {@link toPdfText}. Embedding a Unicode font was
 * rejected for its bundle cost.
 */

/** The WinAnsi characters that sit outside Latin-1 (bytes 0x80–0x9F). */
const WINANSI_EXTRAS = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');

/** Look-alikes for characters the app itself writes (D′, arrows) or users
 *  commonly type, so they stay readable instead of becoming "?". */
const SUBSTITUTES: Record<string, string> = {
  '′': "'",
  '″': '"',
  '→': '->',
  '←': '<-',
  '↔': '<->',
  '⇒': '=>',
  '−': '-',
  '‐': '-',
  '‑': '-',
  '≤': '<=',
  '≥': '>=',
  '≠': '!=',
};

const isWinAnsi = (ch: string): boolean => {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    cp === 0x0a ||
    (cp >= 0x20 && cp <= 0x7e) ||
    (cp >= 0xa0 && cp <= 0xff) ||
    WINANSI_EXTRAS.has(ch)
  );
};

/** Degrade `text` character by character to something the built-in fonts can draw. */
export const toPdfText = (text: string): string => {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    if (isWinAnsi(ch)) out += ch;
    else if (ch in SUBSTITUTES) out += SUBSTITUTES[ch];
    else if (ch === '\t') out += ' ';
    else if (!/[\r\p{Mark}\p{Format}]/u.test(ch)) {
      // Keep the base letter of an accented one (ā → a); "?" for the rest.
      const base = ch.normalize('NFKD').replace(/\p{Mark}/gu, '');
      out += base && [...base].every(isWinAnsi) ? base : '?';
    }
  }
  return out;
};

/**
 * Session 193 — true when `text` carries characters {@link toPdfText} cannot
 * keep (CJK, Cyrillic, Greek, emoji …). The export dialogs use it to warn;
 * browser print (Ctrl/Cmd+P) uses system fonts and is unaffected.
 */
export const hasUnprintablePdfChars = (text: string): boolean => {
  for (const ch of text.normalize('NFC')) {
    if (!isWinAnsi(ch) && !(ch in SUBSTITUTES) && !/[\t\r\p{Format}]/u.test(ch)) return true;
  }
  return false;
};
