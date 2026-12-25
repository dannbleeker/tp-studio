import { describe, expect, it } from 'vitest';
import { withoutControlChars } from '@/domain/controlChars';
import { exportToFlyingLogic, importFromFlyingLogic } from '@/domain/flyingLogic';
import { exportToMermaid } from '@/domain/mermaidExport';
import { importFromMermaid } from '@/domain/mermaidImport';
import { exportToJSON, importFromJSON } from '@/domain/persistence';
import { redactDocument } from '@/domain/redact';
import { spawnFRTFromCrt } from '@/domain/spawnFRT';
import type { TPDocument } from '@/domain/types';
import { exportToCsv } from '@/services/exporters/csvExport';
import { parseEntitiesCsv } from '@/services/exporters/csvImport';
import { hasUnprintablePdfChars } from '@/services/exporters/pdfShared';
import { makeDoc, makeEntity } from './helpers';

const titles = (doc: TPDocument) => Object.values(doc.entities).map((e) => e.title);

describe('withoutControlChars', () => {
  it('returns the same reference when there is nothing to clean', () => {
    const doc = makeDoc([makeEntity({ title: 'a\tb\nc' })], []);
    expect(withoutControlChars(doc)).toBe(doc);
  });

  it('cleans an imported document', () => {
    const doc = makeDoc([makeEntity({ title: 'a\u000Bb\u0000' })], []);
    expect(titles(importFromJSON(exportToJSON(doc)))).toEqual(['a\nb']);
  });
});

describe('redacted export', () => {
  it("drops a custom class's label and hint", () => {
    const doc: TPDocument = {
      ...makeDoc([], []),
      customEntityClasses: {
        secret: { id: 'secret', label: 'Project X', hint: 'about the merger', color: '#112233' },
      },
    };
    expect(redactDocument(doc).customEntityClasses).toEqual({
      secret: { id: 'secret', label: 'Class 1', color: '#112233' },
    });
  });
});

describe('round trips', () => {
  it('Mermaid keeps entity-like text', () => {
    const title = 'a &[ b &] c &quot; d';
    const { doc } = {
      doc: importFromMermaid(exportToMermaid(makeDoc([makeEntity({ title })], []))),
    };
    expect(titles(doc)).toEqual([title]);
  });

  it('CSV keeps untitled cards and a leading quote before a formula sign', () => {
    const doc = makeDoc(
      [makeEntity({ title: '' }), makeEntity({ title: "'=A1" }), makeEntity({ title: '=A1' })],
      []
    );
    const parsed = parseEntitiesCsv(exportToCsv(doc));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    expect(parsed.rows.map((r) => r.title)).toEqual(['', "'=A1", '=A1']);
  });

  it('Flying Logic mints a fresh id for a reserved or repeated one', () => {
    const doc = makeDoc([makeEntity({ title: 'A' }), makeEntity({ title: 'B' })], []);
    const [a, b] = Object.keys(doc.entities) as [string, string];
    const xml = exportToFlyingLogic(doc);
    const repeated = importFromFlyingLogic(xml.replaceAll(b, a));
    expect(titles(repeated).sort()).toEqual(['A', 'B']);
    const reserved = importFromFlyingLogic(xml.replaceAll(a, 'constructor'));
    expect(titles(importFromJSON(exportToJSON(reserved))).sort()).toEqual(['A', 'B']);
  });
});

describe('custom classes that behave as a built-in', () => {
  it('are carried by a spawned diagram', () => {
    const doc: TPDocument = {
      ...makeDoc([makeEntity({ title: 'Pain', type: 'pain' as never })], []),
      customEntityClasses: { pain: { id: 'pain', label: 'Pain', color: '', supersetOf: 'ude' } },
    };
    const withoutClass = spawnFRTFromCrt({ ...doc, customEntityClasses: {} });
    expect(Object.keys(spawnFRTFromCrt(doc).entities).length).toBeGreaterThan(
      Object.keys(withoutClass.entities).length
    );
  });
});

describe('hasUnprintablePdfChars', () => {
  it('ignores a decomposed accent and invisible format characters', () => {
    expect(hasUnprintablePdfChars('cafe\u0301 a\u200Bb')).toBe(false);
    expect(hasUnprintablePdfChars('日本')).toBe(true);
  });
});
