import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnyTPNode, TPEdge } from '@/components/canvas/edges/flow-types';
import { useSearchDimming } from '@/components/canvas/hooks/useSearchDimming';
import { formatRelativeTime } from '@/components/history/formatTime';
import { isDirtySinceSave } from '@/domain/linkedFileStaleness';
import { importFromMermaid } from '@/domain/mermaidImport';
import { PATTERNS } from '@/domain/patterns';
import { validate } from '@/domain/validators';
import { applyCsvRows, parseEntitiesCsv } from '@/services/exporters/csvImport';
import { applyWhiteboardPaste } from '@/services/exporters/whiteboardImport';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import { seedConnectedPair, seedEntity } from '../helpers/seedDoc';

beforeEach(resetStoreForTest);
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetStoreForTest();
});

const s = () => useDocumentStore.getState();

describe('relative time', () => {
  it.each([-1e20, Number.NaN, 8.64e15 * -2])('never throws on %s', (ms) => {
    expect(formatRelativeTime(ms)).toBe('unknown date');
  });
});

describe('bulk imports are one undo step', () => {
  it('a long whiteboard paste undoes completely and keeps earlier history', () => {
    const before = seedEntity('Before');
    const lines = Array.from({ length: 150 }, (_, i) => `Line ${i}`);
    expect(applyWhiteboardPaste(lines, 'effect')).toBe(150);
    const numbers = Object.values(s().doc.entities).map((e) => e.annotationNumber);
    expect(new Set(numbers).size).toBe(151);
    s().undo();
    expect(Object.keys(s().doc.entities)).toEqual([before.id]);
    s().undo();
    expect(Object.keys(s().doc.entities)).toEqual([]);
  });

  it('a CSV with descriptions and parents does too, and skips a self-parent', () => {
    const rows = Array.from(
      { length: 120 },
      (_, i) => `T${i},effect,note ${i},T${Math.max(0, i - 1)}`
    );
    const parsed = parseEntitiesCsv(['title,type,description,parent_title', ...rows].join('\n'));
    if (!parsed.ok) throw new Error('parse failed');
    expect(applyCsvRows(parsed.rows)).toEqual({ entities: 120, edges: 119, ambiguousParents: 0 });
    expect(Object.values(s().doc.entities)[5]?.description).toBe('note 5');
    s().undo();
    expect(Object.keys(s().doc.entities)).toEqual([]);
    expect(Object.keys(s().doc.edges)).toEqual([]);
  });
});

describe('Mermaid edge labels', () => {
  it('reads padded, quoted and plain labels', () => {
    const label = (text: string) =>
      Object.values(importFromMermaid(`graph BT\n  a[A]\n  b[B]\n  a -->|${text}| b`).edges)[0]
        ?.label;
    expect(label(' "x | y" ')).toBe('x | y');
    expect(label('  plain  ')).toBe('plain');
  });

  it('stays fast on a line of spaces', () => {
    const started = performance.now();
    importFromMermaid(`graph BT\n  a[A]\n  a -->|${' '.repeat(100_000)}x`);
    // Quadratic matching took over 5 s here.
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('freeform board', () => {
  it('does not call the cards of an unlinked board disconnected', () => {
    const pattern = PATTERNS.find((p) => p.id === 'freeform-buffered-todo');
    expect(pattern).toBeDefined();
    expect(validate(pattern!.build())).toEqual([]);
  });
});

describe('search dimming', () => {
  it('keeps the arrow lit when its assumption, or a comment on it, matches', () => {
    const { edge } = seedConnectedPair('One', 'Two');
    const assumption = s().addAssumptionToEdge(edge.id, 'zebra crossing');
    expect(assumption).toBeTruthy();
    s().addComment({ kind: 'assumption', assumptionId: assumption!.id }, 'giraffe');
    const edges = [{ id: edge.id, source: edge.sourceId, target: edge.targetId }] as TPEdge[];
    const nodes = [edge.sourceId, edge.targetId].map((id) => ({ id }) as unknown as AnyTPNode);
    for (const searchQuery of ['zebra', 'giraffe']) {
      useDocumentStore.setState({ searchOpen: true, searchQuery });
      const { result } = renderHook(() => useSearchDimming(s().doc, nodes, edges));
      expect(result.current.edges[0]?.className ?? '').not.toContain('tp-dimmed');
      expect(result.current.nodes[0]?.className).toContain('tp-dimmed');
    }
  });
});

describe('linked file status after undo', () => {
  it('sees the undone document as different from the saved one, and redo as the same', () => {
    vi.useFakeTimers();
    seedEntity('Kept');
    vi.setSystemTime(Date.now() + 1000);
    seedEntity('Undone');
    const savedAt = currentDoc(s()).updatedAt;
    expect(isDirtySinceSave(currentDoc(s()).updatedAt, savedAt)).toBe(false);
    s().undo();
    expect(isDirtySinceSave(currentDoc(s()).updatedAt, savedAt)).toBe(true);
    s().redo();
    expect(isDirtySinceSave(currentDoc(s()).updatedAt, savedAt)).toBe(false);
  });
});
