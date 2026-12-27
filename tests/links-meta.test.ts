import { describe, expect, it } from "vitest";

import {
  compareTitles,
  linkTextForPath,
  normalizeLinkText,
  parseLinkList,
  parseSingleLink,
  sanitizeNoteTitle,
  toWikilink,
  uniqueNotePath,
} from "../src/core/links";
import { rawMetaFromFrontmatter } from "../src/core/meta";
import { defaultRootPath, isInFolder, normalizeFolderPath, normalizeMdPath, titleFromPath } from "../src/core/paths";
import { createDefaultKmbData, effectiveRootPath, normalizeKmbData } from "../src/settings";

describe("链接解析", () => {
  it("解析 wikilink 的别名、锚点与裸链接", () => {
    expect(normalizeLinkText("[[认知科学]]")).toBe("认知科学");
    expect(normalizeLinkText("[[个人知识区/认知科学#记忆|认知]]")).toBe("个人知识区/认知科学");
    expect(normalizeLinkText("[[A|B]]")).toBe("A");
    expect(normalizeLinkText("  裸链接  ")).toBe("裸链接");
    expect(normalizeLinkText("")).toBeNull();
    expect(normalizeLinkText("[[   ]]")).toBeNull();
    expect(normalizeLinkText("[[#只有标题]]")).toBeNull();
  });

  it("解析单值 / 嵌套数组 / 列表字段", () => {
    expect(parseSingleLink([["A"], "B"])).toBe("A");
    expect(parseSingleLink(undefined)).toBeNull();
    expect(parseLinkList(["[[A]]", "B", ["[[C|别名]]"]])).toEqual(["A", "B", "C"]);
    expect(toWikilink("A/B")).toBe("[[A/B]]");
  });

  it("frontmatter → 节点元数据：别名、排序、类型、重复项保留", () => {
    const meta = rawMetaFromFrontmatter("个人知识区/组块.md", {
      kmb_parent: "[[认知科学]]",
      kmb_reuse: [["学习科学"], "[[学习科学]]"],
      kmb_related: "[[工作记忆#定义|工作记忆]]",
      kmb_order: "20",
      kmb_type: "material",
      aliases: ["组块化", "Chunking"],
    });
    expect(meta.title).toBe("组块");
    expect(meta.parent).toBe("认知科学");
    expect(meta.reuse).toEqual(["学习科学", "学习科学"]);
    expect(meta.related).toEqual(["工作记忆"]);
    expect(meta.order).toBe(20);
    expect(meta.type).toBe("material");
    expect(meta.aliases).toEqual(["组块化", "Chunking"]);
  });

  it("缺少 frontmatter 时给出默认值", () => {
    const meta = rawMetaFromFrontmatter("个人知识区/笔记.md", undefined);
    expect(meta).toEqual({
      path: "个人知识区/笔记.md",
      title: "笔记",
      aliases: [],
      parent: null,
      reuse: [],
      related: [],
      order: null,
      type: null,
    });
  });
});

describe("标题、路径与文件名", () => {
  it("标题清洗去掉非法字符并保留中文/空格", () => {
    expect(sanitizeNoteTitle("  学习/科学:方法?  ")).toBe("学习 科学 方法");
    expect(sanitizeNoteTitle("a\\b*c#d^e[f]g|h")).toBe("a b c d e f g h");
    expect(sanitizeNoteTitle("   ")).toBe("未命名笔记");
    expect(sanitizeNoteTitle("...隐藏...")).toBe("隐藏");
  });

  it("文件名冲突自动编号", () => {
    const taken = new Set(["K/笔记.md", "K/笔记 2.md"]);
    expect(uniqueNotePath("K/笔记", (candidate) => taken.has(candidate))).toBe("K/笔记 3.md");
    expect(uniqueNotePath("K/新", () => false)).toBe("K/新.md");
  });

  it("链接内文按 basename 唯一性选择短链接或路径", () => {
    expect(linkTextForPath("K/A.md", ["K/A.md", "K/B.md"])).toBe("A");
    expect(linkTextForPath("K/A.md", ["K/A.md", "X/A.md"])).toBe("K/A");
  });

  it("自然排序", () => {
    expect(compareTitles("笔记 2", "笔记 10")).toBeLessThan(0);
    expect(compareTitles("B", "a")).toBeGreaterThan(0);
  });

  it("路径工具", () => {
    expect(normalizeFolderPath(" /个人知识区/ ")).toBe("个人知识区");
    expect(normalizeFolderPath("a\\b//c/")).toBe("a/b/c");
    expect(normalizeMdPath("个人知识区/根")).toBe("个人知识区/根.md");
    expect(defaultRootPath("个人知识区")).toBe("个人知识区/个人知识区.md");
    expect(isInFolder("个人知识区/a/b.md", "个人知识区")).toBe(true);
    expect(isInFolder("个人知识区2/a.md", "个人知识区")).toBe(false);
    expect(titleFromPath("个人知识区/a.md")).toBe("a");
  });
});

describe("插件数据规范化", () => {
  it("默认值与未知/非法字段", () => {
    const data = normalizeKmbData(null);
    expect(data.settings.knowledgeFolder).toBe("个人知识区");
    expect(data.ui.mode).toBe("focus");
    expect(effectiveRootPath(data)).toBe("个人知识区/个人知识区.md");

    const weird = normalizeKmbData({
      settings: { areaLimit: 1000, globalDefaultDepth: "all", knowledgeFolder: "/K/", rootPath: "K/根" },
      ui: { mode: "global", zoom: 100, collapsed: ["K/a.md", "K/a.md", 1] },
    });
    expect(weird.settings.areaLimit).toBe(50);
    expect(weird.settings.globalDefaultDepth).toBe(-1);
    expect(weird.settings.knowledgeFolder).toBe("K");
    expect(weird.settings.rootPath).toBe("K/根.md");
    expect(weird.ui.mode).toBe("global");
    expect(weird.ui.zoom).toBe(2);
    expect(weird.ui.collapsed).toEqual(["K/a.md"]);
  });

  it("默认数据互不共享引用", () => {
    const a = createDefaultKmbData();
    const b = createDefaultKmbData();
    a.ui.collapsed.push("x");
    expect(b.ui.collapsed).toEqual([]);
  });
});
