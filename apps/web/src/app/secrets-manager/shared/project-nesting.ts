// The server can't read project names, so the clients work out which project is inside which

/** The same trimming as the project tree, see `layout/sm-project-tree.ts`. */
const trimSlashes = (name: string) => name.replace(/^\/+|\/+$/g, "");

/** "web/shop" and "web/shop/api" are inside "web". A name which can't be decrypted (`null`) is outside of everything. */
export function isInside(name: string | null, parent: string | null): boolean {
  // After trimming, something always follows the slash
  return name != null && parent != null && trimSlashes(name).startsWith(`${trimSlashes(parent)}/`);
}

/**
 * The project with the longest name which `name` is inside. None when several projects have that name, since giving too
 * little access is the safe side.
 */
export function findParent<T extends { originalName: string | null }>(
  name: string | null,
  projects: T[],
): T | undefined {
  const trimmed = ({ originalName }: T) => trimSlashes(originalName ?? "");
  const [parent, next] = projects
    .filter(({ originalName }) => isInside(name, originalName))
    .sort((a, b) => trimmed(b).length - trimmed(a).length);
  // Of two names which `name` is inside, only equal ones have the same length
  return parent && (next == null || trimmed(next).length < trimmed(parent).length)
    ? parent
    : undefined;
}

/** The name of a project which is put inside another, or `rest` without one. */
export function joinName(parent: string | null, rest: string): string {
  return parent == null ? rest : `${trimSlashes(parent)}/${rest}`;
}

/** The other way around. Without a parent, the whole name stays. */
export function splitName<T extends { originalName: string | null }>(
  name: string,
  projects: T[],
): { parent: T | undefined; rest: string } {
  const parent = findParent(name, projects);
  if (parent != null) {
    const rest = trimSlashes(name).slice(trimSlashes(parent.originalName!).length + 1);
    // Otherwise it could not be typed into the field again
    if (/[^/\s]/.test(rest)) {
      return { parent, rest };
    }
  }
  return { parent: undefined, rest: name };
}
