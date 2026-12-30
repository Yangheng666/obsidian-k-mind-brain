import { describe, expect, it } from "vitest";

import {
  filterExternalMarkdownPaths,
  planExternalNoteImports,
} from "../src/core/external-import";

describe("文件列表外部笔记导入", () => {
  it("只保留知识区外的 Markdown 路径，去重且过滤区内 / 非 Markdown", () => {
    const paths = [
      "收件箱/想法.md",
      "个人知识区/已有.md",
      "个人知识区/子目录/嵌套.md",
      "个人知识区2/相似目录.md",
      "收件箱/附件.png",
      "/收件箱/想法.md",
      "收件箱/IDEA.MD",
      "收件箱/idea.md",
    ];
    expect(filterExternalMarkdownPaths(paths, "个人知识区/")).toEqual([
      "收件箱/想法.md",
      "个人知识区2/相似目录.md",
      "收件箱/IDEA.MD",
    ]);
  });

  it("目标固定在知识区根目录，保留原名并大小写不敏感地避开已有文件", () => {
    const plans = planExternalNoteImports(
      ["收件箱/想法.md", "资料/想法.md", "收件箱/计划.md", "收件箱/Note.md"],
      "个人知识区/",
      ["个人知识区/想法.md", "个人知识区/计划.md", "个人知识区/计划 2.md", "个人知识区/note.MD"]
    );
    expect(plans).toEqual([
      {
        sourcePath: "收件箱/想法.md",
        targetPath: "个人知识区/想法 2.md",
        title: "想法",
      },
      {
        sourcePath: "资料/想法.md",
        targetPath: "个人知识区/想法 3.md",
        title: "想法",
      },
      {
        sourcePath: "收件箱/计划.md",
        targetPath: "个人知识区/计划 3.md",
        title: "计划",
      },
      {
        sourcePath: "收件箱/Note.md",
        targetPath: "个人知识区/Note 2.md",
        title: "Note",
      },
    ]);
  });

  it("知识区内与非 Markdown 来源不生成计划，同批重名依次编号", () => {
    expect(
      planExternalNoteImports(
        ["个人知识区/已有.md", "收件箱/附件.pdf", "收件箱/新笔记.md", "收件箱/新笔记.md"],
        "个人知识区",
        ["个人知识区/已有.md"]
      )
    ).toEqual([
      {
        sourcePath: "收件箱/新笔记.md",
        targetPath: "个人知识区/新笔记.md",
        title: "新笔记",
      },
    ]);

    expect(
      planExternalNoteImports(
        ["收件箱/同名.md", "资料/同名.md", "归档/同名.md"],
        "个人知识区",
        []
      ).map((plan) => plan.targetPath)
    ).toEqual([
      "个人知识区/同名.md",
      "个人知识区/同名 2.md",
      "个人知识区/同名 3.md",
    ]);
  });
});
