import { beforeEach, describe, expect, it } from 'vitest';
import { createDocument, createEntity } from '@/domain/factory';
import { loadSavedDoc } from '@/domain/persistence';
import type { TPDocument } from '@/domain/types';
import { flushPersist } from '@/services/storage/persistDebounced';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { seedEntity } from '../helpers/seedDoc';

beforeEach(() => {
  localStorage.clear();
  resetStoreForTest();
});
const s = () => useDocumentStore.getState();
const titles = (doc: TPDocument | null | undefined): string[] =>
  Object.values(doc?.entities ?? {}).map((e) => e.title);

/** A second doc with one entity, open in its own tab. */
const openOther = (title: string) => {
  const entity = createEntity({ type: 'effect', title, annotationNumber: 1 });
  const doc = { ...createDocument('crt'), entities: { [entity.id]: entity } };
  s().openTab(doc);
  return { doc, entity };
};

describe('undo across documents', () => {
  it('does not overwrite the restored document when it is open in another tab', () => {
    seedEntity('first');
    const aId = s().activeDocId;
    s().newDocument('crt'); // replaces the tab; undo would bring A back
    const newId = s().activeDocId;
    flushPersist();
    s().openSavedDoc(aId);
    seedEntity('newer work');
    s().switchTab(newId);

    s().undo();

    expect(s().tabOrder).toEqual(expect.arrayContaining([aId, newId]));
    expect(s().activeDocId).toBe(aId);
    expect(titles(s().docs[aId])).toEqual(['first', 'newer work']);
  });

  it("shows the restored document's own history and drops per-document view state", () => {
    seedEntity('A');
    s().newDocument('crt');
    s().captureSnapshot('of the new doc');
    s().undo();
    expect(s().revisions.every((r) => r.docId === s().activeDocId)).toBe(true);
  });
});

describe('undo within a document', () => {
  it('leaves a hoist whose group no longer exists', () => {
    const a = seedEntity('A');
    const g = s().createGroupFromSelection([a.id], { title: 'G' });
    if (!g) throw new Error('setup');
    s().hoistGroup(g.id);
    s().undo();
    expect(s().hoistedGroupId).toBeNull();
  });

  it('does not fold the next edit into a burst that undo ended', () => {
    s().setTitle('one');
    seedEntity('A');
    s().undo();
    s().setTitle('two');
    s().undo();
    expect(s().doc.title).toBe('one');
  });

  it('puts both halves of a cross-document link back, and removes both on redo', () => {
    const x = seedEntity('x');
    const aId = s().activeDocId;
    const { doc: b, entity: y } = openOther('y');
    s().switchTab(aId);
    s().selectEntity(x.id);
    s().linkSelectedEntityTo(b.id, y.id);
    const mirror = () => s().docs[b.id]?.entities[y.id]?.links ?? [];
    expect(mirror()).toHaveLength(1);
    s().deleteEntity(x.id);
    expect(mirror()).toHaveLength(0);
    s().undo();
    expect(mirror()).toHaveLength(1);
    expect(s().doc.entities[x.id]?.links).toHaveLength(1);
    s().redo();
    expect(mirror()).toHaveLength(0);
  });
});

describe('opening an older copy of a saved, closed tree', () => {
  it("keeps the newer saved body in that tree's history", () => {
    openOther('spare');
    const { doc: old } = openOther('v1');
    seedEntity('v2');
    s().closeTab(old.id);
    expect(titles(loadSavedDoc(old.id))).toEqual(['v1', 'v2']);

    s().openDocInTab(old);

    expect(titles(s().doc)).toEqual(['v1']);
    expect(titles(s().revisions[0]?.doc)).toEqual(['v1', 'v2']);
  });

  it('adds nothing when the copy is identical', () => {
    openOther('spare');
    const { doc } = openOther('v1');
    s().closeTab(doc.id);
    s().openSavedDoc(doc.id);
    expect(s().revisions).toHaveLength(0);
  });
});

describe('undoing a tree deletion', () => {
  it('restores the inbound links without discarding edits made meanwhile', () => {
    const x = seedEntity('x');
    const aId = s().activeDocId;
    const { doc: b, entity: y } = openOther('y');
    s().switchTab(aId);
    s().selectEntity(x.id);
    s().linkSelectedEntityTo(b.id, y.id);
    s().deleteSavedDoc(b.id);
    seedEntity('typed after');
    s()
      .toasts.find((t) => t.action)
      ?.action?.run();
    expect(titles(s().doc)).toEqual(['x', 'typed after']);
    expect(s().doc.entities[x.id]?.links).toHaveLength(1);
  });
});

describe('swapEntities', () => {
  it('trades content only; slot and position stay with the id its edges use', () => {
    s().newDocument('ec');
    const [p, q] = Object.values(s().doc.entities);
    if (!p || !q) throw new Error('setup');
    s().swapEntities(p.id, q.id);
    const after = s().doc.entities[p.id];
    expect(after?.title).toBe(q.title);
    expect(after?.ecSlot).toBe(p.ecSlot);
    expect(after?.position).toEqual(p.position);
  });
});

describe('junctor groups never keep a single member', () => {
  const setup = () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((t) => seedEntity(t));
    if (!a || !b || !c || !d) throw new Error('setup');
    const ids = [a, b, c].map((e) => {
      const edge = s().connect(e.id, d.id);
      if (!edge) throw new Error('setup');
      return edge.id;
    });
    return { a, b, c, d, ids };
  };
  const groupSizes = () => {
    const sizes: Record<string, number> = {};
    for (const e of Object.values(s().doc.edges)) {
      if (e.andGroupId) sizes[e.andGroupId] = (sizes[e.andGroupId] ?? 0) + 1;
    }
    return Object.values(sizes);
  };

  it('after ungrouping one of two', () => {
    const { ids } = setup();
    s().groupAsAnd(ids.slice(0, 2));
    s().ungroupAnd([ids[0] ?? '']);
    expect(groupSizes()).toEqual([]);
  });

  it('after splicing an existing entity in', () => {
    const { a, b, d, ids } = setup();
    s().groupAsAnd(ids.slice(0, 2));
    const loose = seedEntity('loose');
    s().spliceEntityIntoEdge(loose.id, ids[0] ?? '');
    expect(groupSizes()).toEqual([]);
    expect([a, b, d].every((e) => s().doc.entities[e.id])).toBe(true);
  });

  it("gives a joining edge the group's flavour, and regrouping adds no undo step", () => {
    const { ids } = setup();
    s().groupAsAnd(ids.slice(0, 2));
    s().setAndMode(ids.slice(0, 1), 'additional');
    s().groupAsAnd(ids);
    expect(Object.values(s().doc.edges).map((e) => e.andMode)).toEqual(Array(3).fill('additional'));
    const depth = s().past.length;
    s().groupAsAnd(ids);
    expect(s().past.length).toBe(depth);
  });
});
