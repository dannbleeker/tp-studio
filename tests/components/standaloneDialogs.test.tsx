import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiagramTypePickerDialog } from '@/components/diagrams/DiagramTypePickerDialog';
import { DiceGameDialog } from '@/components/dice-game/DiceGameDialog';
import { ReadAllAtOnceDialog } from '@/components/walkthrough/ReadAllAtOnceDialog';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import { seedChain, seedEntity } from '../helpers/seedDoc';

const state = () => useDocumentStore.getState();

beforeEach(resetStoreForTest);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('DiceGameDialog', () => {
  const round = () => screen.getByText(/^Round/).querySelector('strong')?.textContent;
  const open = () => {
    render(<DiceGameDialog />);
    act(() => state().openDiceGame());
  };

  it('rolls one round per click, shows the lesson at round 20, and resets', () => {
    open();
    expect(round()).toBe('0');
    const roll = screen.getByRole('button', { name: 'Roll' });
    for (let i = 0; i < 19; i++) fireEvent.click(roll);
    expect(round()).toBe('19');
    expect(screen.queryByText(/The line never averages/)).toBeNull();
    fireEvent.click(roll);
    expect(screen.getByText(/The line never averages/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(round()).toBe('0');
  });

  it('auto-rolls until paused, and stops at the last round', () => {
    vi.useFakeTimers();
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Auto-roll' }));
    act(() => vi.advanceTimersByTime(550 * 3));
    expect(round()).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    act(() => vi.advanceTimersByTime(5000));
    expect(round()).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: 'Auto-roll' }));
    // One render per tick, as in the browser, so the dialog sees round 99 and stops.
    for (let i = 0; i < 120; i++) act(() => vi.advanceTimersByTime(550));
    expect(round()).toBe('99');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Roll' }).disabled).toBe(true);
  });

  it('starts a new game each time it opens', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Roll' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close dice game' }));
    act(() => state().openDiceGame());
    expect(round()).toBe('0');
  });
});

describe('ReadAllAtOnceDialog', () => {
  const open = () => {
    render(<ReadAllAtOnceDialog />);
    act(() => state().openReadAllAtOnce());
  };

  it('lists every arrow as a sentence, causes first, and copies them all', async () => {
    seedChain(['Rain', 'Wet road', 'Accidents']);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    open();
    const items = screen.getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(items).toHaveLength(2);
    expect(items[0]).toContain('Rain');
    expect(items[1]).toContain('Accidents');

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy all' })));
    expect(writeText.mock.calls[0]?.[0].split('\n')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Copied!' })).toBeTruthy();
  });

  it('says when the clipboard refuses, then offers the button again', async () => {
    vi.useFakeTimers();
    seedChain(['A', 'B']);
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    open();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy all' })));
    expect(screen.getByRole('button', { name: 'Copy failed' })).toBeTruthy();
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByRole('button', { name: 'Copy all' })).toBeTruthy();
  });

  it('has nothing to copy in a tree without arrows', () => {
    seedEntity('Alone');
    open();
    expect(screen.getByText(/No edges to read yet/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Copy all' }).disabled).toBe(true);
  });
});

describe('DiagramTypePickerDialog', () => {
  it('creates a new tree of the picked type, with an undo that brings the old one back', () => {
    seedEntity('Old work');
    render(<DiagramTypePickerDialog />);
    act(() => state().openDiagramPicker('new'));
    fireEvent.click(screen.getByRole('button', { name: /Goal Tree/ }));
    expect(currentDoc(state()).diagramType).toBe('goalTree');
    expect(state().diagramPickerOpen).toBeNull();

    act(() => state().toasts.at(-1)?.action?.run());
    expect(Object.values(currentDoc(state()).entities).map((e) => e.title)).toEqual(['Old work']);
  });

  it('loads an example with content', () => {
    render(<DiagramTypePickerDialog />);
    act(() => state().openDiagramPicker('example'));
    fireEvent.click(screen.getByRole('button', { name: /Prerequisite Tree/ }));
    const doc = currentDoc(state());
    expect(doc.diagramType).toBe('prt');
    expect(Object.keys(doc.entities).length).toBeGreaterThan(0);
  });
});
