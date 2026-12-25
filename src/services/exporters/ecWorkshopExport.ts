import {
  ALL_EC_SLOTS,
  EC_SLOT_GUIDING_QUESTIONS,
  EC_SLOT_LABEL,
  type ECSlot,
} from '@/domain/ecGuiding';
import { entitiesOfBuiltin } from '@/domain/graph';
import { ACCENT } from '@/domain/tokens';
import type { Entity, TPDocument } from '@/domain/types';
import { loadJsPdf, toPdfText } from '@/services/exporters/pdfShared';
import { slug, triggerDownload } from '@/services/exporters/shared';
import { log } from '@/services/logger';

/**
 * Session 87 / EC PPT comparison item #5 — One-page workshop-handout EC export.
 *
 * The canonical BESTSELLER EC workshop PowerPoint is a 16:9 fixed-layout
 * sheet: title at top, numbered "READ EVERY ARROW" reading guide, 5
 * canonical boxes with 4 directional arrows + 1 mutex arrow, small
 * "Assumptions" placeholders fanned out from each arrow, an
 * "Injection(s)" box, and a guiding-questions reference table at the
 * bottom. The interactive React Flow canvas (and the vector-PDF export
 * built on top of it) faithfully renders the live diagram — but doesn't
 * produce that printable workshop sheet.
 *
 * This module generates that sheet directly via jspdf: A4 landscape,
 * fixed coordinates regardless of the live canvas zoom/pan state,
 * guiding-questions table baked into the page. The slot titles, the
 * D↔D′ mutex line, and any wired assumption count come from the
 * `TPDocument` — everything else is laid out at canonical positions
 * so the output matches the PPT template visually.
 *
 * Anti-scope:
 *   - Doesn't try to replicate the live canvas's drag positions —
 *     the slot positions on the sheet are fixed.
 *   - Doesn't render assumption *text* (only a slot box per arrow);
 *     listing assumptions would crowd the layout and the
 *     verbalisation + AssumptionWell already surface that content on
 *     screen.
 *   - Doesn't render injection text either — a single "Injection(s)"
 *     placeholder mirrors the PPT.
 *
 * If a future iteration needs assumption / injection text in the
 * handout, follow the appendix pattern in `pdfExport.ts` and add a
 * second page rather than crowding the canonical one-page layout.
 */

const PAGE_W_MM = 297; // A4 landscape
const PAGE_H_MM = 210;
const MARGIN_MM = 14;

const TITLE_FONT_PT = 16;
const READING_LABEL_FONT_PT = 9;
const SLOT_LABEL_FONT_PT = 8;
const SLOT_TITLE_FONT_PT = 10;
const ASSUMPTION_FONT_PT = 8;
const TABLE_HEADER_FONT_PT = 9;
const TABLE_BODY_FONT_PT = 9;

// Box geometry — mm coordinates on the A4 landscape page. Hand-tuned
// to roughly mirror the BESTSELLER PowerPoint's relative positioning
// while leaving room for the bottom guiding-questions table.
const BOX_W_MM = 60;
const BOX_H_MM = 22;
const ASSUMP_W_MM = 36;
const ASSUMP_H_MM = 14;

// Vertical bands, top to bottom: title + reading strip (to 32), upper assumption
// cards (35–47), the boxes (53–127), lower cards (133–147), question table
// (from 149). Nothing may stray into a neighbouring band.
const SLOT_BOX_POSITIONS: Record<ECSlot, { x: number; y: number }> = {
  a: { x: 32, y: 79 }, // Objective — left center
  b: { x: 130, y: 53 }, // Need B — top middle
  c: { x: 130, y: 105 }, // Need C — bottom middle
  d: { x: 222, y: 53 }, // Want D — top right
  dPrime: { x: 222, y: 105 }, // Want D′ — bottom right
};
const TOP_CARD_Y_MM = 35;
const BOTTOM_CARD_Y_MM = 133;
/** Title lines that fit a box below its slot label. */
const SLOT_TITLE_MAX_LINES = 3;

// Each assumption-placeholder card sits between an arrow's midpoint
// and an empty corner of the canvas, attached by a dashed leader line.
// Coordinates pre-resolved so the layout is deterministic.
type AssumptionAnchor = {
  edgeLabel: string;
  midX: number;
  midY: number;
  cardX: number;
  cardY: number;
};

const arrowMid = (s: ECSlot, t: ECSlot): { x: number; y: number } => {
  const src = SLOT_BOX_POSITIONS[s];
  const tgt = SLOT_BOX_POSITIONS[t];
  return {
    x: (src.x + BOX_W_MM / 2 + tgt.x + BOX_W_MM / 2) / 2,
    y: (src.y + BOX_H_MM / 2 + tgt.y + BOX_H_MM / 2) / 2,
  };
};

const guidingQuestionRowHeightMm = (): number => 7.5;

const headerLabel = (slot: ECSlot): string => toPdfText(EC_SLOT_LABEL[slot]);

/** Wrap to at most `maxLines`, marking a cut with an ellipsis. */
const clampLines = (
  pdf: import('jspdf').jsPDF,
  text: string,
  widthMm: number,
  maxLines: number
): string[] => {
  const lines: string[] = pdf.splitTextToSize(toPdfText(text), widthMm);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1] ?? '';
  while (last && pdf.getTextWidth(`${last}…`) > widthMm) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last}…`;
  return kept;
};

const slotEntities = (doc: TPDocument): Record<ECSlot, Entity | undefined> => {
  const map: Record<ECSlot, Entity | undefined> = {
    a: undefined,
    b: undefined,
    c: undefined,
    d: undefined,
    dPrime: undefined,
  };
  for (const entity of Object.values(doc.entities)) {
    if (entity.ecSlot && !map[entity.ecSlot]) map[entity.ecSlot] = entity;
  }
  return map;
};

/**
 * Build the EC workshop sheet PDF and trigger a download. Returns
 * `false` when the doc isn't an EC, when the lazy `jspdf` import
 * fails (e.g. offline + chunk not yet cached, Session 136 repro),
 * or when PDF construction throws for any other reason — the caller
 * surfaces a generic failure toast. Specific failures are logged so
 * the next reproducer in the field has a trail.
 */
export const exportECWorkshopSheet = async (doc: TPDocument): Promise<boolean> => {
  if (doc.diagramType !== 'ec') return false;
  try {
    return await buildAndDownloadECWorkshopSheet(doc);
  } catch (err) {
    // Session 136 — Dann reported "The EC PDF workshop export does
    // not work" without further detail. Possible root causes
    // include offline + uncached `jspdf` chunk (the runtime-cache
    // rule needs a prior online visit), jspdf throwing on
    // unexpected character ranges in titles, or an entity-shape
    // change that broke `slotEntities`. Catch + log so the next
    // repro shows up in console with a stack trace; return false
    // so the caller's "Workshop sheet export failed" toast fires
    // instead of an unhandled rejection bubbling to React.
    log.error('ec-workshop-export-failed', { error: String(err) });
    return false;
  }
};

const buildAndDownloadECWorkshopSheet = async (doc: TPDocument): Promise<boolean> => {
  const slots = slotEntities(doc);

  // Session 129 (#16) — yield once so the caller's "Exporting…" UI
  // state can paint before the main-thread body runs.
  await new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });

  // Lazy-load jspdf — keeps the eager path tiny (jspdf is ~115 KB gz).
  // Session 94 (Top-30 #4) — routed through `loadJsPdf` so the
  // dynamic-import sits in one shared module.
  const jsPDF = await loadJsPdf();
  const pdf = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  // ── Title strip ────────────────────────────────────────────────
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(TITLE_FONT_PT);
  pdf.setTextColor(20, 20, 20);
  // Leave the right-hand end of the strip to the subtitle.
  pdf.text(
    clampLines(pdf, doc.title || 'Untitled Evaporating Cloud', PAGE_W_MM - MARGIN_MM * 2 - 65, 1),
    MARGIN_MM,
    MARGIN_MM + 4
  );

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(READING_LABEL_FONT_PT);
  pdf.setTextColor(80, 80, 80);
  pdf.text('Evaporating Cloud — workshop sheet', PAGE_W_MM - MARGIN_MM, MARGIN_MM + 4, {
    align: 'right',
  });

  // ── Reading-instruction strip ──────────────────────────────────
  // Indigo-bordered band echoing the on-canvas ECReadingInstructions.
  const readingY = MARGIN_MM + 9;
  const readingH = 9;
  pdf.setDrawColor(199, 210, 254);
  pdf.setFillColor(238, 242, 255);
  pdf.roundedRect(MARGIN_MM, readingY, PAGE_W_MM - MARGIN_MM * 2, readingH, 2, 2, 'FD');
  pdf.setFontSize(READING_LABEL_FONT_PT);
  pdf.setTextColor(67, 56, 202);
  pdf.setFont('helvetica', 'bold');
  pdf.text('READ EVERY ARROW:', MARGIN_MM + 3, readingY + 6);
  pdf.setFont('helvetica', 'normal');
  pdf.setTextColor(55, 65, 81);
  const steps: { n: string; text: string }[] = [
    { n: '1', text: 'In order to…' },
    { n: '2', text: 'we must…' },
    { n: '3', text: 'because…' },
  ];
  let chipX = MARGIN_MM + 53;
  for (const step of steps) {
    pdf.setFillColor(ACCENT); // the app accent (jsPDF accepts a hex string)
    pdf.circle(chipX, readingY + 4.5, 2.2, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFont('helvetica', 'bold');
    pdf.text(step.n, chipX, readingY + 5.5, { align: 'center' });
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(55, 65, 81);
    pdf.text(step.text, chipX + 4, readingY + 6);
    chipX += pdf.getTextWidth(step.text) + 14;
  }

  // ── 5 EC boxes ─────────────────────────────────────────────────
  const drawSlotBox = (slot: ECSlot): void => {
    const pos = SLOT_BOX_POSITIONS[slot];
    const entity = slots[slot];
    const title = entity?.title?.trim() ?? '';
    pdf.setDrawColor(150, 150, 150);
    pdf.setFillColor(255, 255, 255);
    pdf.roundedRect(pos.x, pos.y, BOX_W_MM, BOX_H_MM, 2, 2, 'FD');
    // Left coloured stripe by slot kind: indigo for goal/A, amber for
    // needs (B/C), rose for wants (D/D′). Matches the on-canvas stripe
    // convention.
    const stripe =
      slot === 'a' ? [99, 102, 241] : slot === 'b' || slot === 'c' ? [217, 119, 6] : [225, 29, 72];
    pdf.setFillColor(stripe[0]!, stripe[1]!, stripe[2]!);
    pdf.rect(pos.x, pos.y, 1.5, BOX_H_MM, 'F');
    pdf.setFontSize(SLOT_LABEL_FONT_PT);
    pdf.setTextColor(100, 100, 100);
    pdf.setFont('helvetica', 'bold');
    pdf.text(headerLabel(slot).toUpperCase(), pos.x + 4, pos.y + 5);
    pdf.setFontSize(SLOT_TITLE_FONT_PT);
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(30, 30, 30);
    // Wrap the title to the box width.
    const wrapped = clampLines(pdf, title || '(untitled)', BOX_W_MM - 6, SLOT_TITLE_MAX_LINES);
    pdf.text(wrapped, pos.x + 4, pos.y + 11);
  };
  for (const slot of ALL_EC_SLOTS) drawSlotBox(slot);

  // ── 5 arrows ───────────────────────────────────────────────────
  const drawArrow = (
    from: ECSlot,
    to: ECSlot,
    opts?: { mutex?: boolean }
  ): { midX: number; midY: number } => {
    const src = SLOT_BOX_POSITIONS[from];
    const tgt = SLOT_BOX_POSITIONS[to];
    // Connect right-edge-midpoint of source → left-edge-midpoint of
    // target when the boxes are roughly side-by-side; for the D↔D′
    // mutex (vertically stacked) connect bottom→top.
    let sx = src.x;
    let sy = src.y + BOX_H_MM / 2;
    let tx = tgt.x + BOX_W_MM;
    let ty = tgt.y + BOX_H_MM / 2;
    if (opts?.mutex) {
      sx = src.x + BOX_W_MM / 2;
      sy = src.y + BOX_H_MM;
      tx = tgt.x + BOX_W_MM / 2;
      ty = tgt.y;
    } else {
      // EC arrows flow right → left (D supports B, B supports A).
      // The visual convention here: arrow head points at the TARGET,
      // so head is at the left edge of the source slot. But edges in
      // the EC schema read child → parent: D → B means D supports B,
      // so the arrowhead should point at B (which is left of D).
      sx = src.x;
      sy = src.y + BOX_H_MM / 2;
      tx = tgt.x + BOX_W_MM;
      ty = tgt.y + BOX_H_MM / 2;
    }
    pdf.setDrawColor(opts?.mutex ? 220 : 90, opts?.mutex ? 38 : 90, opts?.mutex ? 38 : 90);
    pdf.setLineWidth(opts?.mutex ? 0.6 : 0.4);
    pdf.line(sx, sy, tx, ty);
    // Arrowhead — only on directional arrows (not mutex).
    if (!opts?.mutex) {
      const dx = tx - sx;
      const dy = ty - sy;
      const len = Math.hypot(dx, dy);
      if (len > 0) {
        const ux = dx / len;
        const uy = dy / len;
        const headLen = 2.8;
        const headWidth = 1.6;
        const px = -uy;
        const py = ux;
        const baseX = tx - ux * headLen;
        const baseY = ty - uy * headLen;
        pdf.setFillColor(90, 90, 90);
        pdf.triangle(
          tx,
          ty,
          baseX + px * headWidth,
          baseY + py * headWidth,
          baseX - px * headWidth,
          baseY - py * headWidth,
          'F'
        );
      }
    }
    return { midX: (sx + tx) / 2, midY: (sy + ty) / 2 };
  };

  drawArrow('d', 'b');
  drawArrow('dPrime', 'c');
  drawArrow('b', 'a');
  drawArrow('c', 'a');
  drawArrow('d', 'dPrime', { mutex: true });

  // Lightning bolt beside the mutex arrow, matching the on-canvas ⚡. Drawn as a
  // shape: the built-in fonts have no such glyph.
  {
    const mutexMid = arrowMid('d', 'dPrime');
    pdf.setFillColor(220, 38, 38);
    pdf.lines(
      [
        [-3, 4.5],
        [1.8, 0],
        [-1.6, 4],
        [4.2, -5.4],
        [-1.9, 0],
        [1.8, -3.1],
      ],
      mutexMid.x - 5,
      mutexMid.y - 4,
      [1, 1],
      'F',
      true
    );
  }

  // ── Assumption placeholders ────────────────────────────────────
  // Four cards on the four directional arrows. Each sits offset from
  // the arrow midpoint, with a dashed leader line back to the arrow.
  const anchors: AssumptionAnchor[] = [
    { edgeLabel: 'D → B', midX: 0, midY: 0, cardX: 188, cardY: TOP_CARD_Y_MM },
    { edgeLabel: 'D′ → C', midX: 0, midY: 0, cardX: 188, cardY: BOTTOM_CARD_Y_MM },
    { edgeLabel: 'B → A', midX: 0, midY: 0, cardX: 93, cardY: TOP_CARD_Y_MM },
    { edgeLabel: 'C → A', midX: 0, midY: 0, cardX: 93, cardY: BOTTOM_CARD_Y_MM },
  ];
  const midDB = arrowMid('d', 'b');
  const midDPC = arrowMid('dPrime', 'c');
  const midBA = arrowMid('b', 'a');
  const midCA = arrowMid('c', 'a');
  anchors[0]!.midX = midDB.x;
  anchors[0]!.midY = midDB.y;
  anchors[1]!.midX = midDPC.x;
  anchors[1]!.midY = midDPC.y;
  anchors[2]!.midX = midBA.x;
  anchors[2]!.midY = midBA.y;
  anchors[3]!.midX = midCA.x;
  anchors[3]!.midY = midCA.y;

  for (const a of anchors) {
    // Dashed leader.
    pdf.setLineDashPattern([1.2, 1.2], 0);
    pdf.setDrawColor(150, 150, 150);
    pdf.setLineWidth(0.25);
    pdf.line(a.midX, a.midY, a.cardX + ASSUMP_W_MM / 2, a.cardY + ASSUMP_H_MM / 2);
    pdf.setLineDashPattern([], 0);
    // Card body.
    pdf.setDrawColor(170, 170, 170);
    pdf.setFillColor(250, 250, 250);
    pdf.roundedRect(a.cardX, a.cardY, ASSUMP_W_MM, ASSUMP_H_MM, 1.5, 1.5, 'FD');
    pdf.setFontSize(ASSUMPTION_FONT_PT);
    pdf.setFont('helvetica', 'bold');
    pdf.setTextColor(60, 60, 60);
    pdf.text('Assumptions', a.cardX + 2, a.cardY + 4);
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(140, 140, 140);
    pdf.text(toPdfText(a.edgeLabel), a.cardX + 2, a.cardY + 9);
  }

  // ── Injection(s) box ──────────────────────────────────────────
  const injX = PAGE_W_MM - MARGIN_MM - 40;
  const injY = TOP_CARD_Y_MM;
  pdf.setDrawColor(190, 190, 190);
  pdf.setFillColor(255, 255, 255);
  pdf.roundedRect(injX, injY, 40, 12, 1.5, 1.5, 'FD');
  pdf.setFontSize(ASSUMPTION_FONT_PT);
  pdf.setFont('helvetica', 'bold');
  pdf.setTextColor(60, 60, 60);
  pdf.text('Injection(s)', injX + 2, injY + 5);
  pdf.setFont('helvetica', 'normal');
  pdf.setTextColor(140, 140, 140);
  pdf.text(`${entitiesOfBuiltin(doc, 'injection').length} wired`, injX + 2, injY + 10);

  // ── Guiding-questions table (bottom) ───────────────────────────
  const tableX = MARGIN_MM;
  const tableY = PAGE_H_MM - MARGIN_MM - guidingQuestionRowHeightMm() * 6 - 2;
  const tableW = PAGE_W_MM - MARGIN_MM * 2;
  const rowH = guidingQuestionRowHeightMm();
  // As wide as the longest slot label, so it never runs into the question.
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(TABLE_BODY_FONT_PT);
  const slotColW = Math.max(...ALL_EC_SLOTS.map((s) => pdf.getTextWidth(headerLabel(s)))) + 7;

  // Header row.
  pdf.setDrawColor(180, 180, 180);
  pdf.setFillColor(243, 244, 246);
  pdf.rect(tableX, tableY, tableW, rowH, 'FD');
  pdf.setFontSize(TABLE_HEADER_FONT_PT);
  pdf.setFont('helvetica', 'bold');
  pdf.setTextColor(30, 30, 30);
  pdf.text('Box', tableX + 3, tableY + 5);
  pdf.text('Guiding question', tableX + slotColW + 3, tableY + 5);

  // Body rows in PPT order (D → D′ → C → B → A; bottom-up
  // elicitation matches the PowerPoint's reading flow).
  const tableSlotOrder: ECSlot[] = ['d', 'dPrime', 'c', 'b', 'a'];
  let rowY = tableY + rowH;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(TABLE_BODY_FONT_PT);
  for (const slot of tableSlotOrder) {
    pdf.setDrawColor(220, 220, 220);
    pdf.rect(tableX, rowY, tableW, rowH, 'D');
    pdf.setFont('helvetica', 'bold');
    pdf.setTextColor(60, 60, 60);
    pdf.text(headerLabel(slot), tableX + 3, rowY + 5);
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(30, 30, 30);
    pdf.text(toPdfText(EC_SLOT_GUIDING_QUESTIONS[slot]), tableX + slotColW + 3, rowY + 5);
    rowY += rowH;
  }

  // ── Save ───────────────────────────────────────────────────────
  const blob = pdf.output('blob');
  triggerDownload(blob, `${slug(doc.title || 'evaporating-cloud')}-workshop.pdf`);
  return true;
};
