import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildExampleCRT } from '@/domain/examples/crt';
import { buildExampleEC } from '@/domain/examples/ec';
import { exportECWorkshopSheet } from '@/services/exporters/ecWorkshopExport';
import { toPdfText } from '@/services/exporters/pdfShared';

/**
 * Session 87 / EC PPT comparison item #5 — workshop-handout export.
 *
 * The export builds a fixed-layout one-page EC sheet via jspdf and
 * triggers a download. These tests verify the gate-by-diagram-type,
 * the happy-path completes without throwing, and the produced blob
 * is a real (non-empty) PDF byte stream.
 *
 * Doesn't test pixel-level layout — that's a visual artifact best
 * verified by opening the PDF. The structural tests pin the shape
 * of the function so regressions in the gating / blob generation are
 * caught even when the visual layout isn't.
 */

// Stub the DOM download trigger: jspdf produces a real Blob and the
// `triggerDownload` helper would attempt a real browser-level
// download. In jsdom we just want to know the blob came out non-empty.
let lastBlob: Blob | null = null;
let lastFilename: string | null = null;
vi.mock('@/services/exporters/shared', async () => {
  const actual = await vi.importActual<typeof import('@/services/exporters/shared')>(
    '@/services/exporters/shared'
  );
  return {
    ...actual,
    triggerDownload: (blob: Blob, filename: string) => {
      lastBlob = blob;
      lastFilename = filename;
    },
  };
});

// The real jsPDF, with its text + card calls recorded on the way through.
const drawn = vi.hoisted(() => ({
  texts: [] as string[],
  cards: [] as Array<{ x: number; y: number; w: number; h: number }>,
}));
vi.mock('@/services/exporters/pdfShared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/exporters/pdfShared')>();
  const { jsPDF } = await import('jspdf');
  function Recording(opts: ConstructorParameters<typeof jsPDF>[0]) {
    const pdf = new jsPDF(opts);
    const text = pdf.text.bind(pdf);
    const roundedRect = pdf.roundedRect.bind(pdf);
    pdf.text = ((t: string | string[], ...rest: [number, number]) => {
      drawn.texts.push(...[t].flat());
      return text(t, ...rest);
    }) as typeof pdf.text;
    pdf.roundedRect = (x, y, w, h, rx, ry, style) => {
      drawn.cards.push({ x, y, w, h });
      return roundedRect(x, y, w, h, rx, ry, style);
    };
    return pdf;
  }
  return { ...actual, loadJsPdf: () => Promise.resolve(Recording) };
});

afterEach(() => {
  drawn.texts.length = 0;
  drawn.cards.length = 0;
  lastBlob = null;
  lastFilename = null;
});

describe('exportECWorkshopSheet', () => {
  it('returns false and produces no blob for non-EC docs', async () => {
    const crt = buildExampleCRT();
    const ok = await exportECWorkshopSheet(crt);
    expect(ok).toBe(false);
    expect(lastBlob).toBeNull();
  });

  it('produces a non-empty PDF blob for an EC doc and saves it with a .pdf name', async () => {
    const ec = buildExampleEC();
    const ok = await exportECWorkshopSheet(ec);
    expect(ok).toBe(true);
    expect(lastBlob).not.toBeNull();
    // jspdf-generated blobs are application/pdf; the byte stream
    // starts with the PDF magic header "%PDF-".
    expect(lastBlob?.type).toMatch(/pdf/);
    expect(lastBlob?.size ?? 0).toBeGreaterThan(500);
    expect(lastFilename).toMatch(/\.pdf$/);
    expect(lastFilename).toMatch(/-workshop\.pdf$/);
  });

  it('draws only characters the built-in fonts can encode', async () => {
    const ec = buildExampleEC();
    ec.title = 'Ændring → D′ ⚡';

    await exportECWorkshopSheet(ec);

    expect(drawn.texts).toContain("Ændring -> D' ?");
    expect(drawn.texts.filter((t) => toPdfText(t) !== t)).toEqual([]);
  });

  it('keeps the strip, boxes, assumption cards and injection box clear of each other', async () => {
    await exportECWorkshopSheet(buildExampleEC());

    // 1 reading strip + 5 slot boxes + 4 assumption cards + injections.
    expect(drawn.cards).toHaveLength(11);
    const overlapping = drawn.cards.flatMap((a, i) =>
      drawn.cards
        .slice(i + 1)
        .filter((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)
        .map((b) => [a, b])
    );
    expect(overlapping).toEqual([]);
    // The guiding-question table starts at 149 mm.
    expect(Math.max(...drawn.cards.map((c) => c.y + c.h))).toBeLessThan(149);
  });
});
