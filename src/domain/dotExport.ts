import { resolveEntityTypeMeta } from './entityTypeMeta';
import { nodeNamer } from './exportIds';
import { structuralEntities } from './graph';
import { cssColorToHex } from './safeCss';
import type { TPDocument } from './types';

/**
 * Graphviz DOT export (N2).
 *
 * Renders the structural causal graph as a `digraph` ready to paste into
 * `dot`, `https://dreampuf.github.io/GraphvizOnline/`, VS Code's Graphviz
 * Preview, or any other DOT-aware tool. Causality direction matches the
 * in-app rendering: edges go cause → effect, and `rankdir=BT` puts effects
 * at the top of the rendered layout (like CRT / FRT / PRT / TT).
 *
 * Assumptions and edges touching them are omitted — they don't carry
 * structural causality. AND groups render as bold edges (the dotted /
 * grouped Flying-Logic style isn't expressible in plain DOT without
 * coordinate hacks; bold is the closest universal cue).
 *
 * Per-entity styling uses the type's stripe colour as the node border with
 * a 2-pixel pen weight. We don't tint the fill — alpha hex (`#rrggbbaa`)
 * isn't supported by every Graphviz build, and a coloured border + label
 * preamble (`Undesirable Effect — #3`) reads clearly on the default white
 * fill across both screen rendering and printed output.
 */

/** Escape a string for DOT double-quoted use: backslashes, quotes, newlines. */
const escapeDot = (s: string): string =>
  s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');

/** Graphviz reads hex and colour names, not CSS `rgb()` / `hsl()` or `#rgb`.
 *  Custom classes may hold any of those: convert what we can, else `undefined`. */
const dotColor = (css: string): string | undefined => {
  const c = css.trim();
  return cssColorToHex(c) ?? (/^(#[0-9a-f]{8}|[a-z]+)$/i.test(c) ? c : undefined);
};

export const exportToDot = (doc: TPDocument): string => {
  const title = escapeDot(doc.title || 'Untitled');
  const lines: string[] = [];
  lines.push(`digraph "${title}" {`);
  // Effects sit on top → bottom-to-top edge layout in the rendered diagram.
  lines.push('  rankdir=BT;');
  lines.push('  node [shape=box, style=rounded, fontname="Helvetica", fontsize=11];');
  lines.push('  edge [fontname="Helvetica", fontsize=10];');
  lines.push('');

  const structural = structuralEntities(doc).sort(
    (a, b) => a.annotationNumber - b.annotationNumber
  );
  const dotId = nodeNamer(
    'n_',
    structural.map((e) => e.id)
  );
  for (const e of structural) {
    // B10: doc-aware lookup picks up custom-class color + label.
    const meta = resolveEntityTypeMeta(e.type, doc.customEntityClasses);
    const label = `${meta.label} — #${e.annotationNumber}\n${e.title || 'Untitled'}`;
    const color = dotColor(meta.stripeColor);
    const colorAttr = color ? `, color="${color}"` : '';
    lines.push(`  ${dotId(e.id)} [label="${escapeDot(label)}"${colorAttr}, penwidth=2];`);
  }
  lines.push('');

  // Membership of the DECLARED node set, not of `doc.entities`. Nodes come from
  // `structuralEntities`, which excludes notes — but this loop only checked that
  // the endpoints exist as entities, so an edge touching a note (legal since
  // Session 136) emitted a reference to a node never declared. Graphviz then
  // auto-creates it, labelled with the mangled internal id. The file header
  // already claimed such edges were omitted; now they are.
  const declared = new Set(structural.map((e) => e.id));
  for (const edge of Object.values(doc.edges)) {
    if (!declared.has(edge.sourceId) || !declared.has(edge.targetId)) continue;
    const attrs: string[] = [];
    if (edge.label?.trim()) attrs.push(`label="${escapeDot(edge.label.trim())}"`);
    // Distinguish junctor groups by line style — plain DOT can't draw the
    // grouped Flying-Logic junction, so the edge style carries the semantics:
    // AND = bold, OR = dashed, XOR (mutex) = dotted. An edge can carry more than
    // one group id on a corrupt import; resolve and > or > xor to match the
    // import-collapse rule.
    if (edge.andGroupId) attrs.push('style=bold');
    else if (edge.orGroupId) attrs.push('style=dashed');
    else if (edge.xorGroupId) attrs.push('style=dotted');
    const attrStr = attrs.length ? ` [${attrs.join(', ')}]` : '';
    lines.push(`  ${dotId(edge.sourceId)} -> ${dotId(edge.targetId)}${attrStr};`);
  }

  lines.push('}');
  return `${lines.join('\n')}\n`;
};
