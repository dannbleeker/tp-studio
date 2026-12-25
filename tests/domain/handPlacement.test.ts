import { describe, expect, it } from 'vitest';
import { createDocument, createEntity } from '@/domain/factory';
import { allowsHandPlacement, applyHandPlacement } from '@/domain/handPlacement';
import type { TPDocument } from '@/domain/types';

const size = () => ({ width: 220, height: 72 });
type P = { x: number; y: number };

/** A Freeform document with one card per entry; `placed` ones carry a position. */
const board = (cards: Record<string, P | null>): TPDocument => {
  const doc = createDocument('freeform');
  const entities: TPDocument['entities'] = {};
  Object.entries(cards).forEach(([id, position], i) => {
    const e = createEntity({ type: 'effect', title: id, annotationNumber: i + 1 });
    entities[id] = { ...e, id: id as typeof e.id, ...(position ? { position } : {}) };
  });
  return { ...doc, entities };
};

describe('allowsHandPlacement', () => {
  it('is Freeform in the flow view, and nothing else', () => {
    expect(allowsHandPlacement('freeform', 'flow')).toBe(true);
    expect(allowsHandPlacement('freeform', 'radial')).toBe(false);
    for (const type of ['crt', 'frt', 'prt', 'tt', 'ec', 'st', 'goalTree', 'nbr', 'id'] as const) {
      expect(allowsHandPlacement(type, 'flow')).toBe(false);
    }
  });
});

describe('applyHandPlacement', () => {
  const auto = { a: { x: 0, y: 0 }, b: { x: 252, y: 0 }, c: { x: 504, y: 0 } };

  it('returns the automatic layout itself when nothing is placed', () => {
    expect(applyHandPlacement(board({ a: null, b: null, c: null }), auto, size)).toBe(auto);
  });

  it('moves the placed card and leaves the others still', () => {
    const doc = board({ a: { x: 900, y: 400 }, b: null, c: null });
    expect(applyHandPlacement(doc, auto, size)).toEqual({ ...auto, a: { x: 900, y: 400 } });
  });

  it('moves an automatic card out from under a placed one, the shortest way', () => {
    const doc = board({ a: { x: 520, y: 20 }, b: null, c: null });
    const out = applyHandPlacement(doc, auto, size);
    expect(out.a).toEqual({ x: 520, y: 20 });
    expect(out.b).toEqual(auto.b);
    // Up is shorter than a whole card width sideways.
    expect(out.c).toEqual({ x: 504, y: 20 - 72 - 16 });
  });

  it('leaves a card alone that is only close by', () => {
    const doc = board({ a: { x: 504, y: 73 }, b: null, c: null });
    expect(applyHandPlacement(doc, auto, size).c).toEqual(auto.c);
  });

  it('never leaves an automatic card overlapping anything', () => {
    const cards: Record<string, P | null> = {};
    const grid: Record<string, P> = {};
    for (let i = 0; i < 30; i++) {
      grid[`n${i}`] = { x: (i % 6) * 252, y: Math.floor(i / 6) * 152 };
      cards[`n${i}`] = i % 3 === 0 ? { x: (i * 137) % 1300, y: (i * 89) % 600 } : null;
    }
    const out = applyHandPlacement(board(cards), grid, size);
    const ids = Object.keys(grid);
    for (const id of ids.filter((k) => !cards[k])) {
      for (const other of ids) {
        if (other === id) continue;
        const a = out[id]!;
        const b = out[other]!;
        const apart = Math.abs(a.x - b.x) >= 220 || Math.abs(a.y - b.y) >= 72;
        expect(apart, `${id} on ${other}`).toBe(true);
      }
    }
  });

  // Took over five seconds when every card was tested against every other one.
  it("stays quick with thousands of cards in each other's way", () => {
    const cards: Record<string, P | null> = {};
    const grid: Record<string, P> = {};
    for (let i = 0; i < 5000; i++) {
      grid[`n${i}`] = { x: (i % 70) * 252, y: Math.floor(i / 70) * 152 };
      cards[`n${i}`] =
        i % 2 === 0 ? { x: ((i + 1) % 70) * 252 + 5, y: Math.floor((i + 1) / 70) * 152 + 5 } : null;
    }
    const doc = board(cards);
    const start = performance.now();
    const out = applyHandPlacement(doc, grid, size);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(Object.keys(out)).toHaveLength(5000);
  });

  // A file from someone else can hold any finite number. Rounding once made the
  // "push clear, test again" loop spin for ever on these.
  it.each([
    [0.3, 0],
    [0, -1999.7],
    [1e17, 1e17],
    [1e308, -1e308],
    [-0.1, 0.7],
  ])('ends and stays finite with a card placed at (%d, %d)', (x, y) => {
    const doc = board({ a: { x, y }, b: null, c: null });
    const at = { a: { x: 0, y: 0 }, b: { x, y }, c: { x: 0.1 + x, y } };
    for (const p of Object.values(applyHandPlacement(doc, at, size))) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    }
  });

  it('lets two placed cards overlap: the user put them there', () => {
    const doc = board({ a: { x: 900, y: 0 }, b: { x: 910, y: 10 }, c: null });
    const out = applyHandPlacement(doc, auto, size);
    expect([out.a, out.b]).toEqual([
      { x: 900, y: 0 },
      { x: 910, y: 10 },
    ]);
  });

  it('ignores a placed card that is hidden', () => {
    const doc = board({ hidden: { x: 0, y: 0 }, a: null, b: null, c: null });
    expect(applyHandPlacement(doc, auto, size)).toBe(auto);
  });
});
