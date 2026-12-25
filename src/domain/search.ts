import type { TPDocument } from './types';

export type Match = {
  /** What kind of object the match lives on. */
  kind: 'entity' | 'edge' | 'group' | 'assumption' | 'comment';
  /** The id of that object. */
  id: string;
  /** Which field on the object matched. */
  field: 'title' | 'description' | 'label' | 'text' | 'body';
  /** A short rendered preview of the matched text. */
  preview: string;
  /** For entity matches, the entity's `type` — lets the UI show a type badge
   *  and drives "select all of type" without a second doc lookup. Absent on
   *  non-entity matches. */
  entityType?: string;
};

export type SearchOptions = {
  /** Match `query` as a regex pattern. Invalid regex returns no matches. */
  regex?: boolean;
  /** Case-sensitive comparison. */
  caseSensitive?: boolean;
  /** Whole-word matching. */
  wholeWord?: boolean;
};

const PREVIEW_MAX = 80;

const buildMatcher = (
  query: string,
  opts: SearchOptions
): { test: (haystack: string) => boolean } | null => {
  if (!query) return null;
  const flags = opts.caseSensitive ? '' : 'i';
  try {
    if (opts.regex) {
      // Detect `/pattern/flags` form for power users; otherwise treat as
      // raw pattern with our flags.
      const slashMatch = /^\/(.+)\/([a-z]*)$/.exec(query);
      const pattern = slashMatch ? slashMatch[1]! : query;
      // `g` / `y` make `test` stateful (lastIndex), skipping later haystacks.
      let userFlags = (slashMatch?.[2] ?? '').replace(/[gy]/g, '');
      // Slash flags add to the case toggle rather than silently replacing it.
      if (flags === 'i' && !userFlags.includes('i')) userFlags += 'i';
      const re = new RegExp(pattern, userFlags);
      return { test: (h) => re.test(h) };
    }
    if (opts.wholeWord) {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Not `\b`: it is ASCII-only, so "på" never matched and "get" hit "Øget".
      const wordChar = '[\\p{L}\\p{M}\\p{N}_]';
      const re = new RegExp(`(?<!${wordChar})${escaped}(?!${wordChar})`, `${flags}u`);
      return { test: (h) => re.test(h) };
    }
    const needle = opts.caseSensitive ? query : query.toLowerCase();
    return {
      test: (h) => (opts.caseSensitive ? h : h.toLowerCase()).includes(needle),
    };
  } catch {
    // Invalid regex pattern — caller treats `null` as "no matches".
    return null;
  }
};

const makePreview = (text: string): string => {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= PREVIEW_MAX) return trimmed;
  // Not mid surrogate pair, which would print half an emoji.
  return `${trimmed.slice(0, PREVIEW_MAX - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
};

/**
 * Pure search over the document. Scope: entity title + description, group
 * title, edge label, plus the two first-class annotation records that also
 * carry substantial user text — **assumptions** (`.text`) and single-user
 * **review comments** (`.body`). Matches are returned in document order:
 * entities → groups → edges → assumptions → comments, each in object-key order.
 */
export const findMatches = (doc: TPDocument, query: string, opts: SearchOptions = {}): Match[] => {
  const matcher = buildMatcher(query, opts);
  if (!matcher) return [];
  const out: Match[] = [];

  for (const entity of Object.values(doc.entities)) {
    if (entity.title && matcher.test(entity.title)) {
      out.push({
        kind: 'entity',
        id: entity.id,
        field: 'title',
        preview: makePreview(entity.title),
        entityType: entity.type,
      });
    }
    if (entity.description && matcher.test(entity.description)) {
      out.push({
        kind: 'entity',
        id: entity.id,
        field: 'description',
        preview: makePreview(entity.description),
        entityType: entity.type,
      });
    }
  }

  for (const group of Object.values(doc.groups)) {
    if (group.title && matcher.test(group.title)) {
      out.push({
        kind: 'group',
        id: group.id,
        field: 'title',
        preview: makePreview(group.title),
      });
    }
  }

  for (const edge of Object.values(doc.edges)) {
    if (edge.label && matcher.test(edge.label)) {
      out.push({
        kind: 'edge',
        id: edge.id,
        field: 'label',
        preview: makePreview(edge.label),
      });
    }
  }

  // Assumptions + review comments are first-class records (optional maps — a
  // doc without any omits them). Both carry user-authored prose that Find
  // previously couldn't reach, so a locator search missed them entirely.
  for (const assumption of Object.values(doc.assumptions ?? {})) {
    if (assumption.text && matcher.test(assumption.text)) {
      out.push({
        kind: 'assumption',
        id: assumption.id,
        field: 'text',
        preview: makePreview(assumption.text),
      });
    }
  }

  for (const comment of Object.values(doc.comments ?? {})) {
    if (comment.body && matcher.test(comment.body)) {
      out.push({
        kind: 'comment',
        id: comment.id,
        field: 'body',
        preview: makePreview(comment.body),
      });
    }
  }

  return out;
};
