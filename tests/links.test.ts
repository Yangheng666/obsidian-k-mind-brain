import { describe, expect, it } from "vitest";

import {
  caseInsensitivePathExists,
  linkTextForPath,
  normalizeLinkText,
  parseLinkList,
  sanitizeNoteTitle,
  uniqueNotePath,
} from "../src/core/links";

describe("链接文本归一", () => {
  it("去掉括号、显示文本与标题锚点", () => {
    expect(normalizeLinkText("[[认知科学]]")).toBe("认知科学");
    expect(normalizeLinkText("[[认知科学#记忆|记忆]]")).toBe("认知科学");
    expect(normalizeLinkText("认知科学#记忆")).toBe("认知科学");
    expect(normalizeLinkText("  认知科学  ")).toBe("认知科学");
  });

  it("表格转义竖线仍按别名分隔处理", () => {
    expect(normalizeLinkText("[[A\\|显示]]")).toBe("A");
    expect(normalizeLinkText("[[A#标题\\|显示]]")).toBe("A");
    expect(normalizeLinkText("A\\|显示")).toBe("A");
  });

  it("空值、只有锚点或只有别名分隔符返回 null", () => {
    expect(normalizeLinkText("")).toBeNull();
    expect(normalizeLinkText("   ")).toBeNull();
    expect(normalizeLinkText("[[#标题]]")).toBeNull();
    expect(normalizeLinkText("[[|别名]]")).toBeNull();
  });

  it("parseLinkList 保留重复项并丢弃空值", () => {
    expect(parseLinkList(["[[A]]", "", "[[A|别名]]", ["B"]])).toEqual(["A", "A", "B"]);
  });
});

describe("标题清洗（文件名）", () => {
  it("非法字符换空格，去首尾点与多余空格", () => {
    expect(sanitizeNoteTitle("  a/b:c*d?e\"f<g>h|i#j^k[l]  ")).toBe("a b c d e f g h i j k l");
    expect(sanitizeNoteTitle("...标题...")).toBe("标题");
    expect(sanitizeNoteTitle("  ")).toBe("未命名笔记");
  });

  it("用户输入 .md 不会生成双后缀", () => {
    expect(sanitizeNoteTitle("论文.md")).toBe("论文");
    expect(sanitizeNoteTitle("论文.MD")).toBe("论文");
    expect(sanitizeNoteTitle("v1.0.md")).toBe("v1.0");
  });

  it("按 UTF-8 字节封顶，长中文标题创建文件名不超过常见上限", () => {
    const title = sanitizeNoteTitle("论".repeat(200));
    expect(new TextEncoder().encode(title).length).toBeLessThanOrEqual(200);
    expect(title.length).toBeGreaterThan(0);
    expect(title.length).toBeLessThan(200);
  });

  it("长 emoji 不会被截成半个代理对", () => {
    const title = sanitizeNoteTitle("😀".repeat(120));
    expect(new TextEncoder().encode(title).length).toBeLessThanOrEqual(200);
    const lastCode = title.charCodeAt(title.length - 1);
    expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);
  });

  it("截断后重新清理尾点", () => {
    const title = sanitizeNoteTitle(`${"a".repeat(199)}.b`);
    expect(new TextEncoder().encode(title).length).toBeLessThanOrEqual(200);
    expect(title.endsWith(".")).toBe(false);
    expect(title).toBe("a".repeat(199));
  });

  it("Windows 保留名加下划线", () => {
    expect(sanitizeNoteTitle("CON")).toBe("CON_");
    expect(sanitizeNoteTitle("con.txt")).toBe("con.txt_");
    expect(sanitizeNoteTitle("LPT1")).toBe("LPT1_");
    expect(sanitizeNoteTitle("普通 CON")).toBe("普通 CON");
  });
});

describe("新路径与链接文本", () => {
  it("uniqueNotePath 冲突时自动编号", () => {
    const taken = new Set(["个人知识区/主题.md", "个人知识区/主题 2.md"]);
    expect(uniqueNotePath("个人知识区/主题", (path) => taken.has(path))).toBe(
      "个人知识区/主题 3.md"
    );
    expect(uniqueNotePath("个人知识区/新主题", (path) => taken.has(path))).toBe(
      "个人知识区/新主题.md"
    );
  });

  it("大小写不敏感占用判断避免同名不同大小写冲突", () => {
    const exists = caseInsensitivePathExists(["Note.md", "个人知识区/Other.md"]);
    expect(uniqueNotePath("note", exists)).toBe("note 2.md");
    expect(uniqueNotePath("NOTE", exists)).toBe("NOTE 2.md");
    expect(uniqueNotePath("Unique", exists)).toBe("Unique.md");
  });

  it("linkTextForPath：基名唯一用短链接，重名用路径（大小写不敏感）", () => {
    const paths = ["a/Note.md", "b/note.md", "c/Other.md"];
    expect(linkTextForPath("a/Note.md", paths)).toBe("a/Note");
    expect(linkTextForPath("c/Other.md", paths)).toBe("Other");
    expect(linkTextForPath("c/Other.md", ["c/Other.md", "a/note.md"])).toBe("Other");
  });
});
