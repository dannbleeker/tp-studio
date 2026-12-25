import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSearchDimming } from '@/components/canvas/hooks/useSearchDimming';
import { EdgeInspector } from '@/components/inspector/EdgeInspector';
import { exportToDot } from '@/domain/dotExport';
import { nodeNamer } from '@/domain/exportIds';
import { createDocument, createEntity } from '@/domain/factory';
import { exportToMermaid } from '@/domain/mermaidExport';
import { importFromMermaid } from '@/domain/mermaidImport';
import { parseQuickCapture } from '@/domain/quickCapture';
import type { DiagramType, TPDocument } from '@/domain/types';
import { validate } from '@/domain/validators';
import { exportToVgl } from '@/domain/vglExport';
import { applyQuickCapture } from '@/services/quickCapture';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { seedConnectedPair, seedEntity } from '../helpers/seedDoc';

beforeEach(resetStoreForTest);
afterEach(() => {
  cleanup();
  resetStoreForTest();
});

const s = () => useDocumentStore.getState();
const kinds = () => Object.values(s().doc.edges).map((e) => e.kind);
const mismatches = (doc: TPDocument) =>
  validate(doc).filter((w) => w.ruleId === 'logic-type-mismatch');

describe('the logic of a new link follows the diagram', () => {
  it.each([
    ['goalTree', 'necessity'],
    ['ec', 'necessity'],
    ['prt', 'necessity'],
    ['crt', 'sufficiency'],
    ['frt', 'sufficiency'],
    ['tt', 'sufficiency'],
  ] as const)('%s links are %s', (type, kind) => {
    s().newDocument(type);
    const a = seedEntity('A');
    const b = seedEntity('B');
    expect(s().connect(a.id, b.id)?.kind).toBe(kind);
    expect(mismatches(s().doc)).toEqual([]);
  });

  it('keeps the kind through splice, co-cause and quick capture', () => {
    s().newDocument('goalTree');
    const a = seedEntity('A');
    const b = seedEntity('B');
    const edge = s().connect(a.id, b.id)!;
    s().spliceEdge(edge.id);
    const half = Object.values(s().doc.edges)[0]!;
    s().addCoCauseToEdge(half.id, seedEntity('C').id, 'and');
    applyQuickCapture(parseQuickCapture('Parent\n  Child'), null);
    expect(kinds().length).toBeGreaterThanOrEqual(4);
    expect(new Set(kinds())).toEqual(new Set(['necessity']));
    expect(mismatches(s().doc)).toEqual([]);
  });

  it('applies to a Mermaid import too', () => {
    const doc = importFromMermaid('graph BT\n  a["A"]\n  b["B"]\n  a --> b', 'goalTree');
    expect(Object.values(doc.edges).map((e) => e.kind)).toEqual(['necessity']);
  });

  it('lets an older link be corrected in the inspector', () => {
    const { edge } = seedConnectedPair();
    s().updateEdge(edge.id, { kind: 'necessity' });
    render(<EdgeInspector edgeId={edge.id} warnings={[]} />);
    expect((screen.getByLabelText('Edge kind') as HTMLSelectElement).value).toBe('necessity');
  });
});

describe('text exports keep look-alike ids apart', () => {
  const twoIds = (): TPDocument => {
    const base = createDocument('crt' as DiagramType);
    const make = (id: string, title: string, n: number) => ({
      ...createEntity({ type: 'effect', title, annotationNumber: n }),
      id: id as never,
    });
    return { ...base, entities: { 'a-b': make('a-b', 'One', 1), a_b: make('a_b', 'Two', 2) } };
  };

  it('hands out a suffix only on a clash', () => {
    const name = nodeNamer('n_', ['a-b', 'a_b', 'a_b_2', 'c']);
    expect(['a-b', 'a_b', 'a_b_2', 'c'].map(name)).toEqual([
      'n_a_b',
      'n_a_b_2',
      'n_a_b_2_2',
      'n_c',
    ]);
  });

  it.each([
    ['DOT', exportToDot, /^ {2}(n_\w+) \[label/gm],
    ['Mermaid', exportToMermaid, /^ {2}(n_\w+)\["/gm],
    ['VGL', exportToVgl, /^ {2}entity (e_\w+)/gm],
  ] as const)('%s', (_name, run, pattern) => {
    const names = [...run(twoIds()).matchAll(pattern)].map((m) => m[1]);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });
});

describe('search dimming', () => {
  const dimmed = () => {
    const doc = s().doc;
    const nodes = Object.keys(doc.entities).map((id) => ({ id })) as never;
    const { result } = renderHook(() => useSearchDimming(doc, nodes, []));
    return result.current.nodes.filter((n) => n.className?.includes('tp-dimmed')).map((n) => n.id);
  };

  it('highlights the card a matching comment is attached to', () => {
    const { a, b } = seedConnectedPair();
    s().addComment({ kind: 'entity', entityId: a.id }, 'zebra');
    useDocumentStore.setState({ searchOpen: true, searchQuery: 'zebra' });
    expect(dimmed()).toEqual([b.id]);
  });

  it('dims nothing when the only hit is not on the canvas', () => {
    seedConnectedPair();
    s().addComment({ kind: 'document' }, 'zebra');
    useDocumentStore.setState({ searchOpen: true, searchQuery: 'zebra' });
    expect(dimmed()).toEqual([]);
  });
});
