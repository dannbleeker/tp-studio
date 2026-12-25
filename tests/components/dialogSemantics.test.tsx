import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MarkdownField } from '@/components/inspector/MarkdownField';
import { PatternLibraryDialog } from '@/components/patterns/PatternLibraryDialog';
import { resetStoreForTest, useDocumentStore } from '@/store';

beforeEach(resetStoreForTest);
afterEach(cleanup);

describe('MarkdownField naming', () => {
  it('names the textarea and keeps the preview out of a label', () => {
    render(<MarkdownField label="Description" value="hi" onChange={() => {}} />);
    const textarea = screen.getByRole('textbox', { name: 'Description' });
    expect(textarea.closest('label')).toBeNull();
  });
});

describe('PatternLibraryDialog filter', () => {
  const pressed = () =>
    screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent ?? '');

  it('seeds the filter from each opening, including Negative Branch', () => {
    render(<PatternLibraryDialog />);
    act(() => useDocumentStore.getState().openPatternLibrary('nbr'));
    expect(pressed().join()).toMatch(/NBR|Negative/);
    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    act(() => useDocumentStore.getState().openPatternLibrary('crt'));
    expect(pressed().join()).toMatch(/CRT|Current/);
  });
});
