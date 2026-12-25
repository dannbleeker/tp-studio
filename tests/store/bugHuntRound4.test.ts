import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderModeBanner } from '@/components/canvas/overlays/ReaderModeBanner';
import { StatusStrip } from '@/components/canvas/overlays/StatusStrip';
import { documentCommands } from '@/components/command-palette/commands/document';
import { describeAnchor } from '@/components/comments/anchors';
import { SideBySideDialog } from '@/components/history/SideBySideDialog';
import { customClassIcon } from '@/domain/entityTypeIcons';
import { resolveEntityTypeMeta } from '@/domain/entityTypeMeta';
import { createDocument } from '@/domain/factory';
import type { EntityId } from '@/domain/types';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { seedConnectedPair, takeSnapshot } from '../helpers/seedDoc';

beforeEach(() => {
  localStorage.clear();
  resetStoreForTest();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const s = () => useDocumentStore.getState();

describe('names every object inherits, from a crafted document', () => {
  it.each(['constructor', 'valueOf', '__proto__'])('icon %s falls back', (icon) => {
    expect(customClassIcon(icon)).toBeUndefined();
    const plain = resolveEntityTypeMeta('x', { x: { id: 'x', label: 'X' } });
    const crafted = resolveEntityTypeMeta('x', { x: { id: 'x', label: 'X', icon } });
    expect(crafted.icon).toBe(plain.icon);
  });

  it('a comment anchored to one reads as deleted', () => {
    const anchor = { kind: 'entity', entityId: 'constructor' as EntityId } as const;
    expect(describeAnchor(anchor, {}, {})).toEqual({ text: 'Deleted entity', missing: true });
  });
});

describe('editing an assumption', () => {
  it('keeps its host edge selected', () => {
    const { edge } = seedConnectedPair();
    const assumption = s().addAssumptionToEdge(edge.id);
    if (!assumption) throw new Error('no assumption');
    s().beginEditing(assumption.id);
    expect(s().editingEntityId).toBe(assumption.id);
    expect(s().selection).toEqual({ kind: 'edges', ids: [edge.id] });
  });
});

describe('comments', () => {
  it('a waiting pin does not follow into another document', () => {
    s().startCommentAt({ kind: 'point', x: 5000, y: 5000 });
    s().openTab(createDocument('crt'));
    expect(s().pendingCommentAnchor).toBeNull();
  });
});

describe('snapshots', () => {
  it('the palette does not claim success when storage refused it', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await documentCommands.find((c) => c.id === 'capture-snapshot')?.run(s());
    expect(s().toasts.some((t) => t.kind === 'success')).toBe(false);
  });

  it('side-by-side opens as a real modal', () => {
    seedConnectedPair();
    const id = takeSnapshot('one');
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.open = true;
    });
    const proto = HTMLDialogElement.prototype;
    Object.assign(proto, { showModal, close: vi.fn() });
    try {
      act(() => s().openSideBySide(id));
      const { unmount } = render(createElement(SideBySideDialog));
      expect(showModal).toHaveBeenCalledOnce();
      unmount();
    } finally {
      for (const key of ['showModal', 'close']) Reflect.deleteProperty(proto, key);
    }
  });
});

describe('canvas overlays', () => {
  it.each(['crt', 'goalTree'] as const)('the %s reading guide closes its quotation', (type) => {
    render(createElement(ReaderModeBanner, { diagramType: type }));
    const text = screen.getByRole('note').textContent ?? '';
    expect(text.split('"').length % 2).toBe(1);
  });

  it('an instruction chip says what clicking it does', () => {
    const { edge } = seedConnectedPair();
    act(() => s().startEdgeJoinMode(edge.id));
    render(createElement(StatusStrip));
    const chip = screen.getByRole('button', { name: /Click another edge to AND-join/ });
    expect(chip.title).toBe('Cancel the AND-join');
  });
});
