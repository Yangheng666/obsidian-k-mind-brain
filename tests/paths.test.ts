import { describe, expect, it } from "vitest";

import {
  defaultRootPath,
  isInFolder,
  joinVaultPath,
  normalizeFolderPath,
  normalizeMdPath,
  normalizeVaultPath,
  relativeToFolder,
  titleFromPath,
} from "../src/core/paths";

describe("Vault 路径归一", () => {
  it("统一斜杠、去首尾斜杠与多余斜杠", () => {
    expect(normalizeFolderPath("\\知识\\子//")).toBe("知识/子");
    expect(normalizeFolderPath("/知识/")).toBe("知识");
    expect(normalizeVaultPath("a/b/")).toBe("a/b");
    expect(normalizeVaultPath("/a//b.md")).toBe("a/b.md");
    expect(normalizeVaultPath("/")).toBe("");
    expect(normalizeFolderPath(".")).toBe("");
  });

  it("normalizeMdPath 缺省补 .md，尾斜杠不会拼成 “/.md”", () => {
    expect(normalizeMdPath("知识/Root")).toBe("知识/Root.md");
    expect(normalizeMdPath("知识/Root.md")).toBe("知识/Root.md");
    expect(normalizeMdPath("知识/Root/")).toBe("知识/Root.md");
    expect(normalizeMdPath("知识/")).toBe("知识.md");
    expect(normalizeMdPath("")).toBe("");
  });

  it("isInFolder 递归包含子文件夹但不包含同名前缀", () => {
    expect(isInFolder("知识/A.md", "知识")).toBe(true);
    expect(isInFolder("知识/子/A.md", "知识")).toBe(true);
    expect(isInFolder("知识2/A.md", "知识")).toBe(false);
    expect(isInFolder("A.md", "知识")).toBe(false);
    expect(isInFolder("知识/A.md", "知识/")).toBe(true);
  });

  it("默认根、相对路径、拼接与标题", () => {
    expect(defaultRootPath("知识")).toBe("知识/知识.md");
    expect(defaultRootPath("知识/子")).toBe("知识/子/子.md");
    expect(relativeToFolder("知识/子/A.md", "知识")).toBe("子/A.md");
    expect(joinVaultPath("知识", "/子/", "A")).toBe("知识/子/A");
    expect(titleFromPath("知识/子/A.md")).toBe("A");
  });
});
