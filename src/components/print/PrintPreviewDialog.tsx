import clsx from 'clsx';
import { AlertTriangle, FileDown, Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DIAGRAM_TYPE_LABEL } from '@/domain/entityTypeMeta';
import { structuralEntities } from '@/domain/graph';
import { buildReasoningSentences } from '@/domain/reasoningExport';
import type { TPDocument } from '@/domain/types';
import { getCanvasNodes } from '@/services/canvasRef';
import { exportToVectorPdf } from '@/services/exporters/pdfExport';
import { hasUnprintablePdfChars } from '@/services/exporters/pdfShared';
import { log } from '@/services/logger';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import type { PrintOrientation, PrintPaper, PrintScale } from '@/store/uiSlice/types';
import { TextInput } from '../settings/formPrimitives';
import { Button } from '../ui/Button';
import { SELECTED_BUTTON_CLASS, UNSELECTED_BUTTON_CLASS } from '../ui/buttonClasses';
import { LargeDialog } from '../ui/LargeDialog';
import { EYEBROW } from '../ui/textClasses';
import { MODE_HINT, MODE_LABEL, ModeThumbnail, type PrintMode } from './PrintModeThumbnail';

/**
 * Session 77 / brief §10 — Print preview dialog.
 *
 * Surfaces the print mode + options before handing off to
 * `window.print()`. Sets two body-level classes that `print.css`
 * branches on:
 *
 *   - `print-mode-standard` / `print-mode-workshop` /
 *     `print-mode-inksaving` — selects the visual treatment.
 *   - `print-include-appendix` — when set, the printed output includes
 *     a numbered annotation appendix after the diagram.
 *
 * Header + footer text supports five merge fields: `{title}`,
 * `{date}`, `{author}`, `{pageNumber}`, `{pageCount}`,
 * `{diagramType}`. The fields are resolved at print time (the doc
 * title / author / date / type are static; pageNumber / pageCount
 * come from the browser's running headers if available, but the most
 * portable behaviour is to render a printed header/footer band INSIDE
 * the document and let the browser's own running-headers handle the
 * page-N-of-M case).
 */

// Session 135 — print-mode presentation (type / labels / hints /
// thumbnails) extracted to `PrintModeThumbnail.tsx` (file split).

const setBodyPrintMode = (
  mode: PrintMode,
  includeAppendix: boolean,
  selectionOnly: boolean,
  includeReasoning: boolean
): void => {
  if (typeof document === 'undefined') return;
  const body = document.body;
  body.classList.remove('print-mode-standard', 'print-mode-workshop', 'print-mode-inksaving');
  body.classList.add(`print-mode-${mode}`);
  body.classList.toggle('print-include-appendix', includeAppendix);
  body.classList.toggle('print-selection-only', selectionOnly);
  body.classList.toggle('print-include-reasoning', includeReasoning);
};

const clearBodyPrintMode = (): void => {
  if (typeof document === 'undefined') return;
  const body = document.body;
  body.classList.remove(
    'print-mode-standard',
    'print-mode-workshop',
    'print-mode-inksaving',
    'print-include-appendix',
    'print-selection-only',
    'print-include-reasoning'
  );
};

const resolveMergeFields = (template: string, doc: TPDocument): string => {
  const date = new Date().toISOString().slice(0, 10);
  // Session 87 (S2) — `{pageNumber}` / `{pageCount}` removed from the
  // resolver. Pre-fix, they silently stripped to empty (browsers
  // control running headers, not app JS) but the help text claimed
  // they worked, so a user typing them saw the literal placeholder
  // vanish without explanation. The help-text row also no longer
  // lists them.
  // One pass with a function replacer: a title or author containing `$&`/`$$`
  // is not read as a replacement pattern, nor re-expanded as a merge field.
  const fields: Record<string, string> = {
    '{title}': doc.title || 'Untitled',
    '{date}': date,
    '{author}': doc.author ?? '',
    '{diagramType}': DIAGRAM_TYPE_LABEL[doc.diagramType],
  };
  return template.replace(/\{(?:title|date|author|diagramType)\}/g, (m) => fields[m] ?? m);
};

type SegOption = { value: string; label: string };
const SIZE_OPTIONS: readonly SegOption[] = [
  { value: 'a4', label: 'A4' },
  { value: 'letter', label: 'Letter' },
];
const ORIENTATION_OPTIONS: readonly SegOption[] = [
  { value: 'portrait', label: 'Portrait' },
  { value: 'landscape', label: 'Landscape' },
];
const SCALE_OPTIONS: readonly SegOption[] = [
  { value: 'fit-page', label: 'Fit page' },
  { value: 'fit-width', label: 'Fit width' },
];

/** Compact segmented control for the page-setup fields. */
function Segmented(props: {
  label: string;
  value: string;
  options: readonly SegOption[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] text-neutral-500 dark:text-neutral-400">{props.label}</span>
      <div className="flex gap-1">
        {props.options.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => props.onChange(o.value)}
            className={clsx(
              'flex-1 rounded-md border px-2 py-1.5 font-medium text-xs transition',
              props.value === o.value ? SELECTED_BUTTON_CLASS : UNSELECTED_BUTTON_CLASS
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function PrintPreviewDialog() {
  const open = useDocumentStore((s) => s.printOpen);
  const close = useDocumentStore((s) => s.closePrintPreview);
  const doc = useDocumentStore((s) => currentDoc(s));
  const selection = useDocumentStore((s) => s.selection);
  const showToast = useDocumentStore((s) => s.showToast);
  const printLayout = useDocumentStore((s) => s.printLayout);
  const setPrintLayout = useDocumentStore((s) => s.setPrintLayout);

  const [mode, setMode] = useState<PrintMode>('standard');
  const [includeAppendix, setIncludeAppendix] = useState(false);
  const [includeReasoning, setIncludeReasoning] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  // Session 79 / brief §10 — "Print selection only" toggle. Only
  // surfaced when something is selected; otherwise the option is
  // disabled with a hint.
  const [selectionOnly, setSelectionOnly] = useState(false);
  const [headerTemplate, setHeaderTemplate] = useState('{title} · {diagramType}');
  const [footerTemplate, setFooterTemplate] = useState('Exported {date} · TP Studio');

  const hasSelection =
    (selection.kind === 'entities' || selection.kind === 'edges') && selection.ids.length > 0;
  // Reset the selection-only flag when the selection vanishes —
  // printing "selection only" with no selection would print
  // nothing.
  useEffect(() => {
    if (!hasSelection && selectionOnly) setSelectionOnly(false);
  }, [hasSelection, selectionOnly]);

  // Keep the body-mode class in sync with the chosen mode while the
  // dialog is open. The classes only affect `@media print` rules, so
  // the canvas behind the dialog isn't visually disturbed.
  useEffect(() => {
    if (open) setBodyPrintMode(mode, includeAppendix, selectionOnly, includeReasoning);
    else clearBodyPrintMode();
    return clearBodyPrintMode;
  }, [open, mode, includeAppendix, selectionOnly, includeReasoning]);

  // Stash the resolved header/footer text into `data-` attributes
  // print.css reads via `content: attr(...)`. Easier than injecting
  // DOM nodes for the printed header.
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    document.body.dataset.printHeader = resolveMergeFields(headerTemplate, doc);
    document.body.dataset.printFooter = resolveMergeFields(footerTemplate, doc);
    return () => {
      if (typeof document === 'undefined') return;
      delete document.body.dataset.printHeader;
      delete document.body.dataset.printFooter;
    };
  }, [open, headerTemplate, footerTemplate, doc]);

  if (!open) return null;

  const handlePrint = (): void => {
    // window.print is synchronous in spec but asynchronous in
    // practice — the dialog stays open during the print preview;
    // closing it after the call is correct.
    window.print();
    close();
  };

  // Session 80 / brief §8.1 + §8.6 + §8.8 — direct PDF download.
  // Snapshots the live canvas as a PNG, lays it out with jspdf, and
  // triggers a file download. Multi-page when the diagram exceeds one
  // page-height; appendix appended afterward when the toggle is on.
  const handleVectorPdf = async (): Promise<void> => {
    if (pdfBusy) return;
    setPdfBusy(true);
    let succeeded = false;
    try {
      const nodes = getCanvasNodes();
      // "Selection only": the capture drops everything else. The node list only
      // sets the bounds, so a selected edge contributes its two endpoints.
      const selectedIds =
        selectionOnly && hasSelection ? new Set<string>(selection.ids) : undefined;
      const boundIds = new Set(selectedIds);
      for (const id of selectedIds ?? []) {
        const edge = doc.edges[id];
        if (edge) boundIds.add(edge.sourceId).add(edge.targetId);
      }
      const filtered = selectedIds ? nodes.filter((n) => boundIds.has(n.id)) : nodes;
      const ok = await exportToVectorPdf(doc, filtered, {
        pageSize: printLayout.paper,
        orientation: printLayout.orientation,
        mode,
        ...(selectedIds && { selectedIds }),
        includeAppendix,
        includeReasoning,
        includeLegend: printLayout.showLegend,
        header: resolveMergeFields(headerTemplate, doc),
        footer: resolveMergeFields(footerTemplate, doc),
      });
      if (!ok) {
        showToast('info', 'Nothing to export — add some entities first.');
        return;
      }
      showToast('success', 'PDF saved.');
      succeeded = true;
    } catch (err) {
      log.error('vector-pdf-export-failed', err);
      showToast(
        'error',
        `PDF export failed: ${err instanceof Error ? err.message : 'unknown error'}`
      );
    } finally {
      setPdfBusy(false);
    }
    // Close only after the busy-state reset is committed — close() unmounts this
    // dialog, so calling setPdfBusy after it would setState on a dead component.
    if (succeeded) close();
  };

  const annotationCount = structuralEntities(doc).filter((e) => e.description).length;
  const reasoningCount = buildReasoningSentences(doc).length;

  // Session 193 — the PDF's text renders through jsPDF's built-in Latin-1
  // fonts, so scan the text that lands in it (entity titles + descriptions,
  // plus the resolved header/footer) and warn when any character falls
  // outside that range. Browser print uses system fonts, so this caution is
  // scoped to the "Save as PDF" path only.
  const pdfHasUnprintable = hasUnprintablePdfChars(
    [
      ...structuralEntities(doc).flatMap((e) => [e.title, e.description ?? '']),
      resolveMergeFields(headerTemplate, doc),
      resolveMergeFields(footerTemplate, doc),
    ].join('\n')
  );

  return (
    <LargeDialog
      open={open}
      onClose={close}
      title="Print / Save as PDF"
      closeAriaLabel="Close print preview"
      widthClass="w-[min(640px,92vw)]"
    >
      <div className="flex flex-col gap-3">
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className={EYEBROW}>Mode</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(['standard', 'workshop', 'inksaving'] satisfies PrintMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={clsx(
                  // Design audit #5 — was paired with `_PLAIN` (no text
                  // colour), fading the unselected MODE_LABEL on dark.
                  'flex flex-col items-start gap-1.5 rounded-md border px-3 py-2 text-left text-xs transition',
                  mode === m ? SELECTED_BUTTON_CLASS : UNSELECTED_BUTTON_CLASS
                )}
              >
                {/* Session 88 (S20) — inline mode thumbnail. The
                      previews telegraph each mode's visual style
                      (colour stripes / bold high-contrast / no fills)
                      before the user commits. */}
                <ModeThumbnail mode={m} />
                <div className="font-medium">{MODE_LABEL[m]}</div>
              </button>
            ))}
          </div>
          <p className="text-[11px] text-neutral-500 italic dark:text-neutral-400">
            {MODE_HINT[mode]}
          </p>
        </fieldset>

        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className={EYEBROW}>Page setup</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Segmented
              label="Size"
              value={printLayout.paper}
              options={SIZE_OPTIONS}
              onChange={(v) => setPrintLayout({ paper: v as PrintPaper })}
            />
            <Segmented
              label="Orientation"
              value={printLayout.orientation}
              options={ORIENTATION_OPTIONS}
              onChange={(v) => setPrintLayout({ orientation: v as PrintOrientation })}
            />
            <Segmented
              label="Scale"
              value={printLayout.scale}
              options={SCALE_OPTIONS}
              onChange={(v) => setPrintLayout({ scale: v as PrintScale })}
            />
          </div>
          <p className="text-[11px] text-neutral-500 italic dark:text-neutral-400">
            {printLayout.scale === 'fit-width'
              ? 'Browser print (Ctrl+P) scales to the page width and flows across pages — nodes may split at page edges. Size + orientation also apply to Save as PDF.'
              : 'Browser print (Ctrl+P) fits the whole diagram on one page. Size + orientation also apply to Save as PDF.'}
          </p>
        </fieldset>

        <label className="flex items-start gap-2 text-xs">
          <input
            type="checkbox"
            checked={printLayout.showLegend}
            onChange={(e) => setPrintLayout({ showLegend: e.target.checked })}
            className="mt-0.5"
          />
          <span>
            Include <b>how-to-read legend</b>{' '}
            <span className="text-neutral-500 dark:text-neutral-400">
              — a one-line reading rule for this diagram type, printed under the title (applied to
              Save as PDF and a bare Ctrl/Cmd+P too).
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2 text-xs">
          <input
            type="checkbox"
            checked={includeAppendix}
            onChange={(e) => setIncludeAppendix(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            Include <b>annotation appendix</b>{' '}
            <span className="text-neutral-500 dark:text-neutral-400">
              ({annotationCount} entit{annotationCount === 1 ? 'y' : 'ies'} with descriptions)
            </span>{' '}
            — a numbered list of every entity's description rendered after the diagram.
          </span>
        </label>

        <label className="flex items-start gap-2 text-xs">
          <input
            type="checkbox"
            checked={includeReasoning}
            onChange={(e) => setIncludeReasoning(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            Include <b>reasoning narrative</b>{' '}
            <span className="text-neutral-500 dark:text-neutral-400">
              ({reasoningCount} step{reasoningCount === 1 ? '' : 's'})
            </span>{' '}
            — the cause→effect read-out, one sentence per link in reading order.
          </span>
        </label>

        <label className="flex items-start gap-2 text-xs">
          <input
            type="checkbox"
            checked={selectionOnly}
            onChange={(e) => setSelectionOnly(e.target.checked)}
            disabled={!hasSelection}
            className="mt-0.5 disabled:opacity-40"
          />
          <span className={hasSelection ? '' : 'opacity-60'}>
            <b>Print selection only</b>{' '}
            <span className="text-neutral-500 dark:text-neutral-400">
              {hasSelection
                ? '— only the entities + edges currently selected on the canvas will print.'
                : '(select one or more entities / edges first to enable this)'}
            </span>
          </span>
        </label>

        <label htmlFor="print-header-template" className="flex flex-col gap-1 text-xs">
          <span className="text-neutral-600 dark:text-neutral-300">
            Header template — merge fields: <code>{'{title}'}</code> <code>{'{date}'}</code>{' '}
            <code>{'{author}'}</code> <code>{'{diagramType}'}</code>
          </span>
          <TextInput
            id="print-header-template"
            value={headerTemplate}
            onChange={setHeaderTemplate}
            size="sm"
          />
          <span className="text-[10px] text-neutral-500 italic dark:text-neutral-400">
            Preview: {resolveMergeFields(headerTemplate, doc) || '(empty)'}
          </span>
        </label>

        <label htmlFor="print-footer-template" className="flex flex-col gap-1 text-xs">
          {/* Session 87 (S7) — surfaced the merge-field row above the
                input, matching the Header field's pattern. Same fields
                apply to both header and footer; documenting once at
                the header and leaving the footer label bare misled
                users into thinking footer had a different set. */}
          <span className="text-neutral-600 dark:text-neutral-300">
            Footer template — merge fields: <code>{'{title}'}</code> <code>{'{date}'}</code>{' '}
            <code>{'{author}'}</code> <code>{'{diagramType}'}</code>
          </span>
          <TextInput
            id="print-footer-template"
            value={footerTemplate}
            onChange={setFooterTemplate}
            size="sm"
          />
          <span className="text-[10px] text-neutral-500 italic dark:text-neutral-400">
            Preview: {resolveMergeFields(footerTemplate, doc) || '(empty)'}
          </span>
        </label>
      </div>

      {pdfHasUnprintable && (
        <p className="mt-3 flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>
            This diagram contains characters outside the Latin-1 range (e.g. a non-Latin script).{' '}
            <b>Save as PDF</b> uses built-in fonts that can't render them, so they lose their
            accents or print as "?". For full Unicode, use <b>Open print dialog</b> and pick "Save
            as PDF" there.
          </span>
        </p>
      )}

      <footer className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button variant="ghost" onClick={handlePrint}>
          <Printer className="h-3.5 w-3.5" />
          Open print dialog
        </Button>
        <Button
          variant="primary"
          onClick={handleVectorPdf}
          disabled={pdfBusy}
          aria-label="Save as PDF"
        >
          <FileDown className="h-3.5 w-3.5" />
          {pdfBusy ? 'Saving…' : 'Save as PDF'}
        </Button>
      </footer>
    </LargeDialog>
  );
}
