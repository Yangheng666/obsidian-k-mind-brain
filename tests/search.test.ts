import { describe, expect, it } from "vitest";

import { KnowledgeGraph, type RawNodeInput, type ResolvedParent } from "../src/core/graph";
import { searchKnowledgeNodes } from "../src/core/search";

interface TestNode {
  path: string;
  title: string;
  aliases?: string[];
  parent?: string;
}

function makeGraph(nodes: TestNode[]): KnowledgeGraph {
  const resolve = (link: string, sourcePath: string): ResolvedParent => {
    const target = nodes.find((node) => node.path === link || node.title === link);
    if (!target) return { status: "missing", path: null };
    if (target.path === sourcePath) return { status: "self", path: target.path };
    return { status: "ok", path: target.path };
  };
  const inputs: RawNodeInput[] = nodes.map((node) => ({
    path: node.path,
    title: node.title,
    aliases: node.aliases ?? [],
    parentLinks: node.parent ? [node.parent] : [],
  }));
  return new KnowledgeGraph("Root.md", inputs, resolve);
}

const nodes: TestNode[] = [
  { path: "Root.md", title: "根" },
  { path: "A.md", title: "Alpha", parent: "Root.md" },
  { path: "Z.md", title: "Alpha", parent: "Root.md" },
  { path: "Alias.md", title: "Gamma", aliases: ["alpha", "共享别名"], parent: "Root.md" },
  { path: "Prefix.md", title: "AlphaBeta", parent: "Root.md" },
  { path: "U.md", title: "Unlinked" },
  { path: "Nested.md", title: "Nested", parent: "U.md" },
  { path: "别名.md", title: "Delta", aliases: ["ALPHA 别名"], parent: "Root.md" },
];

const graph = makeGraph(nodes);

describe("F09 标题 / 别名搜索", () => {
  it("空查询 / 空白查询不返回候选", () => {
    expect(searchKnowledgeNodes(graph, "", 50)).toEqual({ hits: [], totalMatches: 0 });
    expect(searchKnowledgeNodes(graph, "   ", 50)).toEqual({ hits: [], totalMatches: 0 });
  });

  it("标题和别名大小写不敏感匹配；精确优先，同标题按路径稳定排序", () => {
    const result = searchKnowledgeNodes(graph, "alpha", 50);
    expect(result.totalMatches).toBe(5);
    expect(result.hits.map((hit) => hit.path)).toEqual([
      "A.md",
      "Z.md",
      "Alias.md",
      "Prefix.md",
      "别名.md",
    ]);
  });

  it("别名命中包含未归类节点；命中带未归类标记", () => {
    const result = searchKnowledgeNodes(graph, "共享", 50);
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toMatchObject({ path: "Alias.md", unclassified: false });
    const unclassified = searchKnowledgeNodes(graph, "unlinked", 50);
    expect(unclassified.hits[0]).toMatchObject({ path: "U.md", unclassified: true });
    const root = searchKnowledgeNodes(graph, "根", 50);
    expect(root.hits[0]).toMatchObject({ path: "Root.md", unclassified: false });
    // 未归类节点的后代有父，不算未归类顶层
    const nested = searchKnowledgeNodes(graph, "Nested", 50);
    expect(nested.hits[0]).toMatchObject({ path: "Nested.md", unclassified: false });
  });

  it("limit 截断但 totalMatches 保留", () => {
    const limited = searchKnowledgeNodes(graph, "alpha", 2);
    expect(limited.totalMatches).toBe(5);
    expect(limited.hits).toHaveLength(2);
  });

  it("1 万篇知识区标题 / 别名搜索首屏 < 100ms", () => {
    const many: TestNode[] = [{ path: "Root.md", title: "根" }];
    for (let i = 0; i < 10000; i += 1) {
      const id = String(i).padStart(5, "0");
      many.push({
        path: `notes/笔记${id}.md`,
        title: `笔记${id}`,
        aliases: [`alias-${id}`],
        parent: "Root.md",
      });
    }
    const bigGraph = makeGraph(many);
    const start = performance.now();
    const result = searchKnowledgeNodes(bigGraph, "笔记", 50);
    const elapsed = performance.now() - start;
    expect(result.totalMatches).toBe(10000);
    expect(result.hits).toHaveLength(50);
    expect(elapsed).toBeLessThan(100);
  });
});
