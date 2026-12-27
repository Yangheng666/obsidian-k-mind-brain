import { describe, expect, it } from "vitest";

import {
  planAddReuseParent,
  planDeletionCoordination,
  planDisconnectPrimaryParent,
  planDisconnectRelated,
  planDisconnectReuseParent,
  planRelationAction,
  planSetPrimaryParent,
} from "../src/core/operations";
import { TestVault } from "./helpers";

function primaryTitle(v: TestVault, title: string): string | null {
  const path = v.graph.getPrimaryParent(v.pathOf(title));
  return path ? v.graph.get(path)?.title ?? null : null;
}
function reuseTitles(v: TestVault, title: string): string[] {
  return v.titlesOf(v.graph.getReuseParents(v.pathOf(title)));
}
function relatedTitles(v: TestVault, title: string): string[] {
  return v.titlesOf(v.graph.getRelated(v.pathOf(title)));
}
function childTitles(v: TestVault, title: string): string[] {
  return v.titlesOf(v.graph.getChildren(v.pathOf(title)).map((edge) => edge.path));
}

describe("关系动作：分解（子）", () => {
  it("新建子节点：parent = 当前中心", () => {
    const v = new TestVault([{ title: "根" }, { title: "A", parent: "根" }]);
    const plan = planRelationAction(v.graph, v.pathOf("根"), "child", "新子", null, v.ctx());
    expect(plan.rejected).toBeUndefined();
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].kind).toBe("create");
    expect(plan.steps[0].edit.parent).toBe("根");
    v.applyPlan(plan);
    expect(primaryTitle(v, "新子")).toBe("根");
    expect(childTitles(v, "根")).toContain("新子");
    expect(v.graph.issues).toEqual([]);
  });

  it("复用已有节点：无主父 → 成为主父；已有主父 → 加复用父；已是子节点 → 无操作", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "B" },
      { title: "X", parent: "根" },
    ]);
    // B 无主父，成为 A 的主父子节点
    let plan = planRelationAction(v.graph, v.pathOf("A"), "child", "B", v.pathOf("B"), v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "B")).toBe("A");

    // X 已有主父“根”，加 A 为复用父
    plan = planRelationAction(v.graph, v.pathOf("A"), "child", "X", v.pathOf("X"), v.ctx());
    expect(plan.steps[0].edit.reuse).toEqual(["A"]);
    v.applyPlan(plan);
    expect(primaryTitle(v, "X")).toBe("根");
    expect(reuseTitles(v, "X")).toContain("A");
    expect(v.graph.getChildren(v.pathOf("A")).map((e) => [v.graph.get(e.path)?.title, e.via])).toEqual([
      ["B", "primary"],
      ["X", "reuse"],
    ]);

    // 再复用一次：无操作
    plan = planRelationAction(v.graph, v.pathOf("A"), "child", "X", v.pathOf("X"), v.ctx());
    expect(plan.steps).toEqual([]);
    expect(plan.notices[0]).toContain("已经是");
  });

  it("拒绝自己、根笔记与成环", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "B", parent: "A" },
      { title: "C", parent: "A" },
    ]);
    const ctx = v.ctx();
    expect(planRelationAction(v.graph, v.pathOf("A"), "child", "A", v.pathOf("A"), ctx).rejected).toContain("自己");
    expect(planRelationAction(v.graph, v.pathOf("A"), "child", "根", v.pathOf("根"), ctx).rejected).toContain("根");
    // C 的主父是 A；把 A 放到 C 下面会成环
    const plan = planRelationAction(v.graph, v.pathOf("C"), "child", "A", v.pathOf("A"), ctx);
    expect(plan.rejected).toContain("成环");
    expect(plan.steps).toEqual([]);
  });
});

describe("关系动作：总结（父）", () => {
  it("新建父节点：旧主父进入复用父；没有旧主父则只设主父", () => {
    const v = new TestVault([{ title: "根" }, { title: "A", parent: "根" }, { title: "B" }]);
    let plan = planRelationAction(v.graph, v.pathOf("A"), "parent", "新父", null, v.ctx());
    expect(plan.steps.map((s) => s.kind)).toEqual(["create", "update"]);
    v.applyPlan(plan);
    expect(primaryTitle(v, "A")).toBe("新父");
    expect(reuseTitles(v, "A")).toEqual(["根"]);
    expect(v.graph.issues).toEqual([]);

    plan = planRelationAction(v.graph, v.pathOf("B"), "parent", "另一个父", null, v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "B")).toBe("另一个父");
    expect(reuseTitles(v, "B")).toEqual([]);
  });

  it("根笔记不能有父节点", () => {
    const v = new TestVault([{ title: "根" }]);
    expect(planRelationAction(v.graph, v.pathOf("根"), "parent", "新父", null, v.ctx()).rejected).toContain("根笔记");
  });

  it("复用已有节点：已有主父 → 加复用父不改主父；无主父 → 设为主父；成环拒绝", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "X", parent: "根" },
      { title: "B", parent: "A" },
      { title: "C", parent: "B" },
    ]);
    let plan = planRelationAction(v.graph, v.pathOf("A"), "parent", "X", v.pathOf("X"), v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "A")).toBe("根");
    expect(reuseTitles(v, "A")).toEqual(["X"]);

    // 无主父的 D 复用为父
    v.nodes.set("K/D.md", {
      path: "K/D.md",
      title: "D",
      reuse: [],
      related: [],
      aliases: [],
    });
    v.rebuild();
    plan = planRelationAction(v.graph, v.pathOf("D"), "parent", "X", v.pathOf("X"), v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "D")).toBe("X");

    // C 在 B 下面；让 C 成为 B 的父会成环
    plan = planRelationAction(v.graph, v.pathOf("B"), "parent", "C", v.pathOf("C"), v.ctx());
    expect(plan.rejected).toContain("成环");
  });
});

describe("关系动作：联系（相关）", () => {
  it("新建相关：关系写在新建笔记一侧，新笔记未归类但相关区互见", () => {
    const v = new TestVault([{ title: "根" }, { title: "A", parent: "根" }]);
    const plan = planRelationAction(v.graph, v.pathOf("A"), "related", "新相关", null, v.ctx());
    expect(plan.steps[0].kind).toBe("create");
    expect(plan.steps[0].edit).toEqual({ related: ["A"] });
    v.applyPlan(plan);
    expect(relatedTitles(v, "新相关")).toEqual(["A"]);
    expect(relatedTitles(v, "A")).toEqual(["新相关"]);
    expect(primaryTitle(v, "新相关")).toBeNull();
    expect(v.titlesOf(v.graph.getUncategorized().map((i) => i.path))).toEqual(["新相关"]);
    expect(v.graph.issues).toEqual([]);
  });

  it("复用已有节点：写在当前中心侧；已相关不重复；拒绝自己；对方已声明则去重", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "X", parent: "根" },
      { title: "Y", parent: "根", related: ["A"] },
    ]);
    let plan = planRelationAction(v.graph, v.pathOf("A"), "related", "X", v.pathOf("X"), v.ctx());
    expect(plan.steps[0].edit.related).toEqual(["X"]);
    v.applyPlan(plan);
    expect(relatedTitles(v, "A")).toEqual(["X", "Y"]);
    expect(relatedTitles(v, "X")).toEqual(["A"]);
    expect(v.graph.get(v.pathOf("X"))?.related).toEqual([]); // 只写在发起方 A

    plan = planRelationAction(v.graph, v.pathOf("A"), "related", "X", v.pathOf("X"), v.ctx());
    expect(plan.steps).toEqual([]);

    plan = planRelationAction(v.graph, v.pathOf("A"), "related", "Y", v.pathOf("Y"), v.ctx());
    expect(plan.steps).toEqual([]); // Y 已声明 A → 已相关，不重复写

    expect(planRelationAction(v.graph, v.pathOf("A"), "related", "A", v.pathOf("A"), v.ctx()).rejected).toContain("自己");
  });
});

describe("关系动作：同级", () => {
  it("新建同级：parent = 当前中心的主父；中心无主父时禁用/拒绝", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "P", parent: "根" },
      { title: "C", parent: "P" },
      { title: "孤" },
    ]);
    let plan = planRelationAction(v.graph, v.pathOf("C"), "sibling", "新同级", null, v.ctx());
    expect(plan.steps[0].edit).toEqual({ parent: "P" });
    v.applyPlan(plan);
    expect(primaryTitle(v, "新同级")).toBe("P");
    expect(v.graph.getSiblings(v.pathOf("C")).map((e) => v.graph.get(e.path)?.title)).toContain("新同级");

    plan = planRelationAction(v.graph, v.pathOf("孤"), "sibling", "X", null, v.ctx());
    expect(plan.rejected).toContain("没有主父");
  });

  it("复用已有节点：无主父 → 同一主父；已有主父 → 加主父为复用父；拒绝自己/成环", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "P", parent: "根" },
      { title: "C", parent: "P" },
      { title: "Q", parent: "根" },
      { title: "X", parent: "Q" },
      { title: "孤" },
    ]);
    // 孤 → 主父 P
    let plan = planRelationAction(v.graph, v.pathOf("C"), "sibling", "孤", v.pathOf("孤"), v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "孤")).toBe("P");

    // X 已有主父 Q → 加 P 为复用父，成为 C 的“复用同级”
    plan = planRelationAction(v.graph, v.pathOf("C"), "sibling", "X", v.pathOf("X"), v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "X")).toBe("Q");
    expect(reuseTitles(v, "X")).toEqual(["P"]);
    expect(v.graph.getSiblings(v.pathOf("C")).map((e) => [v.graph.get(e.path)?.title, e.via])).toContainEqual(["X", "reuse"]);

    expect(planRelationAction(v.graph, v.pathOf("C"), "sibling", "C", v.pathOf("C"), v.ctx()).rejected).toContain("自己");
    expect(planRelationAction(v.graph, v.pathOf("C"), "sibling", "P", v.pathOf("P"), v.ctx()).rejected).toContain("父节点");
  });
});

describe("改主父 / 加复用父 / 断开", () => {
  it("改主父：旧主父进入复用父；目标若在复用父中会被移除", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "B", parent: "根" },
      { title: "X", parent: "A", reuse: ["B"] },
    ]);
    const plan = planSetPrimaryParent(v.graph, v.pathOf("X"), v.pathOf("B"), v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "X")).toBe("B");
    expect(reuseTitles(v, "X")).toEqual(["A"]);
    expect(v.graph.issues).toEqual([]);

    // 目标就是当前主父 → 无操作
    expect(planSetPrimaryParent(v.graph, v.pathOf("X"), v.pathOf("B"), v.ctx()).steps).toEqual([]);
    // 成环拒绝
    expect(planSetPrimaryParent(v.graph, v.pathOf("A"), v.pathOf("X"), v.ctx()).rejected).toContain("成环");
    // 根不可有父
    expect(planSetPrimaryParent(v.graph, v.pathOf("根"), v.pathOf("A"), v.ctx()).rejected).toContain("根笔记");
    // 自己
    expect(planSetPrimaryParent(v.graph, v.pathOf("A"), v.pathOf("A"), v.ctx()).rejected).toContain("自己");
  });

  it("加复用父：未归类节点第一个父成为主父；已有主父则只加复用父", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "P", parent: "根" },
      { title: "Q", parent: "根" },
      { title: "X", parent: "Q" },
      { title: "孤" },
    ]);
    let plan = planAddReuseParent(v.graph, v.pathOf("孤"), v.pathOf("P"), v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "孤")).toBe("P");
    expect(reuseTitles(v, "孤")).toEqual([]);

    plan = planAddReuseParent(v.graph, v.pathOf("X"), v.pathOf("P"), v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "X")).toBe("Q");
    expect(reuseTitles(v, "X")).toEqual(["P"]);

    expect(planAddReuseParent(v.graph, v.pathOf("X"), v.pathOf("P"), v.ctx()).steps).toEqual([]);
    expect(planAddReuseParent(v.graph, v.pathOf("X"), v.pathOf("Q"), v.ctx()).steps).toEqual([]);
    expect(planAddReuseParent(v.graph, v.pathOf("P"), v.pathOf("X"), v.ctx()).rejected).toContain("成环");
    expect(planAddReuseParent(v.graph, v.pathOf("根"), v.pathOf("P"), v.ctx()).rejected).toContain("根笔记");
  });

  it("断开主父：有复用父则提升第一个，否则进入未归类", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "B", parent: "根" },
      { title: "C", parent: "根" },
      { title: "X", parent: "A", reuse: ["B", "C"] },
      { title: "Y", parent: "A" },
    ]);
    let plan = planDisconnectPrimaryParent(v.graph, v.pathOf("X"), v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "X")).toBe("B");
    expect(reuseTitles(v, "X")).toEqual(["C"]);

    plan = planDisconnectPrimaryParent(v.graph, v.pathOf("Y"), v.ctx());
    v.applyPlan(plan);
    expect(primaryTitle(v, "Y")).toBeNull();
    expect(v.titlesOf(v.graph.getUncategorized().map((i) => i.path))).toContain("Y");
    expect(planDisconnectPrimaryParent(v.graph, v.pathOf("根"), v.ctx()).rejected).toContain("根笔记");
  });

  it("断开复用父：移除所有指向该节点的条目，保留其它关系", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根", reuse: ["B", "C", "B"] },
      { title: "B", parent: "根" },
      { title: "C", parent: "根" },
    ]);
    // 先修复重复项无关：直接验证移除所有 B
    const plan = planDisconnectReuseParent(v.graph, v.pathOf("A"), v.pathOf("B"));
    v.applyPlan(plan);
    expect(reuseTitles(v, "A")).toEqual(["C"]);
    expect(primaryTitle(v, "A")).toBe("根");
    expect(planDisconnectReuseParent(v.graph, v.pathOf("A"), v.pathOf("B")).steps).toEqual([]);
  });

  it("断开相关：双方声明都清理；单边声明也能清理；不删除笔记", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根", related: ["B", "C"] },
      { title: "B", parent: "根", related: ["A"] },
      { title: "C", parent: "根" },
    ]);
    let plan = planDisconnectRelated(v.graph, v.pathOf("A"), v.pathOf("B"));
    v.applyPlan(plan);
    expect(relatedTitles(v, "A")).toEqual(["C"]);
    expect(relatedTitles(v, "B")).toEqual([]);
    expect(v.graph.size()).toBe(4);

    plan = planDisconnectRelated(v.graph, v.pathOf("C"), v.pathOf("A"));
    v.applyPlan(plan);
    expect(relatedTitles(v, "A")).toEqual([]);
    expect(relatedTitles(v, "C")).toEqual([]);
    expect(planDisconnectRelated(v.graph, v.pathOf("A"), v.pathOf("B")).steps).toEqual([]);
  });
});

describe("删除前协调", () => {
  it("主父是待删节点的子节点：有复用父则提升，否则未归类；清理复用/相关引用；根拒绝", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "X", parent: "根" },
      { title: "Y", parent: "根" },
      { title: "C1", parent: "X" },
      { title: "C2", parent: "X", reuse: ["Y"], related: ["X"] },
      { title: "C3", parent: "根", reuse: ["X"] },
      { title: "C4", parent: "根", related: ["X"] },
      { title: "D", parent: "根" },
    ]);
    const plan = planDeletionCoordination(v.graph, v.pathOf("X"), v.ctx());
    if ("rejected" in plan) throw new Error(plan.rejected);
    expect(plan.primaryChildren.map((c) => [c.title, c.promotedTo ? v.graph.get(c.promotedTo)?.title : null])).toEqual([
      ["C1", null],
      ["C2", "Y"],
    ]);
    expect(plan.referenceOnly).toBe(2); // C3 复用引用 + C4 相关引用
    const xPath = v.pathOf("X");
    const applyEdits = {
      steps: plan.edits.map((entry) => ({ kind: "update" as const, path: entry.path, edit: entry.edit })),
      notices: [],
    };
    v.applyPlan(applyEdits);
    v.nodes.delete(xPath);
    v.rebuild();
    expect(primaryTitle(v, "C1")).toBeNull();
    expect(primaryTitle(v, "C2")).toBe("Y");
    expect(reuseTitles(v, "C2")).toEqual([]);
    expect(relatedTitles(v, "C2")).toEqual([]);
    expect(reuseTitles(v, "C3")).toEqual([]);
    expect(relatedTitles(v, "C4")).toEqual([]);
    expect(v.graph.issues).toEqual([]);
    expect(v.titlesOf(v.graph.getUncategorized().map((i) => i.path))).toContain("C1");

    const rootPlan = planDeletionCoordination(v.graph, v.pathOf("根"), v.ctx());
    expect("rejected" in rootPlan && rootPlan.rejected).toContain("根笔记");
  });
});
