import { describe, expect, it } from "vitest";

import { buildFocusModel } from "../src/core/focus";
import { KnowledgeGraph, type RawNodeInput, type ResolveParent } from "../src/core/graph";

interface TestNode {
  path: string;
  title?: string;
  parent?: string;
  aliases?: string[];
  parentValues?: string[];
}

function resolveWith(nodes: TestNode[]): ResolveParent {
  return (link, sourcePath) => {
    if (link === "Outside") return { status: "outside", path: "Outside.md" };
    if (link === "Missing") return { status: "missing", path: null };
    const target = nodes.find((node) => node.path === link || node.title === link);
    if (!target) return { status: "missing", path: null };
    if (target.path === sourcePath) return { status: "self", path: target.path };
    return { status: "ok", path: target.path };
  };
}

function buildGraph(nodes: TestNode[], rootPath = "Root.md"): KnowledgeGraph {
  const inputs: RawNodeInput[] = nodes.map((node) => ({
    path: node.path,
    title: node.title ?? node.path.replace(/\.md$/i, ""),
    aliases: node.aliases ?? [],
    parentLinks: node.parentValues ?? (node.parent ? [node.parent] : []),
  }));
  return new KnowledgeGraph(rootPath, inputs, resolveWith(nodes));
}

describe("KnowledgeGraph（单父）", () => {
  const tree: TestNode[] = [
    { path: "Root.md", title: "根" },
    { path: "A.md", title: "2 二", parent: "Root.md" },
    { path: "B.md", title: "1 一", parent: "Root.md" },
    { path: "A1.md", title: "甲", parent: "A.md" },
    { path: "A2.md", title: "乙", parent: "A.md" },
    { path: "B1.md", title: "丙", parent: "B.md" },
  ];

  it("建立父→子索引与自然排序", () => {
    const graph = buildGraph(tree);
    expect(graph.issues).toEqual([]);
    expect(graph.getChildren("Root.md")).toEqual(["B.md", "A.md"]);
    expect(graph.getChildren("A.md")).toEqual(["A1.md", "A2.md"]);
    expect(graph.getParent("A1.md")).toBe("A.md");
    expect(graph.getSiblings("A1.md")).toEqual(["A2.md"]);
    expect(graph.getSiblings("Root.md")).toEqual([]);
    expect(graph.getUnclassifiedRoots()).toEqual([]);
  });

  it("知识族谱与根连通", () => {
    const graph = buildGraph(tree);
    expect(graph.getLineage("A1.md")).toEqual(["Root.md", "A.md", "A1.md"]);
    expect(graph.isConnectedToRoot("A1.md")).toBe(true);
    expect(graph.isConnectedToRoot("Root.md")).toBe(true);
    expect(buildFocusModel(graph, "A.md")).toEqual({
      center: "A.md",
      parent: "Root.md",
      children: ["A1.md", "A2.md"],
      siblings: ["B.md"],
      lineage: ["Root.md", "A.md"],
      connectedToRoot: true,
    });
  });

  it("未归类：无父节点及其后代不连到根", () => {
    const graph = buildGraph([
      { path: "Root.md", title: "根" },
      { path: "U.md", title: "未归类" },
      { path: "U1.md", title: "未归类子", parent: "U.md" },
    ]);
    expect(graph.getUnclassifiedRoots()).toEqual(["U.md"]);
    expect(graph.isConnectedToRoot("U.md")).toBe(false);
    expect(graph.isConnectedToRoot("U1.md")).toBe(false);
    expect(graph.getChildren("U.md")).toEqual(["U1.md"]);
  });

  it("未归类根的后代数量", () => {
    const graph = buildGraph([
      { path: "Root.md", title: "根" },
      { path: "U.md", title: "未归类" },
      { path: "U1.md", title: "未归类子", parent: "U.md" },
      { path: "U2.md", title: "未归类孙", parent: "U1.md" },
      { path: "U3.md", title: "未归类孙 2", parent: "U.md" },
    ]);
    expect(graph.getUnclassifiedRoots()).toEqual(["U.md"]);
    expect(graph.getDescendantCount("U.md")).toBe(3);
    expect(graph.getDescendantCount("U1.md")).toBe(1);
    expect(graph.getDescendantCount("U3.md")).toBe(0);
    expect(graph.getDescendantCount("Missing.md")).toBe(0);
  });

  it("缺少根时仍可读取结构", () => {
    const graph = buildGraph([{ path: "A.md", title: "A" }], "MissingRoot.md");
    expect(graph.has("MissingRoot.md")).toBe(false);
    expect(graph.getUnclassifiedRoots()).toEqual(["A.md"]);
    expect(graph.isConnectedToRoot("A.md")).toBe(false);
  });
});

describe("KnowledgeGraph 问题检测", () => {
  it("忽略自引用并给出问题", () => {
    const graph = buildGraph([{ path: "Root.md" }, { path: "A.md", parent: "A.md" }]);
    expect(graph.getParent("A.md")).toBeNull();
    expect(graph.issues.map((issue) => issue.kind)).toContain("self-parent");
  });

  it("缺失与知识区外父链接都不挂树", () => {
    const graph = buildGraph([
      { path: "Root.md" },
      { path: "A.md", parent: "Missing" },
      { path: "B.md", parent: "Outside" },
    ]);
    expect(graph.getParent("A.md")).toBeNull();
    expect(graph.getParent("B.md")).toBeNull();
    expect(graph.issues.map((issue) => issue.kind).sort()).toEqual(
      ["missing-parent", "outside-parent"].sort()
    );
  });

  it("根被写父字段时忽略并提示", () => {
    const graph = buildGraph([{ path: "Root.md", parent: "A.md" }, { path: "A.md", parent: "Root.md" }]);
    expect(graph.getParent("Root.md")).toBeNull();
    expect(graph.issues.map((issue) => issue.kind)).toContain("root-has-parent");
  });

  it("kmb_parent 多值时只用第一个并提示", () => {
    const graph = buildGraph([
      { path: "Root.md" },
      { path: "A.md" },
      { path: "B.md" },
      { path: "X.md", parentValues: ["A.md", "B.md"] },
    ]);
    expect(graph.getParent("X.md")).toBe("A.md");
    expect(graph.issues.map((issue) => issue.kind)).toContain("multiple-parent-values");
  });

  it("环被标记且遍历不死循环", () => {
    const graph = buildGraph([{ path: "A.md", parent: "B.md" }, { path: "B.md", parent: "A.md" }]);
    const cyclePaths = graph.issues.filter((issue) => issue.kind === "cycle").map((issue) => issue.path).sort();
    expect(cyclePaths).toEqual(["A.md", "B.md"]);
    expect(graph.getLineage("A.md")).toHaveLength(2);
    expect(graph.isConnectedToRoot("A.md")).toBe(false);
  });
});

describe("KnowledgeGraph 长链与环（迭代检查）", () => {
  it("一万节点线性父链构造不超时且无环问题", () => {
    const count = 10000;
    const inputs: RawNodeInput[] = Array.from({ length: count }, (_, index) => ({
      path: `n${index}.md`,
      title: `n${index}`,
      aliases: [],
      parentLinks: index === 0 ? [] : [`n${index - 1}.md`],
    }));
    const resolve: ResolveParent = (link) => ({ status: "ok", path: link });
    const started = performance.now();
    const graph = new KnowledgeGraph("n0.md", inputs, resolve);
    const elapsed = performance.now() - started;
    expect(graph.size).toBe(count);
    expect(graph.issues).toEqual([]);
    expect(graph.isConnectedToRoot(`n${count - 1}.md`)).toBe(true);
    expect(elapsed).toBeLessThan(1000);
  });

  it("进入环的外侧节点不被标成环上节点", () => {
    const graph = buildGraph([
      { path: "Root.md" },
      { path: "A.md", parent: "B.md" },
      { path: "B.md", parent: "C.md" },
      { path: "C.md", parent: "B.md" },
    ]);
    const cyclePaths = graph.issues
      .filter((issue) => issue.kind === "cycle")
      .map((issue) => issue.path)
      .sort();
    expect(cyclePaths).toEqual(["B.md", "C.md"]);
    expect(graph.getLineage("A.md")).toHaveLength(3);
  });
});
