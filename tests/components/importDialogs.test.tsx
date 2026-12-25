import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImportEntityPickerDialog } from '@/components/import/ImportEntityPickerDialog';
import { ImportPickerDialog } from '@/components/import/ImportPickerDialog';
import { LinkEntityPickerDialog } from '@/components/import/LinkEntityPickerDialog';
import { WhiteboardPasteDialog } from '@/components/import/WhiteboardPasteDialog';
import { createDocument, createEntity } from '@/domain/factory';
import type { TPDocument } from '@/domain/types';
import { pickCsvFile } from '@/services/exporters/csvImport';
import { pickFlyingLogic } from '@/services/exporters/flyingLogic';
import { pickMermaid } from '@/services/exporters/markup';
import { pickJSON } from '@/services/exporters/text';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import { seedEntity } from '../helpers/seedDoc';

// Only the browser file dialogs are faked. Parsing and the store are real.
vi.mock('@/services/exporters/text', async (original) => ({
  ...(await original<typeof import('@/services/exporters/text')>()),
  pickJSON: vi.fn(),
}));
vi.mock('@/services/exporters/flyingLogic', async (original) => ({
  ...(await original<typeof import('@/services/exporters/flyingLogic')>()),
  pickFlyingLogic: vi.fn(),
}));
vi.mock('@/services/exporters/markup', async (original) => ({
  ...(await original<typeof import('@/services/exporters/markup')>()),
  pickMermaid: vi.fn(),
}));
vi.mock('@/services/exporters/csvImport', async (original) => ({
  ...(await original<typeof import('@/services/exporters/csvImport')>()),
  pickCsvFile: vi.fn(),
}));

const state = () => useDocumentStore.getState();
const titles = (doc: TPDocument) => Object.values(doc.entities).map((e) => e.title);
const lastToast = () => state().toasts.at(-1);

const docWith = (title: string, entityTitles: string[]): TPDocument => {
  const entities = entityTitles.map((t, i) =>
    createEntity({ type: 'effect', title: t, annotationNumber: i + 1 })
  );
  return {
    ...createDocument('crt'),
    title,
    entities: Object.fromEntries(entities.map((e) => [e.id, e])),
    nextAnnotationNumber: entities.length + 1,
  };
};

beforeEach(resetStoreForTest);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ImportPickerDialog', () => {
  const pick = (name: RegExp) => {
    render(<ImportPickerDialog />);
    act(() => state().openImportPicker());
    fireEvent.click(screen.getByRole('button', { name }));
  };

  it.each([
    ['TP Studio JSON', pickJSON],
    ['Flying Logic file', pickFlyingLogic],
    ['Mermaid diagram', pickMermaid],
  ])('opens the picked %s file and closes itself', async (label, picker) => {
    vi.mocked(picker).mockResolvedValue(docWith('From file', ['Imported card']));
    pick(new RegExp(label));
    expect(state().importPickerOpen).toBe(false);
    await waitFor(() => expect(currentDoc(state()).title).toBe('From file'));
  });

  it('changes nothing when the file dialog is cancelled', async () => {
    vi.mocked(pickMermaid).mockResolvedValue(null);
    const before = currentDoc(state());
    pick(/Mermaid/);
    await waitFor(() => expect(pickMermaid).toHaveBeenCalled());
    expect(currentDoc(state())).toBe(before);
    expect(state().toasts).toHaveLength(0);
  });

  it('appends CSV rows to the open document', async () => {
    seedEntity('Already here');
    vi.mocked(pickCsvFile).mockResolvedValue(
      'title,type,parent_title\nTop,effect,\nBelow,effect,Top\n'
    );
    pick(/Entities CSV/);
    await waitFor(() => expect(lastToast()?.message).toBe('Imported 2 entities, 1 edge.'));
    expect(titles(currentDoc(state()))).toEqual(['Already here', 'Top', 'Below']);
  });

  it('says so when a CSV parent title matches more than one row', async () => {
    vi.mocked(pickCsvFile).mockResolvedValue(
      'title,type,parent_title\nTwin,effect,\nTwin,effect,\nBelow,effect,Twin\n'
    );
    pick(/Entities CSV/);
    await waitFor(() => expect(lastToast()?.message).toMatch(/1 parent_title reference matched/));
    expect(lastToast()?.kind).toBe('info');
  });

  it('reports the CSV line that failed and imports nothing', async () => {
    vi.mocked(pickCsvFile).mockResolvedValue('type\neffect\n');
    pick(/Entities CSV/);
    await waitFor(() => expect(lastToast()?.kind).toBe('error'));
    expect(lastToast()?.message).toMatch(/^CSV line \d+: /);
    expect(titles(currentDoc(state()))).toEqual([]);
  });

  it('hands over to the whiteboard paste dialog', async () => {
    pick(/Paste from whiteboard/);
    await waitFor(() => expect(state().whiteboardPasteOpen).toBe(true));
  });
});

describe('ImportEntityPickerDialog', () => {
  it('filters by title and imports the picked card with its origin', () => {
    const source = docWith('Source tree', ['Late orders', 'High stock']);
    render(<ImportEntityPickerDialog />);
    act(() => state().openImportEntityPicker(source));
    const filter = screen.getByRole('textbox', { name: 'Filter entities by title' });

    fireEvent.change(filter, { target: { value: 'nowhere' } });
    expect(screen.getByText('No entities match "nowhere".')).toBeTruthy();

    fireEvent.change(filter, { target: { value: 'STOCK' } });
    expect(screen.queryByRole('button', { name: /Import Late orders/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Import High stock/ }));

    const [imported] = Object.values(currentDoc(state()).entities);
    expect(imported?.title).toBe('High stock');
    expect(imported?.importedFrom?.docId).toBe(source.id);
    expect(state().importEntityPicker).toBeNull();
  });

  it('explains an empty source document', () => {
    render(<ImportEntityPickerDialog />);
    act(() => state().openImportEntityPicker(docWith('Empty', [])));
    expect(screen.getByText(/has no causally-meaningful entities to import/)).toBeTruthy();
  });
});

describe('LinkEntityPickerDialog', () => {
  it('asks for a second tab when only one is open', () => {
    render(<LinkEntityPickerDialog />);
    act(() => state().openLinkEntityPicker());
    expect(screen.getByText(/Open another document in a second tab/)).toBeTruthy();
  });

  it('links to a card in the chosen tab, in both directions', () => {
    const home = docWith('Home', ['Cause here']);
    const first = docWith('First', ['Card one']);
    const second = docWith('Second', ['Card two']);
    for (const doc of [first, second, home]) state().openDocInTab(doc);
    const [here] = Object.values(home.entities);
    const [there] = Object.values(second.entities);
    state().selectEntity(here!.id);

    render(<LinkEntityPickerDialog />);
    act(() => state().openLinkEntityPicker());
    expect(screen.getByText(/Linking "Cause here"/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Second' }));
    fireEvent.click(screen.getByRole('button', { name: /Link to Card two/ }));

    expect(state().linkEntityPickerOpen).toBe(false);
    const { docs } = state();
    expect(docs[home.id]?.entities[here!.id]?.links).toMatchObject([
      { docId: second.id, entityId: there!.id },
    ]);
    expect(docs[second.id]?.entities[there!.id]?.links).toMatchObject([
      { docId: home.id, entityId: here!.id },
    ]);
  });
});

describe('WhiteboardPasteDialog', () => {
  it('counts, creates one card per line as the chosen type, and starts empty next time', () => {
    render(<WhiteboardPasteDialog />);
    act(() => state().openWhiteboardPaste());
    const box = () => screen.getByLabelText<HTMLTextAreaElement>('Pasted content');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Import/ }).disabled).toBe(true);

    fireEvent.change(box(), { target: { value: '- One\n\n2. Two\n' } });
    fireEvent.change(screen.getByLabelText('Import as'), { target: { value: 'rootCause' } });
    expect(screen.getByText('2 entities will be created.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 entities' }));

    const made = Object.values(currentDoc(state()).entities);
    expect(made.map((e) => [e.title, e.type])).toEqual([
      ['One', 'rootCause'],
      ['Two', 'rootCause'],
    ]);
    expect(state().whiteboardPasteOpen).toBe(false);

    act(() => state().openWhiteboardPaste());
    expect(box().value).toBe('');
  });
});
