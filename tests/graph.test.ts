import { describe, expect, it } from "vitest";

import { planRepair } from "../src/core/operations";
import { TestVault } from "./helpers";

function titles(v: TestVault, paths: string[]): string[] {
  return v.titlesOf(paths);
}

describe("结构图：父 / 子 / 兄弟 / 相关", () => {
  it("主父 + 复用父：多个父、复用子标记、兄弟共享主父", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "B", parent: "根" },
      { title: "C", parent: "A", reuse: ["根"] },
      { title: "D", parent: "B" },
    ]);
    const g = v.graph;
    const c = v.pathOf("C");
    expect(g.getPrimaryParent(c)).toBe(v.pathOf("A"));
    expect(g.getReuseParents(c)).toEqual([v.pathOf("根")]);
    expect(titles(v, g.getParents(c).map((edge) => edge.path))).toEqual(["A", "根"]);
    expect(g.getChildren(v.pathOf("根")).map((edge) => [g.get(edge.path)?.title, edge.via])).toEqual([
      ["A", "primary"],
      ["B", "primary"],
      ["C", "reuse"],
    ]);
    expect(g.getChildren(v.pathOf("B")).map((edge) => g.get(edge.path)?.title)).toEqual(["D"]);
    // A 的兄弟：同样是“根”的子节点，包含以“根”为复用父的 C
    expect(g.getSiblings(v.pathOf("A")).map((edge) => [g.get(edge.path)?.title, edge.via])).toEqual([
      ["B", "primary"],
      ["C", "reuse"],
    ]);
    // C 的主父是 A，A 下没有其它子节点 → 无兄弟
    expect(g.getSiblings(c)).toEqual([]);
    expect(g.issues).toEqual([]);
    expect(g.getUncategorized()).toEqual([]);
  });

  it("相关为无向语义：单边声明互见、双方声明去重、可查看来源", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根", related: ["B", "C"] },
      { title: "B", parent: "根", related: ["A"] },
      { title: "C", parent: "根" },
    ]);
    const g = v.graph;
    const a = v.pathOf("A");
    const b = v.pathOf("B");
    const c = v.pathOf("C");
    expect(titles(v, g.getRelated(a))).toEqual(["B", "C"]);
    expect(titles(v, g.getRelated(b))).toEqual(["A"]);
    expect(titles(v, g.getRelated(c))).toEqual(["A"]);
    expect(v.titlesOf(g.getRelatedSources(a, b))).toEqual(["A", "B"]);
    expect(v.titlesOf(g.getRelatedSources(b, a))).toEqual(["A", "B"]);
    expect(v.titlesOf(g.getRelatedSources(a, c))).toEqual(["A"]);
    expect(g.issues).toEqual([]);
  });

  it("排序：kmb_order 数字小的在前，缺省按标题自然排序", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "无顺序B", parent: "根" },
      { title: "笔记 10", parent: "根", order: 10 },
      { title: "笔记 2", parent: "根", order: 2 },
      { title: "无顺序A", parent: "根" },
    ]);
    expect(v.titlesOf(v.graph.getChildren(v.pathOf("根")).map((e) => e.path))).toEqual([
      "笔记 2",
      "笔记 10",
      "无顺序A",
      "无顺序B",
    ]);
  });
});

describe("未归类与根", () => {
  it("无主父（且不是根）进入未归类；后代数量按主父族谱计算", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "B" },
      { title: "C", parent: "B" },
      { title: "D", parent: "C" },
      { title: "E", parent: "根", reuse: ["B"] },
    ]);
    const g = v.graph;
    const items = g.getUncategorized().map((item) => [g.get(item.path)?.title, item.descendants]);
    // B 的后代按主父族谱：C、D；E 虽复用父为 B，但主父是“根”，不计入 B 的族谱
    expect(items).toEqual([["B", 2]]);
    expect(g.getPrimaryParent(v.pathOf("E"))).toBe(v.pathOf("根"));
    expect(g.getReuseParents(v.pathOf("E"))).toEqual([v.pathOf("B")]);
  });

  it("根笔记被写了父字段：忽略边并给出修复项，修复后消失", () => {
    const v = new TestVault([{ title: "根", parent: "A", reuse: ["B"] }, { title: "A" }, { title: "B" }]);
    let g = v.graph;
    const root = v.pathOf("根");
    expect(g.getPrimaryParent(root)).toBeNull();
    expect(g.getReuseParents(root)).toEqual([]);
    const issue = g.issues.find((entry) => entry.kind === "root-has-parent");
    expect(issue).toBeDefined();
    v.applyPlan(planRepair(g, issue!));
    g = v.graph;
    expect(g.issues).toEqual([]);
    expect(g.get(root)?.parent).toBeNull();
  });
});

describe("问题检测与逐项修复", () => {
  it("未解析链接：区外与找不到都算，修复只移除该项", () => {
    const v = new TestVault(
      [
        { title: "根" },
        { title: "A", parent: "无此笔记" },
        { title: "B", parent: "根", reuse: ["无此复用"] },
        { title: "C", parent: "根", related: ["区外笔记"] },
      ],
      { outside: ["外部/区外笔记.md"] }
    );
    let g = v.graph;
    const kinds = g.issues.map((issue) => `${issue.kind}:${issue.field}:${issue.link}`);
    expect(kinds).toEqual([
      "unresolved-link:kmb_parent:无此笔记",
      "unresolved-link:kmb_reuse:无此复用",
      "unresolved-link:kmb_related:区外笔记",
    ]);
    expect(g.issues.find((i) => i.link === "区外笔记")?.detail).toContain("知识区外");
    // A 的主父无效 → 进未归类
    expect(g.getPrimaryParent(v.pathOf("A"))).toBeNull();
    expect(titles(v, g.getUncategorized().map((i) => i.path))).toEqual(["A"]);

    for (const issue of [...g.issues]) {
      // 每一轮都重新取当前图中的问题
      const target = v.graph.issues.find((entry) => entry.id === issue.id)!;
      v.applyPlan(planRepair(v.graph, target));
    }
    g = v.graph;
    expect(g.issues).toEqual([]);
    expect(g.get(v.pathOf("B"))?.reuse).toEqual([]);
    expect(g.get(v.pathOf("C"))?.related).toEqual([]);
    expect(g.get(v.pathOf("A"))?.parent).toBeNull();
  });

  it("自引用与重复项", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根", reuse: ["根", "根"], related: ["A"] },
      { title: "B", parent: "根", reuse: ["A", "A"], related: ["根", "根"] },
    ]);
    let g = v.graph;
    const summary = g.issues.map((issue) => `${issue.kind}:${issue.nodePath.split("/").pop()}:${issue.field ?? ""}`);
    expect(summary).toContain("self-reference:A.md:kmb_related");
    // A.reuse 全是主父“根”的重复项
    expect(summary.filter((entry) => entry.startsWith("duplicate-entry:A.md:kmb_reuse"))).toHaveLength(2);
    expect(summary).toContain("duplicate-entry:B.md:kmb_reuse");
    expect(summary.filter((entry) => entry.startsWith("duplicate-entry:B.md:kmb_related"))).toHaveLength(1);
    // 修复前：自引用不产生边
    expect(g.getRelated(v.pathOf("A"))).toEqual([]);

    // 逐项修复直到没有可处理问题
    for (let i = 0; i < 20 && v.graph.issues.length > 0; i += 1) {
      const issue = v.graph.issues[0];
      if (!issue.repair) break;
      v.applyPlan(planRepair(v.graph, issue));
    }
    g = v.graph;
    expect(g.issues).toEqual([]);
    expect(g.get(v.pathOf("A"))?.reuse).toEqual([]);
    expect(g.get(v.pathOf("A"))?.related).toEqual([]);
    expect(g.get(v.pathOf("B"))?.reuse.map((r) => r.link)).toEqual(["A"]);
    expect(g.get(v.pathOf("B"))?.related.map((r) => r.link)).toEqual(["根"]);
  });

  it("无主父但声称复用父：提升第一个有效复用父", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "X", reuse: ["无此", "A"], related: ["A"] },
    ]);
    let g = v.graph;
    const issue = g.issues.find((entry) => entry.kind === "parentless-reuse");
    expect(issue?.repair?.type).toBe("promote-reuse");
    expect(g.getPrimaryParent(v.pathOf("X"))).toBeNull();
    v.applyPlan(planRepair(g, issue!));
    g = v.graph;
    expect(g.getPrimaryParent(v.pathOf("X"))).toBe(v.pathOf("A"));
    expect(g.getReuseParents(v.pathOf("X"))).toEqual([]);
    // 仍然有“无此”这条未解析的复用链接问题
    expect(g.issues.map((entry) => entry.kind)).toEqual(["unresolved-link"]);
  });

  it("成环检测：主父环与复用父环；优先断复用父边，绝不丢子笔记", () => {
    const v1 = new TestVault([
      { title: "根" },
      { title: "A", parent: "B" },
      { title: "B", parent: "A" },
      { title: "C", parent: "B" },
    ]);
    let g1 = v1.graph;
    const cycle1 = g1.issues.find((entry) => entry.kind === "cycle");
    expect(cycle1).toBeDefined();
    expect(v1.titlesOf(cycle1!.relatedPaths ?? [])).toEqual(["A", "B"]);
    expect(cycle1?.repair?.field).toBe("kmb_parent");
    // 遍历有环数据也不会死循环
    expect(g1.getChildren(v1.pathOf("A")).length).toBeGreaterThan(0);
    v1.applyPlan(planRepair(g1, cycle1!));
    g1 = v1.graph;
    expect(g1.issues.filter((entry) => entry.kind === "cycle")).toEqual([]);
    expect(g1.size()).toBe(4); // 没有任何笔记被删除

    const v2 = new TestVault([
      { title: "根" },
      { title: "A", parent: "根", reuse: ["B"] },
      { title: "B", parent: "A" },
    ]);
    let g2 = v2.graph;
    const cycle2 = g2.issues.find((entry) => entry.kind === "cycle");
    expect(cycle2?.repair).toEqual({
      type: "remove-link",
      path: v2.pathOf("A"),
      field: "kmb_reuse",
      index: 0,
    });
    v2.applyPlan(planRepair(g2, cycle2!));
    g2 = v2.graph;
    expect(g2.issues.filter((entry) => entry.kind === "cycle")).toEqual([]);
    expect(g2.getPrimaryParent(v2.pathOf("A"))).toBe(v2.pathOf("根"));
  });

  it("cycle guard: isAncestor / wouldCreateCycle", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "B", parent: "A" },
      { title: "C", parent: "A", reuse: ["根"] },
    ]);
    const g = v.graph;
    expect(g.isAncestor(v.pathOf("根"), v.pathOf("B"))).toBe(true);
    expect(g.isAncestor(v.pathOf("B"), v.pathOf("根"))).toBe(false);
    expect(g.wouldCreateCycle(v.pathOf("B"), v.pathOf("A"))).toBe(true);
    expect(g.wouldCreateCycle(v.pathOf("A"), v.pathOf("B"))).toBe(false);
    expect(g.wouldCreateCycle(v.pathOf("A"), v.pathOf("A"))).toBe(true);
  });
});
