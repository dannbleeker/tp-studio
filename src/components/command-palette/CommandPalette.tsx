import clsx from 'clsx';
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import { paletteScore } from '@/domain/paletteScore';
import { findMatches } from '@/domain/search';
import { paletteKbdForCommand } from '@/domain/shortcuts';
import { isImeComposing } from '@/hooks/keyboardUtils';
import { useDelayedFocus } from '@/hooks/useDelayedFocus';
import { jumpToEntity } from '@/services/jumpToEntity';
import { getRecentCommandIds, recordRecentCommand } from '@/services/storage/recentCommands';
import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';
import { Modal } from '../ui/Modal';
import { iconForCommandId } from './commandIcons';
import { COMMANDS, type Command } from './commands';
import type { CommandGroup } from './commands/types';
import { EDIT_SUBGROUP, sortEditItems } from './editSubgroups';

/**
 * Order in which section headers appear when the palette is unfiltered.
 * Follows user mental model: bring docs in → mutate → look around →
 * inspect/validate → send out → learn. A command whose `group` isn't in
 * this list falls through to the end (defensive; the type union should
 * make that impossible).
 */
const GROUP_ORDER: CommandGroup[] = ['File', 'Edit', 'View', 'Review', 'Export', 'Help'];

/**
 * Stable id→command lookup. `COMMANDS` is a module constant, so this Map is
 * built once at import time instead of re-allocated inside `recentCommands`
 * on every keystroke / recent-list change.
 */
const COMMANDS_BY_ID = new Map(COMMANDS.map((c) => [c.id, c]));

export function CommandPalette() {
  const open = useDocumentStore((s) => s.paletteOpen);
  const initialQuery = useDocumentStore((s) => s.paletteInitialQuery);
  const close = useDocumentStore((s) => s.closePalette);
  const doc = useDocumentStore((s) => currentDoc(s));
  const store = useDocumentStore;

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Stable ids for the ARIA combobox/listbox wiring — the focused input points
  // at the active option via aria-controls + aria-activedescendant.
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (idx: number) => `${baseId}-opt-${idx}`;
  // Session 88 (S17) — snapshot the recent-command id list on every
  // open. We don't subscribe; the list is small and only the active
  // tab needs to see it. Re-snapping on open means a command run in
  // a previous open shows up the next time the palette opens.
  const [recentIds, setRecentIds] = useState<string[]>([]);

  /**
   * Filtered + ordered command list.
   *
   *   - **No query** → group by `cmd.group` in `GROUP_ORDER` and emit section
   *     headers between groups. Within each group, commands keep their
   *     definition order (which the per-file `*Commands` arrays control).
   *   - **Query set** → flatten by paletteScore so the top match is always
   *     at row 0. Headers would lie when the best match jumps groups, so
   *     they're suppressed here.
   */
  const filtered = useMemo(() => {
    // Session 195 — `hidden` commands are excluded from the browse view but
    // participate in query matching (via label OR keywords) like any other
    // command. Deliberately NOT filtered from Recent below: once discovered,
    // an easter egg re-surfaces there — that's the reward.
    if (!query) return COMMANDS.filter((c) => c.hidden !== true);
    const scored = COMMANDS.map((c) => ({
      c,
      s: Math.max(
        paletteScore(c.label, query),
        ...(c.keywords ?? []).map((k) => paletteScore(k, query))
      ),
    }))
      .filter(({ s }) => s >= 0)
      .sort((a, b) => b.s - a.s)
      .map(({ c }) => c);
    // "Go to…" rows: the prominent palette field is the most discoverable
    // navigation surface, so a typed entity/group title should jump there
    // instead of returning "No matches". Synthetic Commands (id `goto:<id>`)
    // flow through the existing render / keyboard / ARIA machinery unchanged;
    // their run() delegates to the shared `jumpToEntity` helper (same path the
    // Find panel uses, so the two can't drift). Capped so a broad query can't
    // flood the command matches. Title matches only — description hits would be
    // noisy targets. Deduped by object id.
    const seen = new Set<string>();
    const jumps: Command[] = [];
    for (const m of findMatches(doc, query)) {
      if ((m.kind !== 'entity' && m.kind !== 'group') || m.field !== 'title') continue;
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      jumps.push({
        id: `goto:${m.id}`,
        label: `Go to: ${m.preview}`,
        group: 'View',
        run: () => jumpToEntity(m.id),
      });
      if (jumps.length >= 8) break;
    }
    return [...scored, ...jumps];
  }, [query, doc]);

  /**
   * Session 88 (S17) — recent commands rendered above the per-group
   * sections in the unfiltered view. Filter out any id that's no
   * longer a real command (id renames / removals between sessions)
   * so the row doesn't render a dead label.
   *
   * Returns the resolved Command list (most-recent first) or an
   * empty array if there's nothing to show.
   */
  const recentCommands = useMemo<Command[]>(() => {
    if (query) return [];
    if (recentIds.length === 0) return [];
    const list: Command[] = [];
    for (const id of recentIds) {
      const cmd = COMMANDS_BY_ID.get(id);
      if (cmd) list.push(cmd);
    }
    return list;
  }, [query, recentIds]);

  /**
   * Group the filtered list by `cmd.group` in `GROUP_ORDER` for the
   * unfiltered render. Returns `null` (single flat section, no headers)
   * when a query is active so the score sort isn't broken up.
   */
  const sections = useMemo((): { group: CommandGroup; items: Command[] }[] | null => {
    if (query) return null;
    const byGroup = new Map<CommandGroup, Command[]>();
    for (const cmd of filtered) {
      const bucket = byGroup.get(cmd.group);
      if (bucket) bucket.push(cmd);
      else byGroup.set(cmd.group, [cmd]);
    }
    const ordered: { group: CommandGroup; items: Command[] }[] = [];
    for (const g of GROUP_ORDER) {
      const items = byGroup.get(g);
      if (items && items.length > 0) {
        // The big `Edit` group lays out under sub-headers (see render); order
        // its items by sub-section so the headers break the list cleanly.
        ordered.push({ group: g, items: g === 'Edit' ? sortEditItems(items) : items });
      }
    }
    return ordered;
  }, [query, filtered]);

  useEffect(() => {
    if (!open) return undefined;
    setQuery(initialQuery);
    setActiveIndex(0);
    // Snapshot recents on open so a command run since the previous
    // open is visible. Reading from localStorage is cheap.
    setRecentIds(getRecentCommandIds());
  }, [open, initialQuery]);
  // Session 130 — autofocus extracted into `useDelayedFocus`. Same
  // contract as before (next-macrotask `.focus()` once the dialog has
  // mounted) but shared across three dialogs instead of inlined per
  // call site.
  useDelayedFocus(inputRef, open);

  // Session 88 (S17) — the visible row order when no query is set:
  //   [recent commands] + [unfiltered grouped sections]
  // The active-index arrow-key handler needs a flat list to walk;
  // we build it once per render so the index→command mapping is
  // unambiguous regardless of which section a row appears in.
  const flatList = useMemo<Command[]>(() => {
    if (sections === null) return filtered;
    const rows: Command[] = [];
    for (const cmd of recentCommands) rows.push(cmd);
    for (const section of sections) for (const cmd of section.items) rows.push(cmd);
    return rows;
  }, [filtered, sections, recentCommands]);

  useEffect(() => {
    if (activeIndex >= flatList.length) setActiveIndex(0);
  }, [flatList.length, activeIndex]);

  const runCommand = (cmd: Command): void => {
    // Record before close — close clears state we'd otherwise rely on.
    recordRecentCommand(cmd.id);
    close();
    cmd.run(store.getState());
  };

  const runActive = () => {
    const cmd = flatList[activeIndex];
    if (!cmd) return;
    runCommand(cmd);
  };

  /**
   * Render one command row. The active row's index drives the violet
   * highlight + arrow-key target; mouse movement snaps the active index to
   * the hovered row so keyboard and mouse don't fight over the cursor.
   *
   * The `idx` parameter is the index into the *flat* list (above) so
   * `runActive` and the arrow-key handler keep working unchanged
   * whether or not the list is currently sectioned.
   *
   * Session 88 (S16) — optional icon at the left. Icons are looked
   * up by command id from a central map (commandIcons.ts), not by
   * per-command annotation, so the visual identity stays auditable
   * in one place.
   */
  const renderRow = (cmd: Command, idx: number, keyScope: string) => {
    const kbd = paletteKbdForCommand(cmd.id);
    const Icon = iconForCommandId(cmd.id);
    // Session 135 / Perf #6 — stable key from the render context +
    // command id rather than the flat row index. The same command id
    // can appear twice in the flat list (a recent command also shows in
    // its group section), so the id alone isn't unique — but it's unique
    // *within* a scope ('flat' / 'recent' / the group name), and stable
    // across filter/reorder so React reconciles rows instead of
    // rebuilding them.
    return (
      <div key={`${keyScope}:${cmd.id}`}>
        <button
          type="button"
          id={optionId(idx)}
          role="option"
          aria-selected={idx === activeIndex}
          className={clsx(
            'flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm transition',
            idx === activeIndex
              ? 'bg-accent-50 text-accent-900 dark:bg-accent-950/50 dark:text-accent-200'
              : 'text-neutral-700 hover:bg-neutral-50 dark:text-neutral-200 dark:hover:bg-neutral-900'
          )}
          // `move`, not `enter`: a row that appears under a resting pointer also
          // fires `enter`, and took the highlight from the best match.
          onMouseMove={() => setActiveIndex(idx)}
          onClick={() => runCommand(cmd)}
        >
          <span className="flex items-center gap-2">
            {Icon ? (
              <Icon
                className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500"
                aria-hidden
              />
            ) : (
              <span className="h-3.5 w-3.5 shrink-0" aria-hidden />
            )}
            <span>{cmd.label}</span>
          </span>
          {kbd && (
            <kbd className="rounded-sm border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400">
              {kbd}
            </kbd>
          )}
        </button>
      </div>
    );
  };

  return (
    <Modal open={open} onDismiss={close} align="top" widthClass="max-w-lg">
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-controls={listboxId}
        aria-expanded={flatList.length > 0}
        aria-activedescendant={flatList.length > 0 ? optionId(activeIndex) : undefined}
        aria-autocomplete="list"
        aria-label="Command search"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          // New results: Enter runs the best match, not whatever row the old
          // highlight's index lands on.
          setActiveIndex(0);
        }}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((i) => Math.min(flatList.length - 1, i + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((i) => Math.max(0, i - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            runActive();
          }
        }}
        placeholder="Type a command…"
        className="w-full border-neutral-200 border-b bg-transparent px-4 py-3 text-neutral-900 text-sm outline-hidden placeholder:text-neutral-400 dark:border-neutral-800 dark:text-neutral-100"
      />
      <div
        id={listboxId}
        role="listbox"
        aria-label="Commands"
        className="max-h-[60vh] overflow-y-auto py-1.5"
      >
        {flatList.length === 0 && (
          <div role="presentation" className="px-4 py-3 text-neutral-500 text-sm">
            No matches.
          </div>
        )}
        {sections === null
          ? // Filtered view: flat, sorted by score.
            filtered.map((cmd, idx) => renderRow(cmd, idx, 'flat'))
          : (() => {
              // Unfiltered view: recents (if any) + per-group sections.
              // The running `flatIdx` keeps the row's index in sync
              // with the `flatList` indices so the active-row arrow
              // keys continue to work across section boundaries.
              let flatIdx = 0;
              return (
                <>
                  {/* Session 88 (S17) — Recent section. Sticky-top
                      so the affordance is consistent regardless of
                      the rest of the palette's length. Hidden when
                      empty (no signal yet) or when the user starts
                      typing (filtered view takes over). */}
                  {recentCommands.length > 0 && (
                    <Fragment key="recent-section">
                      <div
                        role="presentation"
                        className="select-none px-4 pt-3 pb-1 font-semibold text-[10px] text-violet-500 uppercase tracking-wider dark:text-violet-400"
                      >
                        Recent
                      </div>
                      {recentCommands.map((cmd) => renderRow(cmd, flatIdx++, 'recent'))}
                    </Fragment>
                  )}
                  {sections.map((section) => (
                    <Fragment key={section.group}>
                      {/* Session 87 (S4) — `aria-hidden` removed so screen
                          readers announce category transitions when the user
                          walks the unfiltered palette. `role="presentation"`
                          keeps the header out of the listbox's option set for
                          assistive tech without hiding it from the
                          accessibility tree entirely. */}
                      <div
                        role="presentation"
                        className="select-none px-4 pt-3 pb-1 font-semibold text-[10px] text-neutral-400 uppercase tracking-wider dark:text-neutral-500"
                      >
                        {section.group}
                      </div>
                      {section.items.map((cmd, i) => {
                        // Edit-group rows break under sub-headers; other
                        // groups render flat. The sub-header shows on the
                        // first command of each sub-section.
                        const sub = section.group === 'Edit' ? EDIT_SUBGROUP[cmd.id] : undefined;
                        const prevId = i > 0 ? section.items[i - 1]?.id : undefined;
                        const prevSub =
                          section.group === 'Edit' && prevId ? EDIT_SUBGROUP[prevId] : undefined;
                        const row = renderRow(cmd, flatIdx++, section.group);
                        if (sub && sub !== prevSub) {
                          return (
                            <Fragment key={`sub:${section.group}:${cmd.id}`}>
                              <div
                                role="presentation"
                                data-subheader=""
                                className="select-none px-4 pt-2 pb-0.5 pl-6 font-medium text-[9px] text-neutral-400 uppercase tracking-wide dark:text-neutral-500"
                              >
                                {sub}
                              </div>
                              {row}
                            </Fragment>
                          );
                        }
                        return row;
                      })}
                    </Fragment>
                  ))}
                </>
              );
            })()}
      </div>
    </Modal>
  );
}
