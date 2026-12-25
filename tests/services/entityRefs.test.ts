import { beforeEach, describe, expect, it } from 'vitest';
import { resolveEntityRef } from '@/services/entityRefs';
import { resetStoreForTest } from '@/store';
import { seedEntity } from '../helpers/seedDoc';

/**
 * `resolveEntityRef(s)` bridges markdown links and the document: it accepts raw
 * ids or `#N` annotation refs. The jump itself is `jumpToEntity`.
 */

beforeEach(resetStoreForTest);

describe('resolveEntityRef', () => {
  it('returns the id when ref is a plain entity id that exists', () => {
    const e = seedEntity('A');
    expect(resolveEntityRef(e.id)).toBe(e.id);
  });

  it('returns null when ref is a plain id that does not exist', () => {
    expect(resolveEntityRef('does-not-exist')).toBeNull();
  });

  it('resolves a #N annotation ref to the matching entity id', () => {
    const a = seedEntity('A'); // annotationNumber 1
    seedEntity('B'); // annotationNumber 2
    expect(resolveEntityRef('#1')).toBe(a.id);
  });

  it('returns null for an annotation ref with no matching entity', () => {
    seedEntity('A');
    expect(resolveEntityRef('#999')).toBeNull();
  });

  it('returns null for a malformed annotation ref', () => {
    expect(resolveEntityRef('#NaN')).toBeNull();
  });
});

describe('resolveEntityRef — prototype keys', () => {
  it('returns null for an inherited object key', () => {
    expect(resolveEntityRef('toString')).toBeNull();
  });
});
