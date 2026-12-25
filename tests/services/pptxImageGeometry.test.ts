// @vitest-environment jsdom
import { createRequire } from 'node:module';
import type { Node } from '@xyflow/react';
import { describe, expect, it, vi } from 'vitest';
import { exportPPTX } from '@/services/exporters/pptxExport';
import { makeDoc, makeEntity } from '../domain/helpers';

/**
 * Unmocked pptxgenjs, asserted on the slide XML: how it reads `w`/`h` beside
 * `sizing` is library behaviour, and guessing it stretched every diagram.
 */

const capture = vi.hoisted(() => ({ png: '', deck: null as Promise<unknown> | null }));
vi.mock('@/services/exporters/image', () => ({
  capturePngDataUrl: () => Promise.resolve(capture.png),
}));
vi.mock('pptxgenjs', async (importOriginal) => {
  const Real = (await importOriginal<typeof import('pptxgenjs')>()).default;
  return {
    default: function Recording() {
      const pptx = new Real();
      pptx.writeFile = () => {
        capture.deck = pptx.write({ outputType: 'uint8array' });
        return Promise.resolve('');
      };
      return pptx;
    },
  };
});

// jszip is pptxgenjs's own dependency; resolve it from there.
const require = createRequire(import.meta.url);
const JSZip = createRequire(require.resolve('pptxgenjs'))('jszip') as {
  loadAsync: (data: unknown) => Promise<{
    file: (path: RegExp) => Array<{ async: (type: 'string') => Promise<string> }>;
  }>;
};

/** Only the IHDR is read for sizing. */
const png = (w: number, h: number): string => {
  const be = (n: number): string =>
    String.fromCharCode((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  return `data:image/png;base64,${btoa(`\x89PNG\r\n\x1a\n${be(13)}IHDR${be(w)}${be(h)}\x08\x06\0\0\0`)}`;
};

const EMU = 914400;
const BOX_W = 12.13;
const BOX_H = 5.4;

/** The placed picture's crop fractions + on-slide size, per diagram slide. */
const picturesFor = async (w: number, h: number) => {
  capture.png = png(w, h);
  await exportPPTX(makeDoc([makeEntity({ title: 'A' })], []), [] as Node[], 'auto');
  const zip = await JSZip.loadAsync(await capture.deck);
  const xml = await Promise.all(
    zip.file(/ppt\/slides\/slide\d+\.xml$/).map((f) => f.async('string'))
  );
  return xml
    .filter((x) => x.includes('<p:pic>'))
    .map((x) => {
      const pic = x.slice(x.indexOf('<p:pic>'), x.indexOf('</p:pic>'));
      const crop = /<a:srcRect l="(-?\d+)" r="(-?\d+)" t="(-?\d+)" b="(-?\d+)"\/>/.exec(pic);
      const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(pic);
      const [l, r, t, b] = (crop ?? []).slice(1).map((n) => Number(n) / 1e5) as [
        number,
        number,
        number,
        number,
      ];
      return { l, r, t, b, cx: Number(ext?.[1]), cy: Number(ext?.[2]) };
    });
};

/** Source aspect of what is shown vs the box it is shown in (1 = undistorted). */
const distortion = (w: number, h: number, p: Awaited<ReturnType<typeof picturesFor>>[number]) =>
  (h * (1 - p.t - p.b)) / (w * (1 - p.l - p.r)) / (p.cy / p.cx);

describe('PPTX diagram picture geometry', () => {
  it('letterboxes a wide diagram without stretching it', async () => {
    const [pic, ...rest] = await picturesFor(3000, 500);
    expect(rest).toHaveLength(0);
    expect(distortion(3000, 500, pic!)).toBeCloseTo(1, 2);
    expect(pic!.cx).toBe(Math.round(BOX_W * EMU));
  });

  it('tiles a tall diagram into contiguous, undistorted bands', async () => {
    // Tall enough that its full-width height passes 100 in.
    const pics = await picturesFor(400, 4000);
    expect(pics).toHaveLength(Math.ceil((BOX_W * 10) / BOX_H));
    let shown = 0;
    for (const p of pics) {
      expect(distortion(400, 4000, p)).toBeCloseTo(1, 1);
      expect(p.t).toBeCloseTo(shown, 3);
      shown = 1 - p.b;
    }
    expect(shown).toBeCloseTo(1, 3);
  });
});
