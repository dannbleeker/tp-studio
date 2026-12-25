import { useMemo } from 'react';
import { findMatches } from '@/domain/search';
import type { TPDocument } from '@/domain/types';
import { useDocumentStore } from '@/store';
import type { AnyTPNode, TPEdge } from '../edges/flow-types';

/**
 * F4: when the find panel is open with a non-empty query that has matches,
 * dim non-matching nodes (and adjacent edges) so the search hits stand out
 * visually. Inspired by Kumu's "showcase" mode — translucent rather than
 * hidden, so the surrounding causal context stays readable.
 *
 * Returns the input arrays untouched when no search is active, so React
 * Flow's referential-equality node/edge cache stays warm. Only when a
 * highlight should apply do we map over and clone, attaching a `tp-dimmed`
 * className to non-matches.
 */
export const useSearchDimming = (
  doc: TPDocument,
  rawNodes: AnyTPNode[],
  rawEdges: TPEdge[]
): { nodes: AnyTPNode[]; edges: TPEdge[] } => {
  const searchOpen = useDocumentStore((s) => s.searchOpen);
  const searchQuery = useDocumentStore((s) => s.searchQuery);
  const searchOptions = useDocumentStore((s) => s.searchOptions);

  const hitIds = useMemo(() => {
    if (!searchOpen || !searchQuery) return null;
    const hits = findMatches(doc, searchQuery, searchOptions);
    if (hits.length === 0) return null;
    // Comments and assumptions aren't drawn on the canvas; what they belong to is.
    return new Set<string>(
      hits.map((h) => {
        const anchor = h.kind === 'comment' ? doc.comments?.[h.id]?.anchor : undefined;
        if (anchor?.kind === 'entity') return anchor.entityId;
        if (anchor?.kind === 'edge') return anchor.edgeId;
        const assumptionId = anchor?.kind === 'assumption' ? anchor.assumptionId : h.id;
        return doc.assumptions?.[assumptionId]?.edgeId ?? assumptionId;
      })
    );
  }, [doc, searchOpen, searchQuery, searchOptions]);

  // With every hit off the canvas (a comment on the document, a card in a
  // collapsed group) dimming would grey out everything and highlight nothing.
  const matchedIds = useMemo(() => {
    if (!hitIds) return null;
    const drawn = rawNodes.some((n) => hitIds.has(n.id)) || rawEdges.some((e) => hitIds.has(e.id));
    return drawn ? hitIds : null;
  }, [hitIds, rawNodes, rawEdges]);

  const nodes = useMemo(() => {
    if (!matchedIds) return rawNodes;
    return rawNodes.map((n) =>
      matchedIds.has(n.id) ? n : { ...n, className: `${n.className ?? ''} tp-dimmed`.trim() }
    );
  }, [rawNodes, matchedIds]);

  const edges = useMemo(() => {
    if (!matchedIds) return rawEdges;
    return rawEdges.map((e) => {
      const sourceHit = matchedIds.has(e.source);
      const targetHit = matchedIds.has(e.target);
      const edgeHit = matchedIds.has(e.id);
      // Edges between two highlighted endpoints stay full-strength even if
      // the edge itself isn't a search hit — losing those visually would
      // break the causal structure the user is trying to read.
      if (edgeHit || (sourceHit && targetHit)) return e;
      return { ...e, className: `${e.className ?? ''} tp-dimmed`.trim() };
    });
  }, [rawEdges, matchedIds]);

  return { nodes, edges };
};
