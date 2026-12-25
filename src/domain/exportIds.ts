/**
 * Text formats (DOT, Mermaid, VGL) only take `[A-Za-z0-9_]` in a node name, so
 * an entity id has to be cleaned up. Cleaning can turn two ids into one ("a-b"
 * and "a_b", both possible in an imported file), which would merge two boxes
 * and all their arrows. So names are handed out per export: the first id keeps
 * the plain cleaned form and a clash gets a numeric suffix.
 */
export const nodeNamer = (prefix: string, ids: Iterable<string>): ((id: string) => string) => {
  const clean = (id: string) => `${prefix}${id.replace(/[^a-zA-Z0-9_]/g, '_')}`;
  const names = new Map<string, string>();
  const taken = new Set<string>();
  for (const id of ids) {
    const base = clean(id);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
    taken.add(name);
    names.set(id, name);
  }
  return (id) => names.get(id) ?? clean(id);
};
