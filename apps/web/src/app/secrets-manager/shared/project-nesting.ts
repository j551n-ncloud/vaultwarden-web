// The server can't read project names, so the clients work out which project is inside which

/** The same trimming as the project tree, see `layout/sm-project-tree.ts`. */
const trimSlashes = (name: string) => name.replace(/^\/+|\/+$/g, "");

/** "web/shop" and "web/shop/api" are inside "web". A name which can't be decrypted (`null`) is outside of everything. */
export function isInside(name: string | null, parent: string | null): boolean {
  // After trimming, something always follows the slash
  return name != null && parent != null && trimSlashes(name).startsWith(`${trimSlashes(parent)}/`);
}

/** The project with the longest name which `name` is inside. */
export function findParent<T extends { originalName: string | null }>(
  name: string | null,
  projects: T[],
): T | undefined {
  const length = ({ originalName }: T) => trimSlashes(originalName ?? "").length;
  return projects
    .filter(({ originalName }) => isInside(name, originalName))
    .sort((a, b) => length(b) - length(a))[0];
}
