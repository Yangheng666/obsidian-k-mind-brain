import { describe, expect, it } from "vitest";

import { KnowledgeGraph, type RawNodeInput, type ResolvedParent } from "../src/core/graph";
import { normalizeOrder, planSiblingMove } from "../src/core/order";

function makeGraph(): KnowledgeGraph {
  const nodes: { path: string; title: string; parent?: string; order?: number | null }[] = [
    { path: "Root.md", title: "根" },
    { path: "A.md", title: "A", parent: "Root.md", order: 20 },
    { path: "B.md", title: "B", parent: "Root.md", order: 10 },
    { path: "C.md", title: "C", parent: "Root.md" },
  ];
  const resolve = (link: string, sourcePath: string): ResolvedParent => {
    const target = nodes.find((node) => node.path === link || node.title === link);
    if (!target) return { status: "missing", path: null };
    if (target.path === sourcePath) return { status: "self", path: target.path };
    return { status: "ok", path: target.path };
  };
  const inputs: RawNodeInput[] = nodes.map((node) => ({
    path: node.path,
    title: node.title,
    aliases: [],
    parentLinks: node.parent ? [node.parent] : [],
    order: node.order,
  }));
  return new KnowledgeGraph("Root.md", inputs, resolve);
}

describe("kmb_order 解析与兄弟排序", () => {
  it("normalizeOrder 接受有限数字与数字字符串，忽略其他值", () => {
    expect(normalizeOrder(10)).toBe(10);
    expect(normalizeOrder(" 20 ")).toBe(20);
    expect(normalizeOrder(-3)).toBe(-3);
    expect(normalizeOrder("abc")).toBeNull();
    expect(normalizeOrder(Number.NaN)).toBeNull();
    expect(normalizeOrder(null)).toBeNull();
  });

  it("同一父节点下按 kmb_order 排序；没有序号的节点排在后面并按标题排序", () => {
    const graph = makeGraph();
    expect(graph.getChildren("Root.md").map((path) => path.replace(".md", ""))).toEqual([
      "B",
      "A",
      "C",
    ]);
  });

  it("planSiblingMove 支持插入前 / 后，自身目标返回 null", () => {
    expect(planSiblingMove(["A", "B", "C"], "C", "A", true)?.orderedPaths).toEqual([
      "C",
      "A",
      "B",
    ]);
    expect(planSiblingMove(["A", "B", "C"], "C", "A", false)?.orderedPaths).toEqual([
      "A",
      "C",
      "B",
    ]);
    expect(planSiblingMove(["A", "B", "C"], "A", "C", false)?.orderedPaths).toEqual([
      "B",
      "C",
      "A",
    ]);
    expect(planSiblingMove(["A", "B", "C"], "A", "A", true)).toBeNull();
    expect(planSiblingMove(["A", "B"], "X", "A", true)).toBeNull();
  });
});
