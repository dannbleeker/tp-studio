import clsx from 'clsx';
import { X } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useShallow } from 'zustand/shallow';
import { Field } from '@/components/inspector/Field';
import { MarkdownField } from '@/components/inspector/MarkdownField';
import { WarningsList } from '@/components/inspector/WarningsList';
import { TextInput } from '@/components/settings/formPrimitives';
import { Button } from '@/components/ui/Button';
import { SELECTED_BUTTON_CLASS, UNSELECTED_BUTTON_CLASS } from '@/components/ui/buttonClasses';
import { InsetCard } from '@/components/ui/InsetCard';
import { Modal } from '@/components/ui/Modal';
import { CLOUD_TYPES, cloudTypeLabel } from '@/domain/cloudType';
import { ecBreakHint } from '@/domain/ecGuiding';
import { diagramLabel } from '@/domain/entityPalettes';
import { type MethodStep, methodStepsFor } from '@/domain/methodChecklist';
import type { CloudType, DiagramType, SystemScope } from '@/domain/types';
import { validate } from '@/domain/validators';
import { useT } from '@/i18n/useT';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';

// Session 136 — CustomEntityClassesSection removed (feature dropped
// per Dann's usage feedback). Import gone; data layer still accepts
// the field for backward-compat reads of older docs but no UI lets
// users author them.

/**
 * Stable module-level fallbacks for the `useShallow` selector. Without
 * these, `s.doc.systemScope ?? {}` would return a fresh `{}` on every
 * store change, breaking `useShallow`'s reference comparison and looping
 * the component to "max update depth exceeded."
 */
const EMPTY_SCOPE: SystemScope = {};
const EMPTY_CHECKLIST: Record<string, boolean> = {};

/**
 * The seven System Scope prompts come from CRT Step 1 in "Thinking with
 * Flying Logic." They generalize across diagram types — every TOC tree
 * benefits from naming its goal, boundaries, and success measures up
 * front — so the section is universal rather than per-diagram.
 */
/**
 * Scope questions, in presentation order. Structure only — the label and
 * placeholder for each key live in the message catalogue under
 * `docInspector.scope`, so this list stays a pure ordering concern.
 */
const SYSTEM_SCOPE_KEYS = [
  'goal',
  'necessaryConditions',
  'successMeasures',
  'boundaries',
  'containingSystem',
  'interactingSystems',
  'inputsOutputs',
] as const satisfies readonly (keyof SystemScope)[];

export function DocumentInspector() {
  const t = useT();
  const d = t.docInspector;
  const open = useDocumentStore((s) => s.docSettingsOpen);
  const close = useDocumentStore((s) => s.closeDocSettings);
  const locked = useDocumentStore((s) => s.browseLocked);

  const {
    title,
    author,
    description,
    diagramType,
    entityCount,
    edgeCount,
    systemScope,
    methodChecklist,
    ecVerbalStyle,
    cloudType,
    performanceLow,
    performanceHigh,
    setTitle,
    setMeta,
    setSystemScope,
    setMethodStep,
    setECVerbalStyle,
    setCloudType,
    setPerformanceLow,
    setPerformanceHigh,
  } = useDocumentStore(
    useShallow((s) => ({
      title: currentDoc(s).title,
      author: currentDoc(s).author ?? '',
      description: currentDoc(s).description ?? '',
      diagramType: currentDoc(s).diagramType,
      entityCount: Object.keys(currentDoc(s).entities).length,
      edgeCount: Object.keys(currentDoc(s).edges).length,
      systemScope: currentDoc(s).systemScope ?? EMPTY_SCOPE,
      methodChecklist: currentDoc(s).methodChecklist ?? EMPTY_CHECKLIST,
      ecVerbalStyle: currentDoc(s).ecVerbalStyle ?? 'neutral',
      cloudType: currentDoc(s).cloudType,
      performanceLow: currentDoc(s).performanceLow ?? '',
      performanceHigh: currentDoc(s).performanceHigh ?? '',
      setTitle: s.setTitle,
      setMeta: s.setDocumentMeta,
      setSystemScope: s.setSystemScope,
      setMethodStep: s.setMethodStep,
      setECVerbalStyle: s.setECVerbalStyle,
      setCloudType: s.setCloudType,
      setPerformanceLow: s.setPerformanceLow,
      setPerformanceHigh: s.setPerformanceHigh,
    }))
  );

  const steps = methodStepsFor(t, diagramType);
  const doneCount = steps.filter((s) => methodChecklist[s.id] === true).length;

  // Session 181 — document-targeted CLR warnings (UDE count, missing negative
  // branch). They anchor on the diagram as a whole, so the selection-driven
  // inspector never shows them; this modal + the CLR walkthrough are their
  // homes. `validate` is fingerprint-cached, so this shares the canvas
  // inspector's result rather than re-running the rules.
  const doc = useDocumentStore((s) => currentDoc(s));
  const docWarnings = useMemo(
    () => (open ? validate(doc).filter((w) => w.target.kind === 'document') : []),
    [open, doc]
  );

  return (
    <Modal open={open} onDismiss={close} widthClass="max-w-md" labelledBy="doc-inspector-title">
      <header className="flex items-center justify-between border-neutral-200 border-b px-4 py-3 dark:border-neutral-800">
        <h2
          id="doc-inspector-title"
          className="font-semibold text-neutral-900 text-sm dark:text-neutral-100"
        >
          {d.heading}
        </h2>
        <Button variant="ghost" size="icon" onClick={close} aria-label={d.close}>
          <X className="h-4 w-4" />
        </Button>
      </header>

      <div className="max-h-[70vh] space-y-4 overflow-y-auto px-4 py-4">
        <Field label={d.title}>
          <TextInput value={title} onChange={setTitle} disabled={locked} />
        </Field>

        <Field label={d.author}>
          <TextInput
            value={author}
            placeholder={d.authorPlaceholder}
            onChange={(next) => setMeta({ author: next })}
            disabled={locked}
          />
        </Field>

        <MarkdownField
          label={d.description}
          value={description}
          onChange={(next) => setMeta({ description: next })}
          placeholder={d.descriptionPlaceholder}
          locked={locked}
        />

        {docWarnings.length > 0 && (
          <Field label={d.documentWarnings} as="group">
            <WarningsList warnings={docWarnings} />
          </Field>
        )}

        {/*
          System Scope — book-derived "Step 0" capture. Collapsed by default
          so the dialog opens with a glanceable summary rather than a wall
          of empty textareas. The `<details>` summary line shows how many
          questions are filled to give a sense of completeness.
        */}
        <InitiallyOpenDetails initiallyOpen={Object.keys(systemScope).length > 0}>
          <summary className="cursor-pointer select-none px-3 py-2 font-semibold text-neutral-600 text-xs uppercase tracking-wider dark:text-neutral-300">
            {d.systemScope}
            <span className="ml-2 font-normal text-neutral-400 normal-case tracking-normal">
              {d.scopeAnswered({
                answered: Object.keys(systemScope).length,
                total: SYSTEM_SCOPE_KEYS.length,
              })}
            </span>
          </summary>
          <div className="space-y-3 border-neutral-200 border-t px-3 py-3 dark:border-neutral-800">
            <p className="text-neutral-500 text-xs dark:text-neutral-400">{d.scopeIntro}</p>
            {SYSTEM_SCOPE_KEYS.map((key) => (
              <Field key={key} label={d.scope[key]}>
                <textarea
                  rows={2}
                  value={systemScope[key] ?? ''}
                  placeholder={d.scope[`${key}Placeholder`]}
                  onChange={(e) => setSystemScope({ [key]: e.target.value })}
                  disabled={locked}
                  className="w-full resize-y rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-neutral-700 text-sm outline-hidden focus:border-accent-400 focus:ring-1 focus:ring-accent-400 disabled:opacity-60 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200"
                />
              </Field>
            ))}
          </div>
        </InitiallyOpenDetails>

        {/*
          Performance frame (TP Basics gap #5) — optional gap-analysis anchors:
          where the measure sits now (low) and where you want it (high).
          Collapsed by default; auto-opens when either anchor is filled.
          General to every diagram type — a facilitation note, nothing keys
          off it. Mirrors the System Scope collapsible above.
        */}
        <InitiallyOpenDetails initiallyOpen={Boolean(performanceLow || performanceHigh)}>
          <summary className="cursor-pointer select-none px-3 py-2 font-semibold text-neutral-600 text-xs uppercase tracking-wider dark:text-neutral-300">
            {d.performanceFrame}
            <span className="ml-2 font-normal text-neutral-400 normal-case tracking-normal">
              {d.anchorsFilled({
                filled: [performanceLow, performanceHigh].filter((v) => v.trim().length > 0).length,
              })}
            </span>
          </summary>
          <div className="space-y-3 border-neutral-200 border-t px-3 py-3 dark:border-neutral-800">
            <p className="text-neutral-500 text-xs dark:text-neutral-400">{d.performanceIntro}</p>
            <Field label={d.performanceLow}>
              <textarea
                rows={2}
                value={performanceLow}
                placeholder={d.performanceLowPlaceholder}
                onChange={(e) => setPerformanceLow(e.target.value)}
                disabled={locked}
                className="w-full resize-y rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-neutral-700 text-sm outline-hidden focus:border-accent-400 focus:ring-1 focus:ring-accent-400 disabled:opacity-60 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200"
              />
            </Field>
            <Field label={d.performanceHigh}>
              <textarea
                rows={2}
                value={performanceHigh}
                placeholder={d.performanceHighPlaceholder}
                onChange={(e) => setPerformanceHigh(e.target.value)}
                disabled={locked}
                className="w-full resize-y rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-neutral-700 text-sm outline-hidden focus:border-accent-400 focus:ring-1 focus:ring-accent-400 disabled:opacity-60 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200"
              />
            </Field>
          </div>
        </InitiallyOpenDetails>

        {/*
          Method checklist — per-diagram canonical recipe. Auto-opens when
          any step is already checked so the user sees their progress on
          re-open. The list itself is rendered by `MethodChecklist` which
          reads the canonical step catalog from `methodChecklist.ts`.
        */}
        <InitiallyOpenDetails initiallyOpen={doneCount > 0}>
          <summary className="cursor-pointer select-none px-3 py-2 font-semibold text-neutral-600 text-xs uppercase tracking-wider dark:text-neutral-300">
            {d.methodChecklist}
            <span className="ml-2 font-normal text-neutral-400 normal-case tracking-normal">
              {d.stepsDone({
                done: doneCount,
                total: steps.length,
                diagram: diagramLabel(t, diagramType),
              })}
            </span>
          </summary>
          <div className="space-y-2 border-neutral-200 border-t px-3 py-3 dark:border-neutral-800">
            <p className="text-neutral-500 text-xs dark:text-neutral-400">{d.methodIntro}</p>
            <MethodChecklist
              diagramType={diagramType}
              checked={methodChecklist}
              locked={locked}
              onToggle={setMethodStep}
            />
          </div>
        </InitiallyOpenDetails>

        {diagramType === 'ec' && (
          <Field label={d.ecVerbalStyle}>
            <div className="grid grid-cols-2 gap-1.5 text-xs">
              {(
                [
                  { id: 'neutral' as const, label: d.ecNeutral },
                  { id: 'twoSided' as const, label: d.ecTwoSided },
                ] satisfies { id: 'neutral' | 'twoSided'; label: string }[]
              ).map((opt) => {
                const active = ecVerbalStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`ec-verbal-style-${opt.id}`}
                    disabled={locked}
                    onClick={() => setECVerbalStyle(opt.id)}
                    className={clsx(
                      'rounded-md border px-2 py-1.5 transition disabled:cursor-not-allowed disabled:opacity-60',
                      active ? SELECTED_BUTTON_CLASS : UNSELECTED_BUTTON_CLASS
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
              {d.ecVerbalStyleNote}
            </p>
          </Field>
        )}

        {diagramType === 'ec' && (
          <Field label={d.cloudType}>
            <select
              aria-label={d.cloudType}
              value={cloudType ?? ''}
              disabled={locked}
              onChange={(e) =>
                setCloudType(e.target.value === '' ? undefined : (e.target.value as CloudType))
              }
              className="w-full rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-neutral-700 text-sm outline-hidden focus:border-accent-400 focus:ring-1 focus:ring-accent-400 disabled:cursor-not-allowed disabled:opacity-60 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200"
            >
              <option value="">{d.cloudTypeUntyped}</option>
              {CLOUD_TYPES.map((ct) => (
                <option key={ct} value={ct}>
                  {cloudTypeLabel(t, ct)}
                </option>
              ))}
            </select>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
              {d.cloudTypeNote}
            </p>
            {/* Session 206 — Cohen's per-type "best arrow to break" hint used to live
                only in the creation wizard's completion panel, so it vanished the
                moment the wizard closed — the same failure mode the guiding questions
                had before Session 197 lifted them into the inspector. Breaking the
                cloud is what you do AFTER building it, while working the assumptions,
                which is exactly when the hint was gone. Read-only, derived from
                `cloudType`; nothing is stored. */}
            {cloudType && (
              <InsetCard
                tone="amber"
                role="note"
                aria-label={d.bestArrowToBreak}
                data-component="ec-break-hint"
                className="mt-2"
              >
                <p className="mb-1 font-semibold text-[10px] text-amber-700 uppercase tracking-wider dark:text-amber-300">
                  {d.bestArrowToBreak}
                </p>
                <p className="leading-snug">{ecBreakHint(t, cloudType)}</p>
              </InsetCard>
            )}
          </Field>
        )}

        <dl className="rounded-md border border-neutral-200 bg-neutral-50 p-3 text-xs dark:border-neutral-800 dark:bg-neutral-900">
          <Stat label={d.statType} value={diagramLabel(t, diagramType)} />
          <div className="mt-2 grid grid-cols-2 gap-3 text-center">
            <Stat label={d.statEntities} value={String(entityCount)} center />
            <Stat label={d.statEdges} value={String(edgeCount)} center />
          </div>
        </dl>
      </div>
    </Modal>
  );
}

function MethodChecklist({
  diagramType,
  checked,
  locked,
  onToggle,
}: {
  diagramType: DiagramType;
  checked: Record<string, boolean>;
  locked: boolean;
  onToggle: (stepId: string, done: boolean) => void;
}) {
  const t = useT();
  const d = t.docInspector;
  const steps: MethodStep[] = methodStepsFor(t, diagramType);
  return (
    <ol className="flex flex-col gap-1.5">
      {steps.map((step, idx) => {
        const done = checked[step.id] === true;
        return (
          <li
            key={step.id}
            className="flex items-start gap-2 rounded-md border border-neutral-200 bg-white px-2 py-1.5 dark:border-neutral-800 dark:bg-neutral-900"
          >
            <input
              id={`method-${step.id}`}
              type="checkbox"
              className="mt-0.5"
              checked={done}
              disabled={locked}
              onChange={(e) => onToggle(step.id, e.target.checked)}
            />
            <label htmlFor={`method-${step.id}`} className="flex-1 cursor-pointer">
              <span
                className={`text-sm ${
                  done
                    ? 'text-neutral-400 line-through dark:text-neutral-500'
                    : 'text-neutral-800 dark:text-neutral-100'
                }`}
              >
                {d.methodStep({ n: idx + 1, label: step.label })}
              </span>
              {step.hint && (
                <span className="mt-0.5 block text-neutral-500 text-xs dark:text-neutral-400">
                  {step.hint}
                </span>
              )}
            </label>
          </li>
        );
      })}
    </ol>
  );
}

function Stat({
  label,
  value,
  center = false,
}: {
  label: string;
  value: string;
  center?: boolean;
}) {
  return (
    <div className={center ? 'flex flex-col items-center gap-0.5' : 'flex flex-col gap-0.5'}>
      <dt className="font-semibold text-[10px] text-neutral-500 uppercase tracking-wider dark:text-neutral-400">
        {label}
      </dt>
      <dd className="text-neutral-800 text-sm dark:text-neutral-100">{value}</dd>
    </div>
  );
}

/** A `<details>` whose open state is decided once, when the dialog opens. A
 *  live-derived `open` snapped the section shut under the cursor as soon as the
 *  user emptied its last field. */
function InitiallyOpenDetails({
  initiallyOpen,
  children,
}: {
  initiallyOpen: boolean;
  children: ReactNode;
}) {
  const [open] = useState(initiallyOpen);
  return (
    <details className="rounded-md border border-neutral-200 dark:border-neutral-800" open={open}>
      {children}
    </details>
  );
}
