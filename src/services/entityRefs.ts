import { useDocumentStore } from '@/store';
import { currentDoc } from '@/store/selectors';

/**
 * Resolve an entity reference string to a concrete entity id.
 * Accepts:
 *   - a raw entity id  →  matched against `doc.entities` directly
 *   - `#42` style       →  matched against `entity.annotationNumber`
 *
 * Returns null if nothing matches.
 */
export const resolveEntityRef = (ref: string): string | null => {
  const doc = currentDoc(useDocumentStore.getState());
  if (ref.startsWith('#')) {
    const n = Number.parseInt(ref.slice(1), 10);
    if (Number.isNaN(n)) return null;
    const hit = Object.values(doc.entities).find((e) => e.annotationNumber === n);
    return hit?.id ?? null;
  }
  return Object.hasOwn(doc.entities, ref) ? ref : null;
};
