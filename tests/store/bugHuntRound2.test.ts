import { fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocument, createEntity } from '@/domain/factory';
import { propagateStates } from '@/domain/statePropagation';
import type { DocumentId, EntityId } from '@/domain/types';
import { useOutsideAndEscape } from '@/hooks/useOutsideAndEscape';
import { copySelection, mergeDocIntoActive, pasteClipboard } from '@/services/clipboard';
import { confirmAndDeleteSelection } from '@/services/confirmations';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { seedConnectedPair, seedEntity } from '../helpers/seedDoc';

beforeEach(() => {
  localStorage.clear();
  resetStoreForTest();
});
afterEach(() => vi.restoreAllMocks());
const s = () => useDocumentStore.getState();

/** A second doc with one entity, open in its own tab; the first tab stays active. */
const openOther = () => {
  const home = s().activeDocId;
  const entity = createEntity({ type: 'effect', title: 'other', annotationNumber: 1 });
  const doc = { ...createDocument('crt'), entities: { [entity.id]: entity } };
  s().openTab(doc);
  s().switchTab(home);
  return { docId: doc.id, entityId: entity.id };
};

const seedGroup = () => {
  const a = seedEntity('A');
  const b = seedEntity('B');
  const group = s().createGroupFromSelection([a.id, b.id]);
  if (!group) throw new Error('no group');
  return { a, b, group };
};

describe('groups', () => {
  it('Delete removes the selected groups and keeps their members', async () => {
    const { group } = seedGroup();
    s().selectGroup(group.id);
    await confirmAndDeleteSelection();
    expect(s().doc.groups).toEqual({});
    expect(Object.keys(s().doc.entities)).toHaveLength(2);
  });

  it('a card created inside a hoisted group joins it, in one undo step', () => {
    const { group } = seedGroup();
    s().hoistGroup(group.id);
    const c = seedEntity('C');
    expect(s().doc.groups[group.id]?.memberIds).toContain(c.id);
    s().undo();
    expect(s().doc.entities[c.id]).toBeUndefined();
    expect(s().doc.groups[group.id]?.memberIds).not.toContain(c.id);
  });

  it('a paste leaves the hoist so the copies are visible', () => {
    const { a, group } = seedGroup();
    s().selectEntity(a.id);
    copySelection();
    s().hoistGroup(group.id);
    pasteClipboard();
    expect(s().hoistedGroupId).toBeNull();
  });
});

describe('edits are not document swaps', () => {
  it('paste and merge file no revision, and undo in one step', () => {
    const a = seedEntity('A');
    s().selectEntity(a.id);
    copySelection();
    const before = s().revisions.length;
    pasteClipboard();
    const b = createEntity({ type: 'effect', title: 'B', annotationNumber: 1 });
    mergeDocIntoActive({ ...createDocument('crt'), entities: { [b.id]: b } });
    expect(Object.keys(s().doc.entities)).toHaveLength(3);
    expect(s().revisions).toHaveLength(before);
    s().undo();
    s().undo();
    expect(Object.keys(s().doc.entities)).toEqual([a.id]);
  });
});

describe('control characters', () => {
  it('are cleaned from every edit, without touching unchanged records', () => {
    const a = seedEntity('A');
    const b = seedEntity('B');
    const untouched = s().doc.entities[b.id];
    s().updateEntity(a.id, { title: 'one\u000Btwo\u0001' });
    expect(s().doc.entities[a.id]?.title).toBe('one\ntwo');
    expect(s().doc.entities[b.id]).toBe(untouched);
  });

  it('are cleaned from an opened document', () => {
    s().openTab({ ...createDocument('crt'), title: 'T\u000C!' });
    expect(s().doc.title).toBe('T\n!');
  });
});

describe('cross-document links', () => {
  const linkOut = () => {
    const a = seedEntity('A');
    const other = openOther();
    s().selectEntity(a.id);
    s().linkSelectedEntityTo(other.docId, other.entityId);
    return { a, ...other };
  };

  it('a duplicated tab starts without links', () => {
    linkOut();
    s().duplicateTab(s().activeDocId);
    expect(Object.values(s().doc.entities).every((e) => e.links === undefined)).toBe(true);
  });

  it('does not write a mirror that is already there', () => {
    const { a, docId, entityId } = linkOut();
    s().updateEntity(a.id, { links: undefined });
    s().selectEntity(a.id);
    s().linkSelectedEntityTo(docId, entityId);
    expect(s().docs[docId]?.entities[entityId]?.links).toHaveLength(1);
  });

  it('restoring a snapshot from before the card existed sweeps its mirror', () => {
    const snapshot = s().captureSnapshot('empty');
    const { docId, entityId } = linkOut();
    s().restoreSnapshot(snapshot as string);
    expect(s().docs[docId]?.entities[entityId]?.links ?? []).toEqual([]);
  });

  it('forgetting closed documents drops the links into them', () => {
    const { a, docId } = linkOut();
    s().closeTab(docId as DocumentId);
    s().forgetClosedDocs();
    expect(s().doc.entities[a.id]?.links ?? []).toEqual([]);
  });
});

describe('state propagation', () => {
  it("ignores a note's edge", () => {
    const { a, b } = seedConnectedPair();
    s().updateEntity(a.id, { type: 'note', state: 'true' });
    expect(propagateStates(s().doc)[b.id as EntityId]).toBe('unknown');
  });
});

describe('dismissing stacked layers', () => {
  it('a click in the layer on top does not dismiss the one below', () => {
    const lower = vi.fn();
    const upper = vi.fn();
    const Layer = ({ id, onDismiss }: { id: string; onDismiss: () => void }) => {
      const ref = { current: null as HTMLDivElement | null };
      useOutsideAndEscape(ref, onDismiss, true);
      return createElement('div', {
        id,
        ref: (el: HTMLDivElement | null) => {
          ref.current = el;
        },
      });
    };
    render(createElement(Layer, { id: 'lower', onDismiss: lower }));
    render(createElement(Layer, { id: 'upper', onDismiss: upper }));
    fireEvent.mouseDown(document.getElementById('upper') as HTMLElement);
    expect(lower).not.toHaveBeenCalled();
    fireEvent.mouseDown(document.body);
    expect(upper).toHaveBeenCalledOnce();
    expect(lower).not.toHaveBeenCalled();
  });
});
