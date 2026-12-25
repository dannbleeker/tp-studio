import type { Node } from '@xyflow/react';
import { structuralEntities } from '@/domain/graph';
import { printLegendFor } from '@/domain/printLegend';
import { buildReasoningSentences } from '@/domain/reasoningExport';
import { SURFACE_LIGHT } from '@/domain/tokens';
import type { DiagramType, TPDocument } from '@/domain/types';
import { prepareExport, withoutSelection } from '@/services/exporters/image';
import { loadJsPdf, toPdfText } from '@/services/exporters/pdfShared';
import { slug, triggerDownload } from '@/services/exporters/shared';

/**
 * Session 80 / brief §8.1 + §8.6 + §8.8 + §8.13 — direct PDF download.
 *
 * The diagram is a high-resolution PNG snapshot of the live React Flow
 * viewport. It is NOT vector: `html-to-image`'s SVG is a single
 * `<foreignObject>` wrapping cloned HTML, which SVG-to-PDF converters such as
 * `svg2pdf.js` cannot draw, so that route produced pages with no diagram.
 * Header, footer, legend, appendix and reasoning are real PDF text in the
 * built-in (WinAnsi) Helvetica; see `toPdfText`.
 *
 * Multi-page output: when the diagram is taller than one page's drawable area,
 * each page shows the next vertical slice of the same image. Width is always
 * fitted to the page — horizontal page navigation is hard to follow.
 */

export type PdfPageSize = 'a4' | 'letter';
export type PdfMode = 'standard' | 'workshop' | 'inksaving';

export interface PdfExportOptions {
  pageSize?: PdfPageSize;
  /** Session 178 — page orientation. Defaults to portrait; landscape swaps
   *  the page width/height so the existing pagination math just works. */
  orientation?: 'portrait' | 'landscape';
  mode?: PdfMode;
  /** "Selection only": ids of the selected entities, groups and edges. The
   *  diagram then shows nothing else. Unset = the whole canvas. */
  selectedIds?: ReadonlySet<string>;
  /** When true, append a numbered list of every entity's description. */
  includeAppendix?: boolean;
  /** When true, append the cause→effect reasoning read-out (one numbered
   *  sentence per link in topological order). */
  includeReasoning?: boolean;
  /** When true, print the diagram's one-line, type-specific "how to read this"
   *  legend under the header on every diagram page (parity with the
   *  browser-print `PrintLegend`). Freeform diagrams have no rule, so nothing
   *  is reserved or drawn for them. */
  includeLegend?: boolean;
  /** Free text rendered at the top of every page. Merge fields are
   * resolved by the caller — pdfExport itself does no templating. */
  header?: string;
  /** Free text rendered at the bottom of every page. */
  footer?: string;
}

/**
 * Yield to the browser's paint cycle so any pending React renders (e.g.,
 * the caller's "busy" state flip) can flush before this function takes
 * over the main thread. `requestAnimationFrame` is the right tool — it
 * resolves after the next paint, which is exactly when we want the
 * "Saving…" button label to be on screen.
 */
const yieldToPaint = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      // jsdom + Node test environments don't have rAF; fall through to
      // setTimeout(0) so unit tests don't hang.
      setTimeout(resolve, 0);
    }
  });

// Page geometry — millimetres, jspdf's default unit.
const PAGE_DIMENSIONS_MM: Record<PdfPageSize, { width: number; height: number }> = {
  a4: { width: 210, height: 297 },
  letter: { width: 215.9, height: 279.4 },
};
const MARGIN_MM = 12; // generous breathing room on all sides
const HEADER_BAND_MM = 8; // top band reserved for the header text
const FOOTER_BAND_MM = 8; // bottom band reserved for the footer text
// Y of the first row below the header band: the legend draws here and the
// diagram's drawable area starts here (+ the legend band, when present). One
// name so `drawLegend` and `drawableTopMm` can't drift apart.
const HEADER_BAND_BOTTOM_MM = MARGIN_MM + HEADER_BAND_MM;
const HEADER_FONT_PT = 8;
const FOOTER_FONT_PT = 8;
const APPENDIX_TITLE_FONT_PT = 14;
const APPENDIX_BODY_FONT_PT = 10;
const APPENDIX_LINE_HEIGHT_MM = 4.5;
// How-to-read legend (Session 179) — a touch smaller than the appendix body so
// it reads as a caption; italic + the same #525252 gray as the browser-print
// `PrintLegend` block.
const LEGEND_FONT_PT = 9;
const LEGEND_LINE_HEIGHT_MM = 4;
// Breathing room between the legend band and the diagram below it.
const LEGEND_GAP_MM = 2;

// 3× is sharp in print. The limits keep a huge diagram inside what browsers can
// rasterise (16384 px a side; ~16 MP on iOS) instead of yielding a blank image.
const CAPTURE_PIXEL_RATIO = 3;
const MAX_CAPTURE_SIDE_PX = 16384;
const MAX_CAPTURE_AREA_PX = 16_000_000;

/** Exported for direct test coverage. */
export const capturePixelRatio = (widthPx: number, heightPx: number): number =>
  Math.min(
    CAPTURE_PIXEL_RATIO,
    MAX_CAPTURE_SIDE_PX / Math.max(widthPx, heightPx),
    Math.sqrt(MAX_CAPTURE_AREA_PX / (widthPx * heightPx))
  );

/**
 * Selection-only capture filter. `html-to-image` clones an `<svg>` wholesale,
 * without filtering its children, and React Flow gives each edge its own
 * `<svg>`, so edges are dropped at that level. Edge chips and junctor overlays
 * are portalled away from their edge and carry no id we can match, so those
 * layers are left out whole rather than printing marks for hidden edges.
 */
export const isInSelection = (el: Element, selectedIds: ReadonlySet<string>): boolean => {
  const classes = el.classList;
  if (!classes) return true; // text nodes
  if (
    classes.contains('react-flow__edgelabel-renderer') ||
    classes.contains('react-flow__viewport-portal')
  ) {
    return false;
  }
  const item =
    el.tagName.toLowerCase() === 'svg' ? el.querySelector(':scope > .react-flow__edge') : el;
  const isItem =
    item?.classList.contains('react-flow__node') || item?.classList.contains('react-flow__edge');
  return isItem ? selectedIds.has(item?.getAttribute('data-id') ?? '') : true;
};

/** Edge strokes per mode. Inline because SVG subtrees are cloned without
 *  stylesheet rules (see print.css for the rest of each mode). */
const EDGE_STROKE: Partial<Record<PdfMode, { stroke: string; strokeWidth: string }>> = {
  inksaving: { stroke: '#525252', strokeWidth: '0.75px' },
  workshop: { stroke: '#404040', strokeWidth: '2.5px' },
};

/** Restyle the live edge paths for the capture; returns the undo. */
const styleEdges = (flowEl: HTMLElement, mode: PdfMode): (() => void) => {
  const style = EDGE_STROKE[mode];
  if (!style) return () => {};
  const paths = [...flowEl.querySelectorAll<SVGPathElement>('.react-flow__edge-path')];
  const before = paths.map((p) => p.getAttribute('style'));
  for (const p of paths) Object.assign(p.style, style);
  return () => {
    paths.forEach((p, i) => {
      const prev = before[i];
      if (prev == null) p.removeAttribute('style');
      else p.setAttribute('style', prev);
    });
  };
};

interface DiagramImage {
  dataUrl: string;
  widthPx: number;
  heightPx: number;
}

/** Snapshot the live canvas with the dialog's mode + selection applied. */
const captureCanvasImage = async (
  nodes: Node[],
  mode: PdfMode,
  selectedIds: ReadonlySet<string> | undefined
): Promise<DiagramImage | null> => {
  const ctx = prepareExport(nodes, selectedIds);
  if (!ctx) return null;
  const { toPng } = await import('html-to-image');
  // The mode classes drive rules in print.css. `html-to-image` copies computed
  // styles, so they must be on the live DOM while it clones.
  const modeClass = `pdf-mode-${mode}`;
  const root = document.documentElement;
  // Both print modes draw dark strokes for paper: capture them in the light theme.
  const onPaper = mode !== 'standard';
  const restoreDark = onPaper && root.classList.contains('dark');
  if (restoreDark) root.classList.remove('dark');
  ctx.flowEl.classList.add(modeClass);
  const restoreEdges = styleEdges(ctx.flowEl, mode);
  try {
    const dataUrl = await withoutSelection(() =>
      toPng(ctx.flowEl, {
        backgroundColor: onPaper ? SURFACE_LIGHT : ctx.backgroundColor,
        pixelRatio: capturePixelRatio(ctx.width, ctx.height),
        width: ctx.width,
        height: ctx.height,
        style: ctx.style,
        ...(selectedIds && {
          filter: (el: HTMLElement) => isInSelection(el, selectedIds),
        }),
      })
    );
    return { dataUrl, widthPx: ctx.width, heightPx: ctx.height };
  } finally {
    restoreEdges();
    ctx.flowEl.classList.remove(modeClass);
    if (restoreDark) root.classList.add('dark');
  }
};

/**
 * Compute how many vertical pages a diagram of `(svgWidthPx, svgHeightPx)`
 * occupies on a page with `(usableWidthMm, usableHeightMm)` after
 * scaling so the SVG's width matches the page's usable width.
 * Exported for direct test coverage.
 */
export const computePageCount = (
  svgWidthPx: number,
  svgHeightPx: number,
  usableWidthMm: number,
  usableHeightMm: number
): number => {
  if (svgWidthPx <= 0 || svgHeightPx <= 0) return 1;
  const scale = usableWidthMm / svgWidthPx;
  const scaledHeightMm = svgHeightPx * scale;
  return Math.max(1, Math.ceil(scaledHeightMm / usableHeightMm));
};

/**
 * Strip optional `pageNumber` / `pageCount` placeholders that the print
 * dialog's merge-field resolver left blank, and replace them now with
 * the actual page numbers. Exported for direct test coverage.
 */
export const resolvePagePlaceholders = (
  text: string,
  pageNumber: number,
  pageCount: number
): string =>
  text.replace(/\{pageNumber\}/g, String(pageNumber)).replace(/\{pageCount\}/g, String(pageCount));

/**
 * Draw the diagram image across N pages. Every page places the same image
 * (embedded once, via the shared alias) one drawable height higher than the
 * last and clips to the drawable band.
 */
const renderDiagramPages = (
  pdf: import('jspdf').jsPDF,
  image: DiagramImage,
  geometry: {
    pageWidthMm: number;
    drawableTopMm: number;
    drawableHeightMm: number;
  },
  pageCount: number,
  legendLines: readonly string[]
): void => {
  const usableWidthMm = geometry.pageWidthMm - MARGIN_MM * 2;
  const scaledHeightMm = image.heightPx * (usableWidthMm / image.widthPx);
  for (let i = 0; i < pageCount; i++) {
    if (i > 0) pdf.addPage();
    // Legend on every diagram page (not just the first) so each physical sheet
    // of a multi-page export stays self-explanatory. The band it sits in is
    // already reserved out of `drawableTopMm`, so the diagram below never
    // collides with it.
    drawLegend(pdf, legendLines);
    // Without the clip a multi-page diagram paints over the header/footer/legend
    // bands AND repeats the bottom of page i at the top of page i+1.
    // `rect(…, null)` + `clip()` + `discardPath()` defines a clip region, not a
    // stroked border; save/restore scopes it to this page.
    pdf.saveGraphicsState();
    pdf.rect(MARGIN_MM, geometry.drawableTopMm, usableWidthMm, geometry.drawableHeightMm, null);
    pdf.clip();
    pdf.discardPath();
    pdf.addImage(
      image.dataUrl,
      'PNG',
      MARGIN_MM,
      geometry.drawableTopMm - i * geometry.drawableHeightMm,
      usableWidthMm,
      scaledHeightMm,
      'diagram',
      'FAST'
    );
    pdf.restoreGraphicsState();
  }
};

/** Drawn last, once every page exists, so `{pageCount}` is the real count. */
const drawHeadersAndFooters = (
  pdf: import('jspdf').jsPDF,
  headerText: string,
  footerText: string,
  pageHeightMm: number
): void => {
  const pageCount = pdf.getNumberOfPages();
  for (let page = 1; page <= pageCount; page++) {
    pdf.setPage(page);
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(64, 64, 64);
    if (headerText) {
      pdf.setFontSize(HEADER_FONT_PT);
      pdf.text(
        toPdfText(resolvePagePlaceholders(headerText, page, pageCount)),
        MARGIN_MM,
        MARGIN_MM
      );
    }
    if (footerText) {
      pdf.setFontSize(FOOTER_FONT_PT);
      pdf.text(
        toPdfText(resolvePagePlaceholders(footerText, page, pageCount)),
        MARGIN_MM,
        pageHeightMm - MARGIN_MM
      );
    }
  }
};

/** Apply the legend's font (family + size). Shared by the measure pass
 *  (`resolveLegendLines`) and the draw pass (`drawLegend`) so the width the
 *  band is sized against always matches the width it's wrapped to when drawn. */
const setLegendFont = (pdf: import('jspdf').jsPDF): void => {
  pdf.setFont('helvetica', 'italic');
  pdf.setFontSize(LEGEND_FONT_PT);
};

/**
 * Wrap the how-to-read legend for `diagramType` to the usable page width using
 * the live jsPDF instance, so the band we reserve matches the text we draw
 * exactly (no estimate/draw drift). Returns `[]` when there's nothing to draw
 * — the toggle is off (`diagramType` is `null`) or it's a freeform diagram,
 * which has no fixed reading rule. Restores helvetica-normal afterwards.
 */
const resolveLegendLines = (
  pdf: import('jspdf').jsPDF,
  diagramType: DiagramType | null,
  usableWidthMm: number
): string[] => {
  if (!diagramType) return [];
  const legend = printLegendFor(diagramType);
  if (!legend) return [];
  setLegendFont(pdf);
  const lines = pdf.splitTextToSize(toPdfText(legend), usableWidthMm) as string[];
  pdf.setFont('helvetica', 'normal');
  return lines;
};

/**
 * Draw the wrapped legend lines in the band reserved just below the page
 * header (italic + #525252 gray, mirroring the browser-print `PrintLegend`).
 * No-op when there's nothing to draw. Restores helvetica-normal + black so the
 * diagram render that follows is unaffected.
 */
const drawLegend = (pdf: import('jspdf').jsPDF, legendLines: readonly string[]): void => {
  if (legendLines.length === 0) return;
  setLegendFont(pdf);
  pdf.setTextColor(82, 82, 82); // #525252 — matches PrintLegend on screen/print
  let y = HEADER_BAND_BOTTOM_MM + LEGEND_LINE_HEIGHT_MM;
  for (const line of legendLines) {
    pdf.text(line, MARGIN_MM, y);
    y += LEGEND_LINE_HEIGHT_MM;
  }
  pdf.setFont('helvetica', 'normal');
  pdf.setTextColor(0, 0, 0);
};

/**
 * Render the annotation appendix as one or more PDF pages.
 * Entities are listed in `annotationNumber` order (the same order the
 * Markdown annotation export uses, so they line up).
 *
 * Exported for direct test coverage: the pagination arithmetic here is exactly
 * where a long entry used to march off the bottom of the page invisibly. A fake
 * `pdf` recorder makes that assertable.
 */
export const renderAppendix = (
  pdf: import('jspdf').jsPDF,
  doc: TPDocument,
  geometry: {
    pageWidthMm: number;
    pageHeightMm: number;
  }
): void => {
  const items = structuralEntities(doc)
    .filter((e) => e.description && e.description.trim().length > 0)
    .sort((a, b) => a.annotationNumber - b.annotationNumber);
  if (items.length === 0) return;

  // Always begin a fresh page. A diagram page is always rendered before the
  // appendix, so the FIRST appendix page must add one too — otherwise the
  // appendix overlays the diagram's last page on a single-page diagram.
  pdf.addPage();
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(APPENDIX_TITLE_FONT_PT);
  pdf.text('Annotation appendix', MARGIN_MM, MARGIN_MM + HEADER_BAND_MM + 4);

  let cursorY = MARGIN_MM + HEADER_BAND_MM + 14;
  const usableWidthMm = geometry.pageWidthMm - MARGIN_MM * 2;
  const bottomCutoff = geometry.pageHeightMm - MARGIN_MM - FOOTER_BAND_MM;
  pdf.setFontSize(APPENDIX_BODY_FONT_PT);

  for (const entity of items) {
    // WRAPPED, like the body. A long title used to be drawn as a single
    // `pdf.text` call and was simply clipped at the right margin.
    pdf.setFont('helvetica', 'bold');
    const headerLines: string[] = pdf.splitTextToSize(
      toPdfText(`#${entity.annotationNumber} — ${entity.title || '(untitled)'}`),
      usableWidthMm
    );
    pdf.setFont('helvetica', 'normal');
    const bodyLines: string[] = pdf.splitTextToSize(
      toPdfText(entity.description ?? ''),
      usableWidthMm
    );
    const allLines = [
      ...headerLines.map((t) => ({ t, bold: true })),
      ...bodyLines.map((t) => ({ t, bold: false })),
    ];
    // Page-break PER LINE, not once per entity. The old check ran a single time
    // before drawing the whole block, so an entry taller than a page marched
    // off the bottom and the overflow was invisible in the output.
    for (const { t, bold } of allLines) {
      if (cursorY + APPENDIX_LINE_HEIGHT_MM > bottomCutoff) {
        pdf.addPage();
        cursorY = MARGIN_MM + HEADER_BAND_MM + 4;
      }
      pdf.setFont('helvetica', bold ? 'bold' : 'normal');
      pdf.text(t, MARGIN_MM, cursorY);
      cursorY += APPENDIX_LINE_HEIGHT_MM;
    }
    cursorY += 2;
  }
};

/**
 * Render the reasoning companion as one or more PDF pages — the cause→effect
 * read-out, one numbered sentence per link in topological order (the same
 * `buildReasoningSentences` the on-screen verbalisation + the Markdown export
 * use). Mirrors {@link renderAppendix}.
 */
const renderReasoning = (
  pdf: import('jspdf').jsPDF,
  sentences: readonly string[],
  geometry: { pageWidthMm: number; pageHeightMm: number }
): void => {
  if (sentences.length === 0) return;
  pdf.addPage();
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(APPENDIX_TITLE_FONT_PT);
  pdf.text('Reasoning', MARGIN_MM, MARGIN_MM + HEADER_BAND_MM + 4);

  let cursorY = MARGIN_MM + HEADER_BAND_MM + 14;
  const usableWidthMm = geometry.pageWidthMm - MARGIN_MM * 2;
  const bottomCutoff = geometry.pageHeightMm - MARGIN_MM - FOOTER_BAND_MM;
  pdf.setFontSize(APPENDIX_BODY_FONT_PT);

  sentences.forEach((sentence, i) => {
    const bodyLines: string[] = pdf.splitTextToSize(
      toPdfText(`${i + 1}. ${sentence}`),
      usableWidthMm
    );
    for (const line of bodyLines) {
      if (cursorY + APPENDIX_LINE_HEIGHT_MM > bottomCutoff) {
        pdf.addPage();
        cursorY = MARGIN_MM + HEADER_BAND_MM + 4;
      }
      pdf.text(line, MARGIN_MM, cursorY);
      cursorY += APPENDIX_LINE_HEIGHT_MM;
    }
    cursorY += 2;
  });
};

/**
 * Main entry point. Captures the live canvas, builds a multi-page PDF
 * with optional appendix + header/footer, triggers a download.
 *
 * Returns `false` when there's nothing to render (no nodes or the
 * canvas DOM isn't mounted yet); the caller can surface a toast.
 */
export const exportToVectorPdf = async (
  doc: TPDocument,
  nodes: Node[],
  options: PdfExportOptions = {}
): Promise<boolean> => {
  // Session 129 (#16) — yield once so React can paint the caller's "Saving…"
  // busy state before the capture and PNG encode take over the main thread.
  await yieldToPaint();
  const image = await captureCanvasImage(nodes, options.mode ?? 'standard', options.selectedIds);
  if (!image) return false;

  const pageSize = options.pageSize ?? 'a4';
  const orientation = options.orientation ?? 'portrait';
  const base = PAGE_DIMENSIONS_MM[pageSize];
  // Landscape simply swaps the page's width/height; every downstream
  // calculation reads `pageWidthMm` / `pageHeightMm`, so the pagination,
  // header/footer bands and vertical slicing all follow for free.
  const pageWidthMm = orientation === 'landscape' ? base.height : base.width;
  const pageHeightMm = orientation === 'landscape' ? base.width : base.height;
  const usableWidthMm = pageWidthMm - MARGIN_MM * 2;

  // jspdf is imported lazily to keep it off the critical path (Session 94 —
  // one shared `loadJsPdf`). Created before the page math so the legend can be
  // wrapped with the real `splitTextToSize` and its band reserved exactly.
  const jsPDF = await loadJsPdf();
  const pdf = new jsPDF({ orientation, unit: 'mm', format: pageSize, compress: true });

  // How-to-read legend band — reserved out of the drawable height on every
  // diagram page (parity with the browser-print `PrintLegend`). Empty when
  // the toggle is off or the diagram is freeform (no fixed reading rule).
  const legendLines = resolveLegendLines(
    pdf,
    options.includeLegend ? doc.diagramType : null,
    usableWidthMm
  );
  const legendBandMm = legendLines.length
    ? legendLines.length * LEGEND_LINE_HEIGHT_MM + LEGEND_GAP_MM
    : 0;

  const drawableTopMm = HEADER_BAND_BOTTOM_MM + legendBandMm;
  const drawableHeightMm =
    pageHeightMm - MARGIN_MM * 2 - HEADER_BAND_MM - FOOTER_BAND_MM - legendBandMm;
  renderDiagramPages(
    pdf,
    image,
    { pageWidthMm, drawableTopMm, drawableHeightMm },
    computePageCount(image.widthPx, image.heightPx, usableWidthMm, drawableHeightMm),
    legendLines
  );
  if (options.includeAppendix) renderAppendix(pdf, doc, { pageWidthMm, pageHeightMm });
  if (options.includeReasoning) {
    renderReasoning(pdf, buildReasoningSentences(doc), { pageWidthMm, pageHeightMm });
  }
  drawHeadersAndFooters(pdf, options.header ?? '', options.footer ?? '', pageHeightMm);
  triggerDownload(pdf.output('blob'), `${slug(doc.title)}.pdf`);
  return true;
};
