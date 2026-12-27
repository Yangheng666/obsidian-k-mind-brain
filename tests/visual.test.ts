import { describe, expect, it } from "vitest";

import { BRANCH_TONE_COUNT, branchAnchorPath, branchToneIndex, hashString, primaryLineage } from "../src/core/visual";
import { TestVault } from "./helpers";

describe("视觉辅助：分支色与知识族谱", () => {
  const v = new TestVault([
    { title: "根" },
    { title: "分支甲", parent: "根" },
    { title: "分支甲子", parent: "分支甲" },
    { title: "分支甲孙", parent: "分支甲子" },
    { title: "分支乙", parent: "根" },
    { title: "分支乙子", parent: "分支乙" },
    { title: "未归类" },
    { title: "未归类子", parent: "未归类" },
  ]);

  it("分支锚点按根下第一层分支继承", () => {
    expect(branchAnchorPath(v.graph, v.pathOf("根"))).toBe(v.pathOf("根"));
    expect(branchAnchorPath(v.graph, v.pathOf("分支甲"))).toBe(v.pathOf("分支甲"));
    expect(branchAnchorPath(v.graph, v.pathOf("分支甲孙"))).toBe(v.pathOf("分支甲"));
    expect(branchAnchorPath(v.graph, v.pathOf("分支乙子"))).toBe(v.pathOf("分支乙"));
    expect(branchAnchorPath(v.graph, v.pathOf("未归类子"))).toBe(v.pathOf("未归类"));
    expect(branchAnchorPath(v.graph, "K/不存在.md")).toBe("K/不存在.md");
  });

  it("同分支同色、不同分支各自稳定，颜色槽落在有效范围", () => {
    const a = branchToneIndex(v.graph, v.pathOf("分支甲"));
    expect(branchToneIndex(v.graph, v.pathOf("分支甲子"))).toBe(a);
    expect(branchToneIndex(v.graph, v.pathOf("分支甲孙"))).toBe(a);
    const b = branchToneIndex(v.graph, v.pathOf("分支乙子"));
    expect(branchToneIndex(v.graph, v.pathOf("分支乙"))).toBe(b);
    expect(b).not.toBe(a); // 根下相邻分支按顺序取色，不撞色
    for (const title of ["根", "分支甲", "分支甲孙", "分支乙", "未归类子"]) {
      const tone = branchToneIndex(v.graph, v.pathOf(title));
      expect(tone).toBeGreaterThanOrEqual(0);
      expect(tone).toBeLessThan(BRANCH_TONE_COUNT);
    }
    expect(hashString("abc")).toBe(hashString("abc"));
    expect(hashString("abc")).not.toBe(hashString("abd"));
  });

  it("知识族谱从最高可达祖先沿主父链到当前节点", () => {
    expect(primaryLineage(v.graph, v.pathOf("分支甲孙"))).toEqual([
      v.pathOf("根"),
      v.pathOf("分支甲"),
      v.pathOf("分支甲子"),
      v.pathOf("分支甲孙"),
    ]);
    expect(primaryLineage(v.graph, v.pathOf("根"))).toEqual([v.pathOf("根")]);
    expect(primaryLineage(v.graph, v.pathOf("未归类子"))).toEqual([v.pathOf("未归类"), v.pathOf("未归类子")]);
    expect(primaryLineage(v.graph, "K/不存在.md")).toEqual([]);
  });
});
