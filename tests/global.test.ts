import { describe, expect, it } from "vitest";

import {
  buildGlobalLayout,
  estimateGlobalVisibleCount,
  GLOBAL_ALL_SAFE_LIMIT,
  GLOBAL_MIN_HEIGHT,
  GLOBAL_MIN_WIDTH,
  type GlobalLayout,
  type GlobalLayoutNode,
} from "../src/core/global";
import { KnowledgeGraph, type RawNodeInput, type ResolvedParent } from "../src/core/graph";

interface TestNode {
  path: string;
  title?: string;
  parent?: string;
}

const baseNodes: TestNode[] = [
  { path: "Root.md", title: "根" },
  { path: "A.md", title: "A", parent: "Root.md" },
  { path: "A1.md", title: "A1", parent: "A.md" },
  { path: "A2.md", title: "A2", parent: "A.md" },
  { path: "A1a.md", title: "A1a", parent: "A1.md" },
  { path: "B.md", title: "B", parent: "Root.md" },
  { path: "C.md", title: "C", parent: "Root.md" },
  { path: "C1.md", title: "C1", parent: "C.md" },
  { path: "C1a.md", title: "C1a", parent: "C1.md" },
];

function makeGraph(nodes: TestNode[] = baseNodes): KnowledgeGraph {
  const resolve = (link: string, sourcePath: string): ResolvedParent => {
    const target = nodes.find((node) => node.path === link || node.title === link);
    if (!target) return { status: "missing", path: null };
    if (target.path === sourcePath) return { status: "self", path: target.path };
    return { status: "ok", path: target.path };
  };
  const inputs: RawNodeInput[] = nodes.map((node) => ({
    path: node.path,
    title: node.title ?? node.path.replace(/\.md$/i, ""),
    aliases: [],
    parentLinks: node.parent ? [node.parent] : [],
  }));
  return new KnowledgeGraph("Root.md", inputs, resolve);
}

function byPath(layout: GlobalLayout): Map<string, GlobalLayoutNode> {
  return new Map(layout.nodes.map((node) => [node.path, node]));
}

describe("buildGlobalLayout 形态与层数", () => {
  const graph = makeGraph();

  it("中心为根、根在画布中心、同篇只出现一次", () => {
    const layout = buildGlobalLayout(graph, "Root.md", { maxDepth: 3 });
    const nodes = byPath(layout);
    expect(layout.nodes).toHaveLength(9);
    expect(layout.width).toBeGreaterThanOrEqual(GLOBAL_MIN_WIDTH);
    expect(layout.height).toBeGreaterThanOrEqual(GLOBAL_MIN_HEIGHT);
    const root = nodes.get("Root.md")!;
    expect(root.x).toBe(layout.width / 2);
    expect(root.y).toBe(layout.height / 2);
    expect(root.side).toBe("center");
    expect(layout.nodes.map((node) => node.path).sort()).toEqual(
      baseNodes.map((node) => node.path).sort()
    );
    expect(layout.edges).toHaveLength(8);
  });

  it("第一层按子树大小分到左右两侧；子树向外展开", () => {
    const layout = buildGlobalLayout(graph, "Root.md", { maxDepth: 3 });
    const nodes = byPath(layout);
    // A(4) / C(3) / B(1) → A 左；C、B 右，左右各 4。
    expect(nodes.get("A.md")!.side).toBe("left");
    expect(nodes.get("C.md")!.side).toBe("right");
    expect(nodes.get("B.md")!.side).toBe("right");
    expect(nodes.get("A.md")!.x).toBeLessThan(layout.rootX);
    expect(nodes.get("B.md")!.x).toBeGreaterThan(layout.rootX);
    expect(nodes.get("C1.md")!.x).toBeGreaterThan(nodes.get("C.md")!.x);
    expect(nodes.get("A1.md")!.x).toBeLessThan(nodes.get("A.md")!.x);
    expect(nodes.get("A1a.md")!.side).toBe("left");
    expect(nodes.get("C1a.md")!.side).toBe("right");
    for (const edge of layout.edges) {
      expect(nodes.get(edge.to)!.side).toBe(edge.side);
    }
  });

  it("默认 2 层 = 中心 + 子 + 孙；第 3 层先不显示", () => {
    const layout = buildGlobalLayout(graph, "Root.md", { maxDepth: 2 });
    const nodes = byPath(layout);
    expect(layout.nodes).toHaveLength(7);
    expect(nodes.has("A1a.md")).toBe(false);
    expect(nodes.has("C1a.md")).toBe(false);
    expect(nodes.get("A1.md")!.cutoff).toBe(true);
    expect(nodes.get("C1.md")!.cutoff).toBe(true);
    expect(nodes.get("A.md")!.cutoff).toBe(false);
  });

  it("3 层 / 全部显示到叶子", () => {
    const layout3 = buildGlobalLayout(graph, "Root.md", { maxDepth: 3 });
    const layoutAll = buildGlobalLayout(graph, "Root.md", {
      maxDepth: Number.POSITIVE_INFINITY,
    });
    expect(layout3.nodes).toHaveLength(9);
    expect(layoutAll.nodes).toHaveLength(9);
    expect(byPath(layoutAll).get("A1a.md")!.cutoff).toBe(false);
  });

  it("1 层只显示中心与直接子", () => {
    const layout = buildGlobalLayout(graph, "Root.md", { maxDepth: 1 });
    const nodes = byPath(layout);
    expect(layout.nodes).toHaveLength(4);
    expect(nodes.get("A.md")!.cutoff).toBe(true);
    expect(nodes.has("A1.md")).toBe(false);
  });

  it("以非根为中心时只向下展开，不显示父 / 祖先 / 兄弟", () => {
    const layout = buildGlobalLayout(graph, "A.md", { maxDepth: 3 });
    expect(layout.nodes.map((node) => node.path).sort()).toEqual(
      ["A.md", "A1.md", "A1a.md", "A2.md"].sort()
    );
    expect(layout.edges).toHaveLength(3);
    const root = byPath(layout).get("A.md")!;
    expect(root.side).toBe("center");
    expect(root.x).toBe(layout.width / 2);
    expect(root.y).toBe(layout.height / 2);
  });
});

describe("全部层安全阈值估算", () => {
  const graph = makeGraph();

  it("按层数 / 折叠状态估算可见节点数", () => {
    expect(estimateGlobalVisibleCount(graph, "Root.md", 2)).toBe(7);
    expect(estimateGlobalVisibleCount(graph, "Root.md", 2, new Set(["A.md"]))).toBe(5);
    expect(estimateGlobalVisibleCount(graph, "Root.md", Number.POSITIVE_INFINITY)).toBe(9);
    expect(
      estimateGlobalVisibleCount(graph, "Root.md", Number.POSITIVE_INFINITY, new Set(["A.md"]))
    ).toBe(6);
    expect(estimateGlobalVisibleCount(graph, "Missing.md", 2)).toBe(0);
  });

  it("安全阈值是一个正数，全部层结果可用于降级判断", () => {
    expect(GLOBAL_ALL_SAFE_LIMIT).toBeGreaterThan(0);
    expect(
      estimateGlobalVisibleCount(graph, "Root.md", Number.POSITIVE_INFINITY)
    ).toBeLessThan(GLOBAL_ALL_SAFE_LIMIT);
  });
});

describe("buildGlobalLayout 折叠与边界", () => {
  const graph = makeGraph();

  it("折叠节点隐藏其全部后代", () => {
    const layout = buildGlobalLayout(graph, "Root.md", {
      maxDepth: 3,
      collapsed: new Set(["A1.md"]),
    });
    const nodes = byPath(layout);
    expect(layout.nodes).toHaveLength(8);
    expect(nodes.has("A1a.md")).toBe(false);
    expect(nodes.get("A1.md")!.collapsed).toBe(true);
    expect(nodes.get("A1.md")!.childrenEligible).toBe(true);
    expect(nodes.get("A1.md")!.cutoff).toBe(false);
  });

  it("折叠第一层子树", () => {
    const layout = buildGlobalLayout(graph, "Root.md", {
      maxDepth: 3,
      collapsed: new Set(["A.md"]),
    });
    const nodes = byPath(layout);
    expect(layout.nodes).toHaveLength(6);
    expect(nodes.has("A.md")).toBe(true);
    expect(nodes.get("A.md")!.side).toBe("left");
    expect(nodes.get("C.md")!.side).toBe("right");
    expect(nodes.has("A1.md")).toBe(false);
    expect(nodes.get("A.md")!.collapsed).toBe(true);
    expect(nodes.get("A.md")!.cutoff).toBe(false);
  });

  it("切层数或折叠不改变第一层的左右归属", () => {
    for (const maxDepth of [1, 2, 3, Number.POSITIVE_INFINITY]) {
      const layout = buildGlobalLayout(graph, "Root.md", { maxDepth });
      const nodes = byPath(layout);
      expect(nodes.get("A.md")!.side).toBe("left");
      expect(nodes.get("C.md")!.side).toBe("right");
      expect(nodes.get("B.md")!.side).toBe("right");
    }
    const collapsedLayout = buildGlobalLayout(graph, "Root.md", {
      maxDepth: 3,
      collapsed: new Set(["A.md"]),
    });
    const collapsed = byPath(collapsedLayout);
    expect(collapsed.get("A.md")!.side).toBe("left");
    expect(collapsed.get("C.md")!.side).toBe("right");
    expect(collapsed.get("B.md")!.side).toBe("right");
  });

  it("只有根时画布仍为最小固定尺寸并居中", () => {
    const graphOnlyRoot = makeGraph([{ path: "Root.md", title: "根" }]);
    const layout = buildGlobalLayout(graphOnlyRoot, "Root.md", { maxDepth: 2 });
    expect(layout.nodes).toHaveLength(1);
    expect(layout.edges).toEqual([]);
    const root = layout.nodes[0]!;
    expect(root.x).toBe(layout.width / 2);
    expect(root.y).toBe(layout.height / 2);
    expect(layout.width).toBe(GLOBAL_MIN_WIDTH);
    expect(layout.height).toBe(GLOBAL_MIN_HEIGHT);
    expect(root.hasChildren).toBe(false);
  });

  it("中心不存在返回空布局", () => {
    const layout = buildGlobalLayout(graph, "Missing.md", { maxDepth: 2 });
    expect(layout.nodes).toEqual([]);
    expect(layout.edges).toEqual([]);
    expect(layout.visibleCount).toBe(0);
  });

  it("环中的祖先不会被无限展开", () => {
    const cyclic = makeGraph([
      { path: "A.md", title: "A", parent: "B.md" },
      { path: "B.md", title: "B", parent: "A.md" },
    ]);
    const layout = buildGlobalLayout(cyclic, "A.md", { maxDepth: 5 });
    expect(layout.nodes.map((node) => node.path).sort()).toEqual(["A.md", "B.md"]);
    expect(byPath(layout).get("B.md")!.hasChildren).toBe(false);
  });
});

describe("buildGlobalLayout 深链（迭代遍历）", () => {
  it("三千层线性父子链默认 2 层 / 全部都不爆栈", () => {
    const count = 3000;
    const chain: TestNode[] = Array.from({ length: count }, (_, index) => ({
      path: `n${index}.md`,
      title: `n${index}`,
      parent: index === 0 ? undefined : `n${index - 1}.md`,
    }));
    const graph = makeGraph(chain);
    const twoLayers = buildGlobalLayout(graph, "n0.md", { maxDepth: 2 });
    expect(twoLayers.nodes.map((node) => node.path).sort()).toEqual([
      "n0.md",
      "n1.md",
      "n2.md",
    ]);
    const all = buildGlobalLayout(graph, "n0.md", { maxDepth: Number.POSITIVE_INFINITY });
    expect(all.nodes).toHaveLength(count);
    expect(all.edges).toHaveLength(count - 1);
    expect(all.nodes.map((node) => node.path).sort()).toEqual(chain.map((node) => node.path).sort());
  });
});

describe("buildGlobalLayout 可变节点尺寸", () => {
  it("按 measureNodeSize 使用每个节点的实际宽高，根仍居中、左右展开", () => {
    const graph = makeGraph();
    const layout = buildGlobalLayout(graph, "Root.md", {
      maxDepth: 2,
      measureNodeSize: (title, depth) => ({
        width: depth === 0 ? 200 : 80 + title.length * 10,
        height: depth === 0 ? 43 : 33,
      }),
    });
    const nodes = byPath(layout);
    expect(nodes.get("Root.md")!.width).toBe(200);
    expect(nodes.get("Root.md")!.height).toBe(43);
    expect(nodes.get("A.md")!.width).toBe(90);
    expect(nodes.get("A.md")!.height).toBe(33);
    expect(nodes.get("Root.md")!.x).toBe(layout.width / 2);
    expect(nodes.get("A.md")!.x).toBeLessThan(nodes.get("Root.md")!.x);
    expect(nodes.get("C.md")!.x).toBeGreaterThan(nodes.get("Root.md")!.x);
    expect(nodes.get("A1.md")!.x).toBeLessThan(nodes.get("A.md")!.x);
    expect(nodes.get("C1.md")!.x).toBeGreaterThan(nodes.get("C.md")!.x);
    expect(layout.width).toBeGreaterThanOrEqual(GLOBAL_MIN_WIDTH);
  });
});
