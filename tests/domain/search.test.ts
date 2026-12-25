import { beforeEach, describe, expect, it } from 'vitest';
import { findMatches } from '@/domain/search';
import type { Group, GroupId } from '@/domain/types';
import { makeDoc, makeEntity, resetIds } from './helpers';

beforeEach(resetIds);

describe('findMatches', () => {
  it('returns an empty list for an empty query', () => {
    const a = makeEntity({ title: 'Alpha' });
    const doc = makeDoc([a], []);
    expect(findMatches(doc, '')).toEqual([]);
  });

  it('matches entity titles case-insensitively by default', () => {
    const a = makeEntity({ title: 'Order entry is manual' });
    const b = makeEntity({ title: 'Warehouse is understaffed' });
    const doc = makeDoc([a, b], []);
    const matches = findMatches(doc, 'WAREHOUSE');
    expect(matches).toHaveLength(1);
    expect(matches[0]!.id).toBe(b.id);
    expect(matches[0]!.field).toBe('title');
  });

  it('matches in descriptions in addition to titles', () => {
    const a = makeEntity({ title: 'A', description: 'mentions Warehouse here' });
    const doc = makeDoc([a], []);
    const matches = findMatches(doc, 'warehouse');
    expect(matches.map((m) => m.field)).toEqual(['description']);
  });

  it('respects case-sensitive option', () => {
    const a = makeEntity({ title: 'Alpha' });
    const doc = makeDoc([a], []);
    expect(findMatches(doc, 'alpha', { caseSensitive: true })).toEqual([]);
    expect(findMatches(doc, 'Alpha', { caseSensitive: true })).toHaveLength(1);
  });

  it('respects whole-word option', () => {
    const a = makeEntity({ title: 'tabletop' });
    const b = makeEntity({ title: 'table top' });
    const doc = makeDoc([a, b], []);
    const matches = findMatches(doc, 'table', { wholeWord: true });
    expect(matches.map((m) => m.id)).toEqual([b.id]);
  });

  it('accepts a regex pattern', () => {
    const a = makeEntity({ title: 'ABC-001 production' });
    const b = makeEntity({ title: 'staging-only' });
    const doc = makeDoc([a, b], []);
    const matches = findMatches(doc, 'ABC-\\d+', { regex: true });
    expect(matches.map((m) => m.id)).toEqual([a.id]);
  });

  it('accepts the /pattern/flags regex shorthand', () => {
    const a = makeEntity({ title: 'Alpha' });
    const doc = makeDoc([a], []);
    expect(findMatches(doc, '/alpha/i', { regex: true })).toHaveLength(1);
  });

  it('returns nothing for an invalid regex', () => {
    const a = makeEntity({ title: 'Alpha' });
    const doc = makeDoc([a], []);
    expect(findMatches(doc, '[', { regex: true })).toEqual([]);
  });

  it('matches group titles', () => {
    const a = makeEntity();
    const group: Group = {
      id: 'G' as GroupId,
      title: 'Operational issues',
      color: 'amber',
      memberIds: [],
      collapsed: false,
      createdAt: 1,
      updatedAt: 1,
    };
    const doc = { ...makeDoc([a], []), groups: { G: group } };
    const matches = findMatches(doc, 'operational');
    expect(matches.map((m) => m.kind)).toEqual(['group']);
    expect(matches[0]!.id).toBe('G');
  });

  it('matches edge labels', () => {
    const a = makeEntity();
    const b = makeEntity();
    const doc = makeDoc([a, b], []);
    // Inject an edge with a label by constructing a minimal one.
    doc.edges = {
      e1: {
        id: 'e1' as never,
        sourceId: a.id,
        targetId: b.id,
        kind: 'sufficiency',
        label: 'within 30 days',
      },
    };
    const matches = findMatches(doc, '30 days');
    expect(matches.map((m) => m.kind)).toEqual(['edge']);
    expect(matches[0]!.field).toBe('label');
  });

  it('carries the entity type on entity matches (for the type badge / select-all-of-type)', () => {
    const a = makeEntity({ title: 'Quality slips', type: 'ude' });
    const doc = makeDoc([a], []);
    const matches = findMatches(doc, 'quality');
    expect(matches).toHaveLength(1);
    expect(matches[0]!.entityType).toBe('ude');
  });

  it('indexes assumption text', () => {
    const a = makeEntity();
    const b = makeEntity();
    const doc = {
      ...makeDoc([a, b], []),
      assumptions: {
        as1: {
          id: 'as1',
          edgeId: 'e1',
          text: 'assumes demand stays flat',
          status: 'unexamined' as const,
          createdAt: 1,
          updatedAt: 1,
        },
      },
    };
    const matches = findMatches(doc, 'demand stays');
    expect(matches.map((m) => m.kind)).toEqual(['assumption']);
    expect(matches[0]!).toMatchObject({ id: 'as1', field: 'text' });
  });

  it('indexes review-comment bodies', () => {
    const a = makeEntity();
    const doc = {
      ...makeDoc([a], []),
      comments: {
        c1: {
          id: 'c1',
          anchor: { kind: 'entity' as const, entityId: a.id },
          body: 'is this really the root cause?',
          author: 'Dann',
          createdAt: 1,
          updatedAt: 1,
        },
      },
    };
    const matches = findMatches(doc, 'root cause');
    expect(matches.map((m) => m.kind)).toEqual(['comment']);
    expect(matches[0]!).toMatchObject({ id: 'c1', field: 'body' });
  });
});

describe('findMatches — unicode and regex flags', () => {
  const titled = (...titles: string[]) => {
    const list = titles.map((title) => makeEntity({ title }));
    return makeDoc(list, []);
  };

  it('treats non-ASCII letters as part of a word', () => {
    const doc = titled('Vente på svar', 'Øget pres');
    expect(findMatches(doc, 'på', { wholeWord: true })).toHaveLength(1);
    expect(findMatches(doc, 'øget', { wholeWord: true })).toHaveLength(1);
    expect(findMatches(doc, 'get', { wholeWord: true })).toEqual([]);
  });

  it.each(['/cat/g', '/cat/y', '/cat/m'])('%s matches every haystack, any case', (query) => {
    expect(findMatches(titled('cat one', 'CAT two'), query, { regex: true })).toHaveLength(2);
  });
});
