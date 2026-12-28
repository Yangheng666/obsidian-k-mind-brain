import { describe, expect, it } from "vitest";

import { KnowledgeGraph, type RawNodeInput, type ResolvedParent } from "../src/core/graph";
import {
  buildLinkZoneItems,
  buildNativeLinkIndex,
  collectNativeLinkRefs,
  NativeLinkIndex,
} from "../src/core/native-links";

describe("Obsidian 原生链接提取", () => {
  it("合并正文、嵌入与属性中的链接", () => {
    const refs = collectNativeLinkRefs({
      links: [{ link: "正文目标" }, { link: "  " }],
      embeds: [{ link: "嵌入目标" }],
      frontmatterLinks: [{ link: "属性目标" }],
    });
    expect(refs).toEqual([
      { link: "正文目标", origin: "link" },
      { link: "嵌入目标", origin: "embed" },
      { link: "属性目标", origin: "frontmatter" },
    ]);
  });

  it("缺失缓存时返回空数组", () => {
    expect(collectNativeLinkRefs(null)).toEqual([]);
    expect(collectNativeLinkRefs(undefined)).toEqual([]);
  });
});

describe("NativeLinkIndex 方向与去重", () => {
  const pathByLink: Record<string, string> = {
    A: "A.md",
    B: "B.md",
    C: "C.md",
    D: "D.md",
    E: "E.md",
    F: "F.md",
  };
  const index = buildNativeLinkIndex(
    [
      {
        path: "A.md",
        cache: {
          links: [{ link: "B" }, { link: "B" }, { link: "Missing" }, { link: "A" }],
          embeds: [{ link: "C" }],
          frontmatterLinks: [{ link: "D" }],
        },
      },
      { path: "B.md", cache: { links: [{ link: "A" }] } },
      { path: "C.md", cache: { embeds: [{ link: "A" }] } },
      { path: "D.md", cache: { frontmatterLinks: [{ link: "A" }] } },
      { path: "E.md", cache: { links: [{ link: "A" }] } },
      { path: "F.md", cache: { links: [{ link: "E" }] } },
    ],
    (link) => pathByLink[link] ?? null
  );

  it("同一目标的正文 / 嵌入 / 属性链接合并为一个出链", () => {
    expect(index.getOutgoing("A.md").sort()).toEqual(["B.md", "C.md", "D.md"]);
    expect(index.getIncoming("A.md").sort()).toEqual(["B.md", "C.md", "D.md", "E.md"]);
  });

  it("忽略缺失目标、自身链接，并合并出链 / 入链方向", () => {
    const links = index.getLinksFor("A.md");
    expect(links).toEqual(
      expect.arrayContaining([
        { path: "B.md", direction: "both" },
        { path: "C.md", direction: "both" },
        { path: "D.md", direction: "both" },
        { path: "E.md", direction: "in" },
      ])
    );
    expect(links).toHaveLength(4);
    expect(links.some((entry) => entry.path === "A.md")).toBe(false);
  });

  it("setOutgoing 替换旧关系并清理旧入链", () => {
    const local = new NativeLinkIndex();
    local.setOutgoing("S.md", ["A.md"]);
    expect(local.getIncoming("A.md")).toEqual(["S.md"]);
    local.setOutgoing("S.md", ["B.md"]);
    expect(local.getIncoming("A.md")).toEqual([]);
    expect(local.getIncoming("B.md")).toEqual(["S.md"]);
  });
});

describe("buildLinkZoneItems（结构去重 + 左侧链接区）", () => {
  interface TestNode {
    path: string;
    title: string;
    parent?: string;
  }
  const nodes: TestNode[] = [
    { path: "R.md", title: "根" },
    { path: "P.md", title: "父", parent: "R.md" },
    { path: "C.md", title: "中心", parent: "P.md" },
    { path: "K.md", title: "子", parent: "C.md" },
    { path: "S.md", title: "兄弟", parent: "P.md" },
    { path: "U.md", title: "U 出链辅助" },
    { path: "V.md", title: "V 入链辅助" },
    { path: "W.md", title: "W 双向辅助" },
    { path: "Z.md", title: "Z 未入图" },
  ];

  function resolve(link: string, sourcePath: string): ResolvedParent {
    const target = nodes.find((node) => node.path === link || node.title === link);
    if (!target) return { status: "missing", path: null };
    if (target.path === sourcePath) return { status: "self", path: target.path };
    return { status: "ok", path: target.path };
  }

  const graph = new KnowledgeGraph(
    "R.md",
    nodes
      .filter((node) => node.path !== "Z.md")
      .map<RawNodeInput>((node) => ({
        path: node.path,
        title: node.title,
        aliases: [],
        parentLinks: node.parent ? [node.parent] : [],
      })),
    resolve
  );

  const index = new NativeLinkIndex();
  // 中心显式指向结构节点（父 / 子 / 兄弟），它们必须被左区去重。
  index.setOutgoing("C.md", ["P.md", "K.md", "S.md", "U.md", "W.md", "Z.md", "C.md"]);
  index.setOutgoing("P.md", ["C.md"]);
  index.setOutgoing("K.md", ["C.md"]);
  index.setOutgoing("S.md", ["C.md"]);
  index.setOutgoing("V.md", ["C.md"]);
  index.setOutgoing("W.md", ["C.md"]);

  it("只保留非结构、在图内的链接目标，并按标题排序", () => {
    expect(buildLinkZoneItems(graph, index, "C.md")).toEqual([
      { path: "U.md", direction: "out" },
      { path: "V.md", direction: "in" },
      { path: "W.md", direction: "both" },
    ]);
  });

  it("中心不在图中时返回空", () => {
    expect(buildLinkZoneItems(graph, index, "Missing.md")).toEqual([]);
  });
});
