import { describe, expect, it } from "vitest";

import { KnowledgeGraph, type RawNodeInput, type ResolvedParent } from "../src/core/graph";
import {
  planNodeDetach,
  planParentChange,
  planRelationAction,
  RELATION_ACTION_LABEL,
  relationActionDisabled,
  relationTargetDecision,
  searchRelationCandidates,
  type RelationAction,
  type RelationPlanContext,
} from "../src/core/relation";

interface TestNode {
  path: string;
  title?: string;
  parent?: string;
  aliases?: string[];
}

const nodes: TestNode[] = [
  { path: "Root.md", title: "根" },
  { path: "A.md", title: "A", parent: "Root.md" },
  { path: "A1.md", title: "A1", parent: "A.md" },
  { path: "A2.md", title: "A2", parent: "A.md" },
  { path: "B.md", title: "B", parent: "Root.md" },
  { path: "U.md", title: "U" },
  { path: "U1.md", title: "U1", parent: "U.md" },
  { path: "V.md", title: "V", aliases: ["别名示例"] },
];

function makeGraph(extra: TestNode[] = []): KnowledgeGraph {
  const allNodes = [...nodes, ...extra];
  const resolve = (link: string, sourcePath: string): ResolvedParent => {
    const target = allNodes.find((node) => node.path === link || node.title === link);
    if (!target) return { status: "missing", path: null };
    if (target.path === sourcePath) return { status: "self", path: target.path };
    return { status: "ok", path: target.path };
  };
  const inputs: RawNodeInput[] = allNodes.map((node) => ({
    path: node.path,
    title: node.title ?? node.path.replace(/\.md$/i, ""),
    aliases: node.aliases ?? [],
    parentLinks: node.parent ? [node.parent] : [],
  }));
  return new KnowledgeGraph("Root.md", inputs, resolve);
}

const graph = makeGraph();
const ctx = (newPath = "New.md"): RelationPlanContext => ({
  newNotePath: () => newPath,
});

describe("F04 动作可用性与已有目标校验（单父，无总结父）", () => {
  it("F04 只有分解（子）与同级两个动作；根 / 未归类中心不能建同级；分解子始终可用", () => {
    expect(Object.keys(RELATION_ACTION_LABEL).sort()).toEqual(["child", "sibling"]);
    expect(relationActionDisabled(graph, "Root.md", "sibling")).toContain("没有父节点");
    expect(relationActionDisabled(graph, "U.md", "sibling")).toContain("没有父节点");
    expect(relationActionDisabled(graph, "A.md", "child")).toBeNull();
    expect(relationActionDisabled(graph, "A.md", "sibling")).toBeNull();
  });

  it("旧“总结（父）”动作已移除：运行时传入也会被拒绝，不会误走同级逻辑", () => {
    const legacyAction = "parent" as unknown as RelationAction;
    expect(relationActionDisabled(graph, "U.md", legacyAction)).toContain("不支持");
    expect(planRelationAction(graph, "U.md", legacyAction, "旧父", null, ctx())).toMatchObject({
      kind: "reject",
    });
    expect(relationTargetDecision(graph, "U.md", legacyAction, "B.md")).toMatchObject({
      kind: "reject",
    });
  });

  it("已有父节点不能挂为第二个父节点下的子 / 同级", () => {
    expect(relationTargetDecision(graph, "A.md", "child", "B.md").kind).toBe("reject");
    expect(relationTargetDecision(graph, "A.md", "child", "B.md").message).toContain("已有父节点");
    expect(relationTargetDecision(graph, "A.md", "sibling", "A1.md").message).toContain("已有父节点");
    expect(relationTargetDecision(graph, "A.md", "child", "V.md").kind).toBe("ok");
  });

  it("自引用、根作子、无父同级被拒绝", () => {
    expect(relationTargetDecision(graph, "A.md", "child", "A.md").message).toContain("自己");
    expect(relationTargetDecision(graph, "A.md", "child", "Root.md").message).toContain("根笔记");
    expect(relationTargetDecision(graph, "U.md", "sibling", "V.md").message).toContain("没有父节点");
    expect(relationTargetDecision(graph, "A.md", "sibling", "Root.md").message).toContain("根笔记");
  });

  it("成环在子方向被拒绝，wouldCreateCycle 能识别祖先", () => {
    // U1 是 U 的子；把 U 挂到 U1 下会成环。
    expect(relationTargetDecision(graph, "U1.md", "child", "U.md").message).toContain("环");
    expect(graph.wouldCreateCycle("A1.md", "A.md")).toBe(true);
  });
});

describe("F08 拖拽设父 / 改父 / 移入未归类", () => {
  const graph = makeGraph();

  it("未归类节点拖到节点：直接接入单父树", () => {
    const plan = planParentChange(graph, "U.md", "A.md");
    expect(plan).toEqual({
      kind: "plan",
      steps: [{ kind: "update", path: "U.md", parentPath: "A.md" }],
      selectedPath: "U.md",
      replacesParent: false,
      previousParentPath: null,
      message: expect.stringContaining("挂到"),
    });
  });

  it("已有父节点拖到另一节点：计划替换旧父并标记 replacesParent", () => {
    const plan = planParentChange(graph, "A2.md", "B.md");
    expect(plan).toEqual({
      kind: "plan",
      steps: [{ kind: "update", path: "A2.md", parentPath: "B.md" }],
      selectedPath: "A2.md",
      replacesParent: true,
      previousParentPath: "A.md",
      message: expect.stringContaining("从「A」改为「B」"),
    });
  });

  it("拖到当前父节点无操作；根 / 自指 / 成环 / 缺失目标被拒绝", () => {
    expect(planParentChange(graph, "A2.md", "A.md")).toMatchObject({
      kind: "noop",
      selectedPath: "A2.md",
    });
    expect(planParentChange(graph, "Root.md", "A.md")).toMatchObject({ kind: "reject" });
    expect(planParentChange(graph, "A.md", "A.md")).toMatchObject({ kind: "reject" });
    expect(planParentChange(graph, "A.md", "A1.md")).toMatchObject({ kind: "reject" });
    expect(planParentChange(graph, "Missing.md", "A.md")).toMatchObject({ kind: "reject" });
    expect(planParentChange(graph, "A.md", "Missing.md")).toMatchObject({ kind: "reject" });
  });

  it("拖入未归类托盘：移除父节点；后代数保留在提示中；根拒绝、已未归类无操作", () => {
    const plan = planNodeDetach(graph, "A.md");
    expect(plan).toEqual({
      kind: "plan",
      steps: [{ kind: "update", path: "A.md", parentPath: null }],
      selectedPath: "A.md",
      replacesParent: true,
      previousParentPath: "Root.md",
      message: expect.stringContaining("2 个后代"),
    });
    expect(planNodeDetach(graph, "Root.md")).toMatchObject({ kind: "reject" });
    expect(planNodeDetach(graph, "U.md")).toMatchObject({ kind: "noop" });
  });
});

describe("F04 新建计划（只描述单父写入）", () => {
  it("新建子节点：N.parent = 当前中心", () => {
    const plan = planRelationAction(graph, "A.md", "child", "新子节点", null, ctx("新子节点.md"));
    expect(plan).toEqual({
      kind: "plan",
      steps: [{ kind: "create", path: "新子节点.md", parentPath: "A.md" }],
      selectedPath: "新子节点.md",
      openPath: "新子节点.md",
      message: expect.stringContaining("新子节点"),
    });
  });

  it("新建同级：S.parent = C 的父；根 / 无父中心禁用", () => {
    const plan = planRelationAction(graph, "A.md", "sibling", "新同级", null, ctx("NewSibling.md"));
    expect(plan.kind).toBe("plan");
    if (plan.kind !== "plan") return;
    expect(plan.steps).toEqual([
      { kind: "create", path: "NewSibling.md", parentPath: "Root.md" },
    ]);
    expect(planRelationAction(graph, "Root.md", "sibling", "新同级", null, ctx())).toMatchObject({
      kind: "reject",
    });
    expect(planRelationAction(graph, "U.md", "sibling", "新同级", null, ctx())).toMatchObject({
      kind: "reject",
    });
  });

  it("空标题不能新建", () => {
    expect(planRelationAction(graph, "A.md", "child", "  ", null, ctx())).toMatchObject({
      kind: "reject",
    });
  });
});

describe("F04 关联已有笔记（单父 / 无第二父）", () => {
  it("未归类节点可以作为子节点挂到当前中心", () => {
    const plan = planRelationAction(graph, "A.md", "child", "V", "V.md", ctx());
    expect(plan).toEqual({
      kind: "plan",
      steps: [{ kind: "update", path: "V.md", parentPath: "A.md" }],
      selectedPath: "V.md",
      openPath: null,
      message: expect.stringContaining("V"),
    });
  });

  it("已经是当前中心的子节点时无操作", () => {
    const plan = planRelationAction(graph, "Root.md", "child", "A", "A.md", ctx());
    expect(plan).toMatchObject({ kind: "noop", selectedPath: "A.md" });
    expect(plan).toHaveProperty("message", expect.stringContaining("已经是当前中心的子节点"));
  });

  it("同级：未归类节点挂到共享父；已是同级无操作；已有别的父被拒绝", () => {
    const plan = planRelationAction(graph, "A.md", "sibling", "V", "V.md", ctx());
    expect(plan).toEqual({
      kind: "plan",
      steps: [{ kind: "update", path: "V.md", parentPath: "Root.md" }],
      selectedPath: "V.md",
      openPath: null,
      message: expect.stringContaining("同级"),
    });
    expect(planRelationAction(graph, "A.md", "sibling", "B", "B.md", ctx())).toMatchObject({
      kind: "noop",
    });
    expect(planRelationAction(graph, "A.md", "sibling", "A1", "A1.md", ctx())).toMatchObject({
      kind: "reject",
    });
  });

  it("已有父节点 / 根 / 自己作为子节点被拒绝", () => {
    expect(planRelationAction(graph, "A.md", "child", "B", "B.md", ctx())).toMatchObject({
      kind: "reject",
    });
    expect(planRelationAction(graph, "A.md", "child", "Root", "Root.md", ctx())).toMatchObject({
      kind: "reject",
    });
    expect(planRelationAction(graph, "A.md", "child", "A", "A.md", ctx())).toMatchObject({
      kind: "reject",
    });
  });
});

describe("F04 标题 / 别名搜索", () => {
  it("搜索标题和别名；空查询不返回候选", () => {
    expect(searchRelationCandidates(graph, "A.md", "child", "", 50)).toEqual({
      candidates: [],
      totalMatches: 0,
    });
    const result = searchRelationCandidates(graph, "A.md", "child", "别名", 50);
    expect(result.totalMatches).toBe(1);
    expect(result.candidates[0]!.path).toBe("V.md");
    expect(result.candidates[0]!.aliases).toEqual(["别名示例"]);
    expect(result.candidates[0]!.decision.kind).toBe("ok");
  });

  it("状态按当前动作计算；limit 截断但 totalMatches 保留", () => {
    const result = searchRelationCandidates(graph, "A.md", "child", "A", 1);
    expect(result.totalMatches).toBeGreaterThan(1);
    expect(result.candidates).toHaveLength(1);
    const b = searchRelationCandidates(graph, "A.md", "child", "B", 50).candidates[0]!;
    expect(b.decision.kind).toBe("reject");
    expect(b.decision.message).toContain("已有父节点");
  });
});

describe("未解析旧父链的显式替换提醒", () => {
  const brokenGraph = makeGraph([{ path: "Broken.md", title: "Broken", parent: "Missing" }]);

  it("目标旧父链未解析时仍允许作为子节点关联，但决策与结果提示会写明替换", () => {
    const decision = relationTargetDecision(brokenGraph, "A.md", "child", "Broken.md");
    expect(decision).toEqual({ kind: "ok", message: expect.stringContaining("未生效") });
    const plan = planRelationAction(brokenGraph, "A.md", "child", "Broken", "Broken.md", ctx());
    expect(plan.kind).toBe("plan");
    if (plan.kind !== "plan") return;
    expect(plan.message).toContain("替换");
    expect(plan.steps).toEqual([{ kind: "update", path: "Broken.md", parentPath: "A.md" }]);
  });
});
