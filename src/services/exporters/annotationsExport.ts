import { resolveEntityTypeMeta } from '@/domain/entityTypeMeta';
import { assumptionsForEdge } from '@/domain/graph';
import type { Assumption, TPDocument } from '@/domain/types';

/**
 * Annotations-only export (FL-EX6). Lists every entity ordered by its
 * stable annotation number, with its label, type, and description (verbatim
 * — markdown stays as raw markdown in the .md export and is rendered as
 * indented plain text in the .txt export), then the edge notes and the
 * assumptions, each headed by the link it sits on.
 */

type Entry = { n: number; title: string; type: string; description: string };

const collect = (doc: TPDocument): Entry[] =>
  Object.values(doc.entities)
    .map((e) => ({
      n: e.annotationNumber,
      title: e.title.trim() || 'Untitled',
      // `resolveEntityTypeMeta`, not a direct index: a custom-class id is a
      // legitimate `entity.type`, and `ENTITY_TYPE_META[custom]` is `undefined`
      // — reading `.label` off it threw and took the whole export down.
      type: resolveEntityTypeMeta(e.type, doc.customEntityClasses).label,
      description: e.description?.trim() ?? '',
    }))
    .sort((a, b) => a.n - b.n);

/** Edges in reading order of their endpoints, named "source → target". */
const links = (doc: TPDocument): { name: string; note: string; assumptions: Assumption[] }[] => {
  const number = (id: string): number => doc.entities[id]?.annotationNumber ?? 0;
  const title = (id: string): string => doc.entities[id]?.title.trim() || 'Untitled';
  return Object.values(doc.edges)
    .sort(
      (a, b) => number(a.sourceId) - number(b.sourceId) || number(a.targetId) - number(b.targetId)
    )
    .map((e) => ({
      name: `${title(e.sourceId)} → ${title(e.targetId)}`,
      note: e.description?.trim() ?? '',
      assumptions: [...assumptionsForEdge(doc, e.id)].sort(
        (a, b) => (a.annotationNumber ?? 0) - (b.annotationNumber ?? 0)
      ),
    }));
};

/**
 * Markdown variant — uses the document title as a H1, entity titles as H2
 * with the annotation number prefix, and the description rendered verbatim
 * so the user's own markdown formatting carries through to PDF / web.
 */
export const exportAnnotationsMarkdown = (doc: TPDocument): string => {
  const entries = collect(doc);
  const out: string[] = [];
  out.push(`# ${doc.title.trim() || 'Untitled'}`);
  if (doc.author?.trim()) out.push(`_by ${doc.author.trim()}_`);
  if (doc.description?.trim()) out.push('', doc.description.trim());
  out.push('');
  for (const e of entries) {
    out.push(`## #${e.n} — ${e.title}`);
    out.push(`_${e.type}_`);
    if (e.description) out.push('', e.description);
    out.push('');
  }
  const all = links(doc);
  const noted = all.filter((l) => l.note);
  if (noted.length > 0) {
    out.push('## Edge notes', '');
    for (const l of noted) out.push(`### ${l.name}`, '', l.note, '');
  }
  const assumed = all.filter((l) => l.assumptions.length > 0);
  if (assumed.length > 0) {
    out.push('## Assumptions', '');
    for (const l of assumed) {
      out.push(`### ${l.name}`, '');
      // Indent continuation lines so they stay inside their list item.
      for (const a of l.assumptions)
        out.push(
          `- ${a.annotationNumber ? `**#${a.annotationNumber}** ` : ''}${a.text.trim().replace(/\r?\n/g, '\n  ')}`
        );
      out.push('');
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
};

/**
 * Plain-text variant. Indented description below each entity. No markdown
 * dressing; descriptions are dropped in as-is so links / emphasis read as
 * source text.
 */
export const exportAnnotationsText = (doc: TPDocument): string => {
  const entries = collect(doc);
  const out: string[] = [];
  out.push(doc.title.trim() || 'Untitled');
  if (doc.author?.trim()) out.push(`by ${doc.author.trim()}`);
  if (doc.description?.trim()) out.push('', doc.description.trim());
  out.push('');
  for (const e of entries) {
    out.push(`#${e.n} ${e.title} (${e.type})`);
    if (e.description) {
      for (const line of e.description.split(/\r?\n/)) out.push(`    ${line}`);
    }
    out.push('');
  }
  const all = links(doc);
  const noted = all.filter((l) => l.note);
  if (noted.length > 0) {
    out.push('Edge notes', '');
    for (const l of noted) {
      out.push(l.name);
      for (const line of l.note.split(/\r?\n/)) out.push(`    ${line}`);
      out.push('');
    }
  }
  const assumed = all.filter((l) => l.assumptions.length > 0);
  if (assumed.length > 0) {
    out.push('Assumptions', '');
    for (const l of assumed) {
      out.push(l.name);
      for (const a of l.assumptions)
        out.push(
          `    ${a.annotationNumber ? `#${a.annotationNumber} ` : ''}${a.text.trim().replace(/\r?\n/g, '\n    ')}`
        );
      out.push('');
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
};
