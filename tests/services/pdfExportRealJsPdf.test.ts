// @vitest-environment jsdom
import type { Node } from '@xyflow/react';
import { describe, expect, it, vi } from 'vitest';
import { exportToVectorPdf } from '@/services/exporters/pdfExport';
import { makeDoc, makeEntity } from '../domain/helpers';

/**
 * Unmocked jsPDF: a recording fake can't tell whether anything lands in the
 * file, which is how "Save as PDF" shipped with no diagram.
 */

// A 1×1 PNG stands in for the canvas snapshot — jsdom can't rasterise.
vi.mock('html-to-image', () => ({
  toPng: () =>
    Promise.resolve(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    ),
}));

const saved: Blob[] = [];
vi.mock('@/services/exporters/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/exporters/shared')>()),
  triggerDownload: (blob: Blob) => saved.push(blob),
}));

const nodes = [
  { id: 'a', position: { x: 0, y: 0 }, width: 100, height: 50, data: {} },
] as unknown as Node[];

describe('exportToVectorPdf with the real jsPDF', () => {
  it('writes the diagram into the PDF as an image', async () => {
    document.body.innerHTML = '<div class="react-flow__viewport"></div>';
    const doc = makeDoc([makeEntity({ title: 'A' })], []);

    expect(await exportToVectorPdf(doc, nodes)).toBe(true);

    const bytes = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsBinaryString(saved[0] as Blob);
    });
    expect(bytes).toContain('/Subtype /Image');
  });
});
