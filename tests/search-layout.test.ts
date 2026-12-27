import { describe, expect, it } from "vitest";

import {
  buildFocusModel,
  buildGlobalTree,
  layoutGlobalTree,
  pickNearestInDirection,
} from "../src/core/layout";
import { SearchIndex } from "../src/core/search";
import { TestVault } from "./helpers";

describe("搜索", () => {
  it("标题 / 别名匹配、排序、包含未归类", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "认知科学", parent: "根", aliases: ["认知"] },
      { title: "学习科学", parent: "根", aliases: ["学习"] },
      { title: "组块化", aliases: ["chunking", "认知组块"] },
      { title: "记忆", parent: "根" },
    ]);
    const index = new SearchIndex();
    index.rebuild(v.graph);
    expect(index.size).toBe(5);
    expect(index.search("")).toEqual([]);

    const byTitle = index.search("认知");
    expect(byTitle[0].title).toBe("认知科学"); // 标题前缀优先于别名包含
    expect(byTitle.map((r) => r.title)).toContain("组块化"); // 别名包含
    expect(byTitle.map((r) => r.title)).toContain("认知科学");

    expect(index.search("认知组块")[0].title).toBe("组块化"); // 别名精确
    expect(index.search("CHUNKING")[0].title).toBe("组块化"); // 大小写不敏感
    expect(index.search("组块")[0].title).toBe("组块化");
    expect(index.search("根").map((r) => r.title)).toContain("根");
    expect(index.search("zzz")).toEqual([]);
  });
});

describe("聚焦视图模型", () => {
  it("父 / 子 / 相关 / 兄弟", () => {
    const v = new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "B", parent: "根", reuse: ["A"] },
      { title: "C", parent: "A" },
      { title: "R", related: ["A"] },
    ]);
    const model = buildFocusModel(v.graph, v.pathOf("A"))!;
    expect(model.center).toBe(v.pathOf("A"));
    expect(v.titlesOf(model.parents.map((e) => e.path))).toEqual(["根"]);
    expect(model.children.map((e) => [v.graph.get(e.path)?.title, e.via])).toEqual([
      ["C", "primary"],
      ["B", "reuse"],
    ]);
    expect(v.titlesOf(model.related)).toEqual(["R"]);
    expect(v.titlesOf(model.siblings.map((e) => e.path))).toEqual(["B"]);
    expect(buildFocusModel(v.graph, "K/不存在.md")).toBeNull();
  });
});

describe("全局树模型", () => {
  function makeVault(): TestVault {
    return new TestVault([
      { title: "根" },
      { title: "A", parent: "根" },
      { title: "B", parent: "根" },
      { title: "A1", parent: "A" },
      { title: "A1a", parent: "A1" },
      { title: "A2", parent: "A" },
      { title: "B1", parent: "B" },
      { title: "X", parent: "A" },
      { title: "R", reuse: ["根"] }, // 无主父：但仍作为“根”的复用子出现
    ]);
  }

  it("默认 2 层 / 3 层 / 全部；复用子与未归类节点", () => {
    const v = makeVault();
    const root = v.pathOf("根");
    const tree2 = buildGlobalTree(v.graph, root, {
      depthLimit: 2,
      collapsed: new Set(),
      locallyExpanded: new Set(),
    });
    const paths2 = tree2.instances.map((i) => v.graph.get(i.path)?.title);
    expect(paths2).toContain("A1");
    expect(paths2).toContain("R"); // 根的复用子
    expect(paths2).not.toContain("A1a"); // A1a 在 A1 下，深度 3
    // 深度 2 的 A 仍有下级且未到上限 → 显示折叠点；A1 到达上限 → 显示上限点
    expect(tree2.instances.find((i) => i.path === root)?.marker).toBe("collapse");
    expect(tree2.instances.find((i) => i.path === v.pathOf("A"))?.marker).toBe("collapse");
    expect(tree2.instances.find((i) => i.path === v.pathOf("A1"))?.marker).toBe("limit");
    expect(tree2.instances.find((i) => i.path === v.pathOf("A2"))?.marker).toBeNull();

    const tree3 = buildGlobalTree(v.graph, root, {
      depthLimit: 3,
      collapsed: new Set(),
      locallyExpanded: new Set(),
    });
    expect(tree3.instances.map((i) => v.graph.get(i.path)?.title)).toContain("A1a");

    // 从 A 出发，全部层数
    const treeAll = buildGlobalTree(v.graph, v.pathOf("A"), {
      depthLimit: -1,
      collapsed: new Set(),
      locallyExpanded: new Set(),
    });
    expect(treeAll.instances.map((i) => v.graph.get(i.path)?.title)).toEqual(["A", "A1", "A1a", "A2", "X"]);
  });

  it("折叠 / 展开 / 局部展开 / 复用重复出现 / 环保护", () => {
    const v = makeVault();
    const root = v.pathOf("根");
    const collapsed = new Set([v.pathOf("A")]);
    const tree = buildGlobalTree(v.graph, root, { depthLimit: 3, collapsed, locallyExpanded: new Set() });
    expect(tree.instances.map((i) => v.graph.get(i.path)?.title)).not.toContain("A1");
    const a = tree.instances.find((i) => i.path === v.pathOf("A"));
    expect(a?.marker).toBe("expand");
    expect(a?.collapsed).toBe(true);

    // 深度 2 时 A1 有子节点且未展开 → limit 点；加入 locallyExpanded 后展开整支
    const limited = buildGlobalTree(v.graph, root, { depthLimit: 2, collapsed: new Set(), locallyExpanded: new Set() });
    expect(limited.instances.find((i) => i.path === v.pathOf("A1"))?.marker).toBe("limit");
    const expanded = buildGlobalTree(v.graph, root, {
      depthLimit: 2,
      collapsed: new Set(),
      locallyExpanded: new Set([v.pathOf("A1")]),
    });
    expect(expanded.instances.map((i) => v.graph.get(i.path)?.title)).toContain("A1a");

    // X 没有子节点；给 A 复用子 R 已在“根”下出现（复用重复节点各占一个实例）
    const reuseInstances = buildGlobalTree(v.graph, root, { depthLimit: -1, collapsed: new Set(), locallyExpanded: new Set() })
      .instances.filter((i) => i.path === v.pathOf("R"));
    expect(reuseInstances.length).toBeGreaterThanOrEqual(1);
    expect(reuseInstances.some((i) => i.via === "reuse")).toBe(true);

    // 环保护：坏数据环不会无限展开（TestVault 显式构造 A↔B）
    const v2 = new TestVault([
      { title: "A", parent: "B" },
      { title: "B", parent: "A" },
    ]);
    const tree2 = buildGlobalTree(v2.graph, v2.pathOf("A"), {
      depthLimit: -1,
      collapsed: new Set(),
      locallyExpanded: new Set(),
      maxInstances: 100,
    });
    expect(tree2.instances.length).toBeLessThanOrEqual(4);
  });

  it("最大实例数保护", () => {
    const specs: { title: string; parent?: string }[] = [{ title: "根" }];
    for (let i = 1; i <= 50; i += 1) specs.push({ title: `子${i}`, parent: "根" });
    const v = new TestVault(specs);
    const tree = buildGlobalTree(v.graph, v.pathOf("根"), {
      depthLimit: -1,
      collapsed: new Set(),
      locallyExpanded: new Set(),
      maxInstances: 10,
    });
    expect(tree.truncated).toBe(true);
    expect(tree.instances.length).toBeLessThanOrEqual(10);
  });
});

describe("全局树布局与键盘方向导航", () => {
  function bigVault(): TestVault {
    const specs: { title: string; parent?: string }[] = [{ title: "根" }];
    for (let i = 1; i <= 8; i += 1) {
      const branch = `分支${i}`;
      specs.push({ title: branch, parent: "根" });
      for (let j = 1; j <= 3; j += 1) specs.push({ title: `${branch}-${j}`, parent: branch });
    }
    return new TestVault(specs);
  }

  it("以中心向四周发散、根居中、边数正确、坐标非负", () => {
    const v = bigVault();
    const tree = buildGlobalTree(v.graph, v.pathOf("根"), {
      depthLimit: 2,
      collapsed: new Set(),
      locallyExpanded: new Set(),
    });
    const layout = layoutGlobalTree(tree);
    expect(layout.nodes.length).toBe(tree.instances.length);
    expect(layout.edges.length).toBe(tree.instances.length - 1);
    expect(layout.nodes.every((n) => n.x >= 0 && n.y >= 0)).toBe(true);
    const root = layout.nodes.find((n) => n.side === "root")!;
    expect(root.x).toBeCloseTo(layout.width / 2, 5);
    expect(root.y).toBeCloseTo(layout.height / 2, 5);
    const depth1 = layout.nodes.filter((n) => n.depth === 1);
    expect(depth1.length).toBe(8);
    // 8 个等重一级分支从 -90° 起顺时针铺满 360°，四个方向都有分支。
    expect(new Set(depth1.map((n) => n.side))).toEqual(new Set(["top", "right", "bottom", "left"]));
    const radius1 = new Set(
      depth1.map((n) => Math.round(Math.hypot(n.x - root.x, n.y - root.y) * 1000) / 1000)
    );
    expect(radius1.size).toBe(1);
    const depth2 = layout.nodes.filter((n) => n.depth === 2);
    expect(depth2.length).toBe(24);
    const radius2 = Math.hypot(depth2[0].x - root.x, depth2[0].y - root.y);
    expect(radius2).toBeGreaterThan([...radius1][0]);
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
  });

  it("径向布局的节点矩形不重叠", () => {
    const v = bigVault();
    const tree = buildGlobalTree(v.graph, v.pathOf("根"), {
      depthLimit: 2,
      collapsed: new Set(),
      locallyExpanded: new Set(),
    });
    const layout = layoutGlobalTree(tree);
    for (let i = 0; i < layout.nodes.length; i += 1) {
      for (let j = i + 1; j < layout.nodes.length; j += 1) {
        const a = layout.nodes[i];
        const b = layout.nodes[j];
        const dx = Math.abs(a.x - b.x);
        const dy = Math.abs(a.y - b.y);
        const overlaps = dx < (a.width + b.width) / 2 - 0.01 && dy < (a.height + b.height) / 2 - 0.01;
        expect(overlaps, `${a.path} 与 ${b.path} 重叠`).toBe(false);
      }
    }
  });

  it("方向键导航：按屏幕方位选出最近节点", () => {
    const items = [
      { id: "center", cx: 100, cy: 100, width: 60, height: 24 },
      { id: "right", cx: 200, cy: 100, width: 60, height: 24 },
      { id: "right-up", cx: 200, cy: 60, width: 60, height: 24 },
      { id: "down", cx: 100, cy: 200, width: 60, height: 24 },
      { id: "left", cx: 0, cy: 100, width: 60, height: 24 },
      { id: "up", cx: 100, cy: 0, width: 60, height: 24 },
    ];
    expect(pickNearestInDirection(items, "center", "right")).toBe("right");
    expect(pickNearestInDirection(items, "center", "down")).toBe("down");
    expect(pickNearestInDirection(items, "center", "left")).toBe("left");
    expect(pickNearestInDirection(items, "center", "up")).toBe("up");
    expect(pickNearestInDirection(items, "missing", "right")).toBeNull();
  });
});
