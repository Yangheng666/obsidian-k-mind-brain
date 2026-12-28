import { describe, expect, it } from "vitest";

import { rawMetaFromFrontmatter } from "../src/core/meta";
import { effectiveRootPath, normalizeKmbData } from "../src/settings";

describe("frontmatter 读取（单父）", () => {
  it("读取 kmb_parent、别名与标题", () => {
    const meta = rawMetaFromFrontmatter("个人知识区/费曼技巧.md", {
      kmb_parent: "[[学习方法]]",
      aliases: ["费曼", 3, ["学习技巧"]],
      kmb_reuse: ["[[旧字段]]"],
      kmb_related: ["[[旧相关]]"],
    });
    expect(meta.path).toBe("个人知识区/费曼技巧.md");
    expect(meta.title).toBe("费曼技巧");
    expect(meta.parentLinks).toEqual(["学习方法"]);
    expect(meta.aliases).toEqual(["费曼", "学习技巧"]);
  });

  it("无 frontmatter 时返回空父与空别名", () => {
    const meta = rawMetaFromFrontmatter("个人知识区/空.md", undefined);
    expect(meta.parentLinks).toEqual([]);
    expect(meta.aliases).toEqual([]);
  });

  it("多个 kmb_parent 值按顺序保留，交给图检测", () => {
    const meta = rawMetaFromFrontmatter("A.md", {
      kmb_parent: ["[[B]]", "[[C]]"],
    });
    expect(meta.parentLinks).toEqual(["B", "C"]);
  });

  it("读取 kmb_color（只接受 #RRGGBB），非法颜色忽略", () => {
    expect(rawMetaFromFrontmatter("A.md", { kmb_color: "#a1b2c3" }).color).toBe("#A1B2C3");
    expect(rawMetaFromFrontmatter("A.md", { kmb_color: "red" }).color).toBeNull();
    expect(rawMetaFromFrontmatter("A.md", {}).color).toBeNull();
  });

  it("读取 kmb_order 数字属性，非法值忽略", () => {
    expect(rawMetaFromFrontmatter("A.md", { kmb_order: 20 }).order).toBe(20);
    expect(rawMetaFromFrontmatter("A.md", { kmb_order: "30" }).order).toBe(30);
    expect(rawMetaFromFrontmatter("A.md", { kmb_order: "x" }).order).toBeNull();
    expect(rawMetaFromFrontmatter("A.md", {}).order).toBeNull();
  });
});

describe("设置归一化与根路径", () => {
  it("默认值", () => {
    const data = normalizeKmbData(undefined);
    expect(data.settings.knowledgeFolder).toBe("个人知识区");
    expect(data.settings.areaLimit).toBe(6);
    expect(data.ui.centerPath).toBe("");
    expect(effectiveRootPath(data)).toBe("个人知识区/个人知识区.md");
  });

  it("保留旧 data.json 的可用设置并限制上限", () => {
    const data = normalizeKmbData({
      schemaVersion: 1,
      settings: {
        knowledgeFolder: "知识",
        rootPath: "知识/Root",
        areaLimit: 100,
        syncCenterWithActive: true,
      },
      ui: { centerPath: "\\知识\\A.md", zoom: 2 },
    });
    expect(data.settings.knowledgeFolder).toBe("知识");
    expect(data.settings.rootPath).toBe("知识/Root.md");
    expect(data.settings.areaLimit).toBe(30);
    expect(data.ui.centerPath).toBe("知识/A.md");
    expect(effectiveRootPath(data)).toBe("知识/Root.md");
  });

  it("非法 areaLimit 回落到默认", () => {
    const data = normalizeKmbData({ settings: { areaLimit: "x" } });
    expect(data.settings.areaLimit).toBe(6);
  });

  it("删除提醒模式默认 always，非法值回落，合法值保留", () => {
    expect(normalizeKmbData(undefined).settings.deleteReminder).toBe("always");
    expect(normalizeKmbData({ settings: { deleteReminder: "maybe" } }).settings.deleteReminder).toBe("always");
    expect(normalizeKmbData({ settings: { deleteReminder: "batch" } }).settings.deleteReminder).toBe("batch");
    expect(normalizeKmbData({ settings: { deleteReminder: "never" } }).settings.deleteReminder).toBe("never");
  });

  it("根笔记路径保留原值（不静默丢失自定义设置），尾斜杠归一化", () => {
    const outside = normalizeKmbData({
      settings: { knowledgeFolder: "知识", rootPath: "别处/Root" },
    });
    expect(outside.settings.rootPath).toBe("别处/Root.md");

    const inside = normalizeKmbData({
      settings: { knowledgeFolder: "知识", rootPath: "知识/子/Root" },
    });
    expect(inside.settings.rootPath).toBe("知识/子/Root.md");
  });

  it("根路径尾斜杠不会拼成 知识/.md", () => {
    const data = normalizeKmbData({
      settings: { knowledgeFolder: "知识", rootPath: "知识/" },
    });
    expect(data.settings.rootPath).toBe("知识.md");
  });
});
