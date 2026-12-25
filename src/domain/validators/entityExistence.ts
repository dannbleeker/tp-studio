import { DISCONNECTED_GRAPH_FLOOR } from '../constants';
import { incomingEdges, isNonCausal, outgoingEdges } from '../graph';
import type { TPDocument } from '../types';
import { makeWarning, type UntieredWarning } from './shared';

/**
 * Entity-existence CLR rule. Two failure modes:
 *
 *   - **Empty title** — an entity with no text fails the "entity existence"
 *     check directly; you can't reason about a placeholder.
 *   - **Disconnected** — only checked when the graph has more than
 *     `DISCONNECTED_GRAPH_FLOOR` total entities. Below the floor we assume
 *     the user is mid-sketch and noise would dominate; above it, an
 *     entity with no edges is either forgotten or an orphan from a
 *     deletion. Non-causal `note` entities (free-form annotations that never
 *     belong to the causal graph) are exempt. (Assumptions aren't entities at
 *     all now — they're edge annotations in `doc.assumptions`.)
 *
 * Entities flagged `unspecified: true` are exempt from the empty-title
 * check — they exist *deliberately* as placeholders that the user hasn't
 * articulated yet (TOC-reading: "unspecified Preconditions in a TT").
 */
export const entityExistenceRule = (doc: TPDocument): UntieredWarning[] => {
  const out: UntieredWarning[] = [];
  const entities = Object.values(doc.entities);
  const total = entities.length;
  // A freeform board without a single link is a list, not a tree with orphans.
  const expectsLinks = doc.diagramType !== 'freeform' || Object.keys(doc.edges).length > 0;
  for (const e of entities) {
    if (e.title.trim() === '' && e.unspecified !== true) {
      out.push(
        makeWarning(
          doc,
          'entity-existence',
          { kind: 'entity', id: e.id },
          'entity-existence.no-title'
        )
      );
      continue;
    }
    if (expectsLinks && total > DISCONNECTED_GRAPH_FLOOR && !isNonCausal(e)) {
      const incoming = incomingEdges(doc, e.id).length;
      const outgoing = outgoingEdges(doc, e.id).length;
      if (incoming + outgoing === 0) {
        out.push(
          makeWarning(
            doc,
            'entity-existence',
            { kind: 'entity', id: e.id },
            'entity-existence.disconnected'
          )
        );
      }
    }
  }
  return out;
};
