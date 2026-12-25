import { act, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { BlocksRail } from '@/components/canvas/BlocksRail';
import { CommandPalette } from '@/components/command-palette/CommandPalette';
import { withoutControlChars } from '@/domain/controlChars';
import { createDocument } from '@/domain/factory';
import { exportToJSON, importFromJSON, loadAllTabsWithStatus } from '@/domain/persistence';
import { parseQuickCapture } from '@/domain/quickCapture';
import type { DocumentId, EntityId, TPDocument } from '@/domain/types';
import { validate } from '@/domain/validators';
import { useGlobalShortcuts } from '@/hooks/useGlobalShortcuts';
import { confirmAndDeleteSelection } from '@/services/confirmations';
import { jumpToEntity } from '@/services/jumpToEntity';
import { applyQuickCapture } from '@/services/quickCapture';
import { tabsManifestKey } from '@/services/storage/keys';
import { flushPersist } from '@/services/storage/persistDebounced';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { makeDoc, makeEntity } from '../domain/helpers';
import { seedConnectedPair, seedEntity } from '../helpers/seedDoc';

beforeEach(() => {
  localStorage.clear();
  resetStoreForTest();
});
const s = () => useDocumentStore.getState();

describe('ids that every object inherits', () => {
  const withId = (id: string) => exportToJSON({ ...createDocument('crt'), id: id as DocumentId });

  it.each([
    'constructor',
    'toString',
    '__proto__',
    'prototype',
    '',
  ])('rejects document id %j', (id) => {
    expect(() => importFromJSON(withId(id))).toThrow(/Invalid document/);
  });

  it('drops a link or import reference to one', () => {
    const e = makeEntity({
      links: [{ docId: 'constructor' as DocumentId, entityId: 'x' as EntityId }],
      importedFrom: { docId: 'toString' as DocumentId, entityId: 'x' as EntityId },
    });
    const loaded = importFromJSON(exportToJSON(makeDoc([e], []))).entities[e.id];
    expect(loaded?.links).toBeUndefined();
    expect(loaded?.importedFrom).toBeUndefined();
  });

  it('boots past a stored manifest that already names one', () => {
    seedEntity('A');
    flushPersist();
    const real = s().activeDocId;
    s().openTab(createDocument('crt'));
    s().closeTab(s().activeDocId); // writes a manifest
    const raw = JSON.parse(localStorage.getItem(tabsManifestKey) as string);
    localStorage.setItem(tabsManifestKey, JSON.stringify({ ...raw, activeDocId: 'constructor' }));
    expect(loadAllTabsWithStatus().activeDocId).toBe(real);
  });
});

describe('cards made while a group is hoisted join it', () => {
  const hoist = () => {
    const { a, b, edge } = seedConnectedPair();
    const group = s().createGroupFromSelection([a.id, b.id]);
    if (!group) throw new Error('no group');
    s().hoistGroup(group.id);
    return { a, edge, members: () => s().doc.groups[group.id]?.memberIds ?? [] };
  };

  it('trim, obstacle intake, splice and quick capture', () => {
    const { a, edge, members } = hoist();
    s().trimBranch(a.id);
    s().addObstacleIoRows([{ obstacle: 'o', io: 'i' }]);
    s().spliceEdge(edge.id);
    applyQuickCapture(parseQuickCapture('x\n  y'), a.id);
    expect([...members()].sort()).toEqual(Object.keys(s().doc.entities).sort());
    expect(members()).toHaveLength(8);
  });

  it('deleting a selected group clears the selection', async () => {
    const { a } = hoist();
    s().unhoist();
    const id = Object.keys(s().doc.groups)[0] as string;
    s().selectGroup(id);
    await confirmAndDeleteSelection();
    expect(s().selection).toEqual({ kind: 'none' });
    expect(s().doc.entities[a.id]).toBeDefined();
  });
});

describe('custom S&T tactic', () => {
  it('its assumption warning clears once the facets are filled', () => {
    const tactic = makeEntity({ type: 'tac' as never, title: 'T' });
    const doc: TPDocument = {
      ...makeDoc([tactic], [], 'st'),
      customEntityClasses: { tac: { id: 'tac', label: 'T', color: '', supersetOf: 'injection' } },
    };
    const raised = (d: TPDocument) => validate(d).some((w) => w.ruleId === 'st-tactic-assumptions');
    expect(raised(doc)).toBe(true);
    const value = { kind: 'string', value: 'x' } as const;
    const attributes = {
      stNecessaryAssumption: value,
      stParallelAssumption: value,
      stSufficiencyAssumption: value,
    };
    expect(raised({ ...doc, entities: { [tactic.id]: { ...tactic, attributes } } })).toBe(false);
  });
});

describe('unencodable characters', () => {
  it('drops lone surrogates and non-characters, keeps emoji', () => {
    expect(withoutControlChars('a\uD800b\uFFFEc😀')).toBe('abc😀');
  });
});

describe('Building Blocks rail', () => {
  it('adds an unpinned card in one undo step', () => {
    render(createElement(BlocksRail));
    fireEvent.click(
      screen.getAllByRole('button', { name: /Undesirable Effect/ })[0] as HTMLElement
    );
    const [card] = Object.values(s().doc.entities);
    expect(card).toMatchObject({ type: 'ude' });
    expect(card?.position).toBeUndefined();
    act(() => s().undo());
    expect(s().doc.entities).toEqual({});
  });
});

describe('Start page and dialogs', () => {
  it('jumping to a card leaves the Start page', () => {
    const a = seedEntity('A');
    s().openStart();
    jumpToEntity(a.id);
    expect(s().startSection).toBeNull();
  });

  it('tab shortcuts wait for an open dialog', () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('standalone') })) as never;
    try {
      const first = s().activeDocId;
      s().openTab(createDocument('crt'));
      const second = s().activeDocId;
      render(
        createElement(() => {
          useGlobalShortcuts();
          return null;
        })
      );
      act(() => s().openHelp());
      fireEvent.keyDown(window, { key: '1', ctrlKey: true });
      fireEvent.keyDown(window, { key: 't', ctrlKey: true });
      expect([s().activeDocId, s().tabOrder.length]).toEqual([second, 2]);
      act(() => s().closeHelp());
      fireEvent.keyDown(window, { key: '1', ctrlKey: true });
      expect(s().activeDocId).toBe(first);
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('command palette', () => {
  it('Enter runs the best match even when another row was highlighted', () => {
    act(() => s().openPalette());
    render(createElement(CommandPalette));
    const input = screen.getByRole('combobox');
    const selected = () =>
      screen.getAllByRole('option').findIndex((o) => o.getAttribute('aria-selected') === 'true');
    fireEvent.mouseMove(screen.getAllByRole('option')[2] as HTMLElement);
    expect(selected()).toBe(2);
    fireEvent.change(input, { target: { value: 'group' } });
    expect(screen.getAllByRole('option').length).toBeGreaterThan(2);
    expect(selected()).toBe(0);
    fireEvent.mouseEnter(screen.getAllByRole('option')[2] as HTMLElement);
    expect(selected()).toBe(0);
  });
});
