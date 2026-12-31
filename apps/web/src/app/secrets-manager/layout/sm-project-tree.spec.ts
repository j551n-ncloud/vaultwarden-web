import { TreeNode } from "@bitwarden/common/vault/models/domain/tree-node";

import { SmProject } from "../shared/secrets-manager.models";

import { SmProjectNode, toProjectTree } from "./sm-project-tree";

const tree = (...names: string[]) =>
  toProjectTree(
    names.map((name) => ({ id: `id of ${name}`, name }) as SmProject),
    (a, b) => a.localeCompare(b),
  );

const names = (nodes: TreeNode<SmProjectNode>[]): unknown[] =>
  nodes.map(({ node, children }) =>
    children.length === 0 ? node.name : [node.name, names(children)],
  );

describe("toProjectTree", () => {
  it("puts a project into its parent, sorted by name", () => {
    expect(names(tree("web/shop", "web", "media", "web/blog"))).toEqual([
      "media",
      ["web", ["blog", "shop"]],
    ]);
  });

  it("keeps the whole name without a parent", () => {
    expect(names(tree("web/shop"))).toEqual(["web/shop"]);
  });

  it("shows every project, also with strange or equal names", () => {
    const strange = ["/", "a//b", "a", "a", "/a/", "a/", "__proto__", "constructor/x"];
    const ids = (nodes: TreeNode<SmProjectNode>[]): string[] =>
      nodes.flatMap(({ node, children }) => [node.id, ...ids(children)]);
    expect(ids(tree(...strange)).sort()).toEqual(strange.map((name) => `id of ${name}`).sort());
  });
});
