/**
 * Characters XML 1.0 forbids OUTRIGHT — they cannot be escaped, numerically or
 * otherwise. `\t`, `\n` and `\r` are the three C0 codes that ARE legal and are
 * kept. One of the others in a title broke every export that goes through XML:
 * PNG / JPEG / HTML produced nothing, SVG / PowerPoint a file that won't open.
 *
 * The entry point is ordinary: a PowerPoint soft line break pastes as U+000B.
 * Half a surrogate pair can't be encoded at all (`\p{Surrogate}` matches only
 * the unpaired ones under the `u` flag).
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the illegal control characters is the point
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF\p{Surrogate}]/gu;

/** The two that stand for a line break become one; the rest carry no text. */
export const stripControlChars = (s: string): string =>
  s.replace(XML_ILLEGAL, (c) => (c === '\u000B' || c === '\u000C' ? '\n' : ''));

/**
 * `next` with every string cleaned. Subtrees shared with `prev` are skipped, so on
 * an edit only the changed records are walked. Returns `next` itself when clean.
 */
export const withoutControlChars = <T>(next: T, prev?: unknown): T => {
  if (next === prev) return next;
  if (typeof next === 'string') return stripControlChars(next) as T;
  if (typeof next !== 'object' || next === null) return next;
  const before = typeof prev === 'object' && prev !== null ? prev : {};
  let out: Record<string, unknown> | undefined;
  for (const key of Object.keys(next)) {
    const value = (next as Record<string, unknown>)[key];
    const clean = withoutControlChars(
      value,
      Object.hasOwn(before, key) ? (before as Record<string, unknown>)[key] : undefined
    );
    if (clean === value) continue;
    out ??= (Array.isArray(next) ? [...next] : { ...next }) as Record<string, unknown>;
    out[key] = clean;
  }
  return (out ?? next) as T;
};
