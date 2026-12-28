import { describe, expect, it } from "vitest";

import { hexToRgba, normalizeHexColor, textColorForBackground } from "../src/core/color";

describe("节点颜色工具", () => {
  it("只接受 #RRGGBB，并规范化为大写", () => {
    expect(normalizeHexColor("#a1b2c3")).toBe("#A1B2C3");
    expect(normalizeHexColor(" #ff0000 ")).toBe("#FF0000");
    expect(normalizeHexColor("red")).toBeNull();
    expect(normalizeHexColor("#fff")).toBeNull();
    expect(normalizeHexColor(123)).toBeNull();
  });

  it("按背景亮度选择深 / 浅文字颜色", () => {
    expect(textColorForBackground("#FFFFFF")).toBe("#111111");
    expect(textColorForBackground("#FFC732")).toBe("#111111");
    expect(textColorForBackground("#000000")).toBe("#FFFFFF");
    expect(textColorForBackground("#2F6FDE")).toBe("#FFFFFF");
  });

  it("生成可用于光晕的 rgba", () => {
    expect(hexToRgba("#2F6FDE", 0.5)).toBe("rgba(47, 111, 222, 0.5)");
    expect(hexToRgba("#FFFFFF", 2)).toBe("rgba(255, 255, 255, 1)");
  });
});
