import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSelectionShortcuts } from '@/hooks/useSelectionShortcuts';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { seedChain, seedConnectedPair, seedEntity } from '../helpers/seedDoc';

/**
 * Session 134 coverage push (round 2) — `useSelectionShortcuts` was at
 * 37% statements / 42% lines.
 *
 * The hook attaches a window-level keydown listener that branches on
 * the live selection + key + modifier. Tests render a tiny host
 * component (so the useEffect actually runs), seed a doc, set the
 * selection, fire the relevant key, and assert the resulting store
 * mutation. Each test maps to one `// reg:` branch in the hook so the
 * test surface mirrors the hook's branching shape.
 */

const Host = () => {
  useSelectionShortcuts();
  return null;
};

beforeEach(resetStoreForTest);
afterEach(() => {
  resetStoreForTest();
  cleanup();
});

const s = () => useDocumentStore.getState();

describe('useSelectionShortcuts — Tab / Shift+Tab (add-child / add-parent)', () => {
  it('Tab on a single entity adds a child connected from the selected entity', () => {
    const parent = seedEntity('Parent');
    useDocumentStore.getState().selectEntities([parent.id]);
    render(<Host />);
    const before = Object.keys(s().doc.entities).length;
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(Object.keys(s().doc.entities).length).toBe(before + 1);
    // The new entity is wired as a child: parent → new.
    expect(Object.values(s().doc.edges).some((e) => e.sourceId === parent.id)).toBe(true);
  });

  it('Shift+Tab on a single entity adds a parent wired into the selected entity', () => {
    const child = seedEntity('Child');
    useDocumentStore.getState().selectEntities([child.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    // The new entity is wired as a parent: new → child.
    expect(Object.values(s().doc.edges).some((e) => e.targetId === child.id)).toBe(true);
  });
});

describe('useSelectionShortcuts — Enter / F2 (rename / hoist)', () => {
  it('Enter on a single entity begins editing it', () => {
    const e = seedEntity('To rename');
    useDocumentStore.getState().selectEntities([e.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(s().editingEntityId).toBe(e.id);
  });

  it('Enter on a single group hoists into it', () => {
    const a = seedEntity('A');
    const b = seedEntity('B');
    const g = useDocumentStore.getState().createGroupFromSelection([a.id, b.id]);
    if (!g) throw new Error('createGroupFromSelection failed');
    useDocumentStore.getState().selectEntities([g.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(s().hoistedGroupId).toBe(g.id);
  });

  it('F2 on a single entity begins editing it', () => {
    const e = seedEntity('Rename via F2');
    useDocumentStore.getState().selectEntities([e.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'F2' });
    expect(s().editingEntityId).toBe(e.id);
  });

  it('F2 on a single group is a no-op (only Enter hoists)', () => {
    const a = seedEntity('A');
    const b = seedEntity('B');
    const g = useDocumentStore.getState().createGroupFromSelection([a.id, b.id]);
    if (!g) throw new Error('createGroupFromSelection failed');
    useDocumentStore.getState().selectEntities([g.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'F2' });
    expect(s().hoistedGroupId).not.toBe(g.id);
  });
});

describe('useSelectionShortcuts — A (add-assumption-to-edge)', () => {
  it('A on a single edge adds an assumption', () => {
    const { edge } = seedConnectedPair();
    useDocumentStore.getState().selectEdges([edge.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'a' });
    // Record-canonical (v10): a fresh assumption record keyed to the edge.
    const records = Object.values(s().doc.assumptions ?? {}).filter((a) => a.edgeId === edge.id);
    expect(records.length).toBeGreaterThan(0);
  });

  it('A on a non-edge selection is a no-op', () => {
    const e = seedEntity('Entity');
    useDocumentStore.getState().selectEntities([e.id]);
    render(<Host />);
    const before = Object.keys(s().doc.entities).length;
    fireEvent.keyDown(window, { key: 'a' });
    expect(Object.keys(s().doc.entities).length).toBe(before);
  });
});

// Plain-arrow navigation between connected entities moved OUT of
// useSelectionShortcuts (Session 192): it is now owned solely by the geometric
// `useArrowKeyNodeNav` (unit-tested in
// `tests/components/canvas/arrowKeyNodeNav.test.ts`), so there is one arrow-nav
// model regardless of the focus path. The old causal ↑effect/↓cause unit tests
// that lived here were removed with that branch. Group expand/collapse (← / →)
// and the Cmd/Ctrl+Shift+Arrow reach-select below still bind here.

describe('useSelectionShortcuts — Cmd+Shift+ArrowRight (select-successors)', () => {
  it('selects every forward-reachable entity', () => {
    const { entities } = seedChain(['Root', 'Mid', 'Leaf']);
    useDocumentStore.getState().selectEntities([entities[0]!.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'ArrowRight', metaKey: true, shiftKey: true });
    const sel = s().selection;
    if (sel.kind !== 'entities') return;
    expect(sel.ids.length).toBe(3);
  });
});

describe('useSelectionShortcuts — Cmd+Shift+ArrowLeft (select-predecessors)', () => {
  it('selects every backward-reachable entity', () => {
    const { entities } = seedChain(['Root', 'Mid', 'Leaf']);
    useDocumentStore.getState().selectEntities([entities[2]!.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'ArrowLeft', metaKey: true, shiftKey: true });
    const sel = s().selection;
    if (sel.kind !== 'entities') return;
    expect(sel.ids.length).toBe(3);
  });
});

describe('useSelectionShortcuts — keyboard ignored when typing in an input', () => {
  it('Tab inside an editable element does NOT mint an entity', () => {
    const parent = seedEntity('Parent');
    useDocumentStore.getState().selectEntities([parent.id]);
    render(
      <div>
        <input data-testid="input" />
        <Host />
      </div>
    );
    const input = document.querySelector('input') as HTMLInputElement;
    input.focus();
    const before = Object.keys(s().doc.entities).length;
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(Object.keys(s().doc.entities).length).toBe(before);
  });
});

describe('useSelectionShortcuts — group expand / collapse', () => {
  it('ArrowRight expands a collapsed group', () => {
    const a = seedEntity('A');
    const b = seedEntity('B');
    const g = useDocumentStore.getState().createGroupFromSelection([a.id, b.id]);
    if (!g) throw new Error('createGroupFromSelection failed');
    // Start collapsed.
    useDocumentStore.getState().toggleGroupCollapsed(g.id);
    expect(s().doc.groups[g.id]?.collapsed).toBe(true);
    useDocumentStore.getState().selectEntities([g.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(s().doc.groups[g.id]?.collapsed).toBe(false);
  });

  it('ArrowLeft collapses an expanded group', () => {
    const a = seedEntity('A');
    const b = seedEntity('B');
    const g = useDocumentStore.getState().createGroupFromSelection([a.id, b.id]);
    if (!g) throw new Error('createGroupFromSelection failed');
    useDocumentStore.getState().selectEntities([g.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(s().doc.groups[g.id]?.collapsed).toBe(true);
  });
});

describe('useSelectionShortcuts — defers to a focused control, not just text inputs', () => {
  // Render the host beside a <button>, focus it, and fire bare-key shortcuts ON
  // the button. None of the canvas shortcuts should act — a focused toolbar /
  // inspector / menu control owns the keystroke (the Backspace-deletes-selection
  // and Tab-mints-a-child bugs). React Flow nodes are role="group" divs, so this
  // gate never touches the primary canvas gestures (covered by the other
  // describes above, which fire on `window`).
  const renderWithButton = (): HTMLButtonElement => {
    render(
      <div>
        <button type="button">x</button>
        <Host />
      </div>
    );
    const button = document.querySelector('button') as HTMLButtonElement;
    button.focus();
    return button;
  };

  it('Backspace on a focused button does NOT open the delete confirmation', () => {
    const e = seedEntity('Keep me');
    useDocumentStore.getState().selectEntities([e.id]);
    const button = renderWithButton();
    fireEvent.keyDown(button, { key: 'Backspace' });
    expect(s().confirmDialog).toBeNull();
  });

  it('Tab on a focused button does NOT mint a child entity', () => {
    const parent = seedEntity('Parent');
    useDocumentStore.getState().selectEntities([parent.id]);
    const button = renderWithButton();
    const before = Object.keys(s().doc.entities).length;
    fireEvent.keyDown(button, { key: 'Tab' });
    expect(Object.keys(s().doc.entities).length).toBe(before);
  });

  it('Enter on a focused button does NOT begin a rename', () => {
    const e = seedEntity('Entity');
    useDocumentStore.getState().selectEntities([e.id]);
    const button = renderWithButton();
    fireEvent.keyDown(button, { key: 'Enter' });
    expect(s().editingEntityId).not.toBe(e.id);
  });

  it('A on a focused button does NOT add an assumption to the selected edge', () => {
    const { edge } = seedConnectedPair();
    useDocumentStore.getState().selectEdges([edge.id]);
    const button = renderWithButton();
    fireEvent.keyDown(button, { key: 'a' });
    // Record-canonical (v10): no assumption record was minted for the edge.
    const records = Object.values(s().doc.assumptions ?? {}).filter((a) => a.edgeId === edge.id);
    expect(records.length).toBe(0);
  });

  it('ArrowUp on a focused button does NOT move the selection', () => {
    const { entities } = seedChain(['Bottom', 'Mid', 'Top']);
    const bottom = entities[0]!;
    useDocumentStore.getState().selectEntities([bottom.id]);
    const button = renderWithButton();
    fireEvent.keyDown(button, { key: 'ArrowUp' });
    const sel = s().selection;
    if (sel.kind !== 'entities') throw new Error('selection changed kind unexpectedly');
    expect(sel.ids).toEqual([bottom.id]);
  });

  it('Backspace on the canvas (no control focused) DOES open the delete confirmation', () => {
    // Pins the primary gesture: the gate must not silently swallow real deletes.
    // Two entities so the multi-select path always prompts (a single
    // connectionless entity deletes without a dialog).
    const a = seedEntity('A');
    const b = seedEntity('B');
    useDocumentStore.getState().selectEntities([a.id, b.id]);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'Backspace' });
    expect(s().confirmDialog).not.toBeNull();
  });
});

describe('useSelectionShortcuts — Browse Lock on group collapse keys', () => {
  it('ArrowLeft does not collapse a group while locked', () => {
    const e = seedEntity('A');
    const group = s().createGroupFromSelection([e.id])!;
    s().selectEntities([group.id]);
    s().setBrowseLocked(true);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(s().doc.groups[group.id]?.collapsed).toBeFalsy();
  });
});

describe('useSelectionShortcuts — a group selected on the canvas', () => {
  it('collapses, expands and hoists it', () => {
    const { a, b } = seedConnectedPair();
    const s = () => useDocumentStore.getState();
    const group = s().createGroupFromSelection([a.id, b.id]);
    if (!group) throw new Error('no group');
    s().selectGroup(group.id);
    render(<Host />);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(s().doc.groups[group.id]?.collapsed).toBe(true);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(s().doc.groups[group.id]?.collapsed).toBe(false);
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(s().hoistedGroupId).toBe(group.id);
  });
});
