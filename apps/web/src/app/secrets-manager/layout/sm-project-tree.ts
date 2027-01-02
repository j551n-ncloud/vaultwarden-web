import { ITreeNodeObject, TreeNode } from "@bitwarden/common/vault/models/domain/tree-node";
import { ServiceUtils } from "@bitwarden/common/vault/service-utils";

import { SmProject } from "../shared/secrets-manager.models";

const DELIMITER = "/";

export interface SmProjectNode extends ITreeNodeObject {
  id: string;
  name: string;
}

/** Works like the nested collections of the vault: "web/shop" is only inside "web" if that project exists too. */
export function toProjectTree(
  projects: SmProject[],
  compare: (a: string, b: string) => number,
): TreeNode<SmProjectNode>[] {
  const tree: TreeNode<SmProjectNode>[] = [];
  const sorted = [...projects].sort((a, b) => compare(a.name, b.name));
  for (const { id, name } of sorted) {
    const parts = name.replace(/^\/+|\/+$/g, "").split(DELIMITER);
    // This shortens the names of the nodes, so they must not be the ones of the list
    ServiceUtils.nestedTraverse(tree, 0, parts, { id, name }, undefined, DELIMITER);
  }
  return tree;
}

/** The projects directly inside this one, with the names the side menu shows for them. */
export function childProjects(
  projects: SmProject[],
  projectId: string,
  compare: (a: string, b: string) => number,
): SmProjectNode[] {
  const find = (nodes: TreeNode<SmProjectNode>[]): TreeNode<SmProjectNode> | undefined => {
    for (const node of nodes) {
      const found = node.node.id === projectId ? node : find(node.children);
      if (found) {
        return found;
      }
    }
    return undefined;
  };
  return find(toProjectTree(projects, compare))?.children.map(({ node }) => node) ?? [];
}
