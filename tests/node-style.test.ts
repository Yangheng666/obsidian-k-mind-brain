import { describe, expect, it } from "vitest";

import {
  estimateTextWidth,
  inlineNodeWidth,
  nodeMetrics,
  nodeSizeFromTextWidth,
  nodeSizeForTitle,
} from "../src/core/node-style";

describe("紧凑节点尺寸", () => {
  it("普通与中心节点使用更小的内边距且不额外计算未绘制边框", () => {
    expect(nodeMetrics(false)).toMatchObject({
      paddingX: 7,
      paddingY: 4,
      borderWidth: 0,
      fontSize: 14,
    });
    expect(nodeMetrics(true)).toMatchObject({
      paddingX: 10,
      paddingY: 6,
      borderWidth: 0,
      fontSize: 17,
    });
  });

  it("宽度只保留文字、左右内边距与 2px 余量；高度按字号行高与内边距计算", () => {
    expect(nodeSizeFromTextWidth(100, false)).toEqual({ width: 116, height: 27 });
    expect(nodeSizeFromTextWidth(100, true)).toEqual({ width: 122, height: 35 });
  });

  it("估算尺寸使用同一套紧凑参数，文字占宽比例更高", () => {
    const title = "个人知识区";
    const normalTextWidth = estimateTextWidth(title, 14);
    const rootTextWidth = estimateTextWidth(title, 17);
    expect(nodeSizeForTitle(title, false).width).toBe(Math.ceil(normalTextWidth) + 16);
    expect(nodeSizeForTitle(title, true).width).toBe(Math.ceil(rootTextWidth) + 22);
  });

  it("内联命名时的最小节点宽度与输入框、内边距保持一致", () => {
    expect(inlineNodeWidth(false)).toBe(124);
    expect(inlineNodeWidth(true)).toBe(130);
  });
});
