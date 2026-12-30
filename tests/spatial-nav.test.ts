import { describe, expect, it } from "vitest";

import { pickNodeInDirection, type NavPoint } from "../src/core/spatial-nav";

const center = { x: 0, y: 0 };
const candidates: NavPoint[] = [
  { path: "up", x: 0, y: -120 },
  { path: "down", x: 0, y: 120 },
  { path: "left", x: -140, y: 0 },
  { path: "right", x: 140, y: 0 },
  { path: "right-far-vertical", x: 150, y: 90 },
  { path: "left-close", x: -80, y: 40 },
];

describe("方向键空间选择", () => {
  it("按视觉方向选择最近节点，并惩罚过大垂直偏移", () => {
    expect(pickNodeInDirection(center, candidates, "up")?.path).toBe("up");
    expect(pickNodeInDirection(center, candidates, "down")?.path).toBe("down");
    expect(pickNodeInDirection(center, candidates, "left")?.path).toBe("left");
    expect(pickNodeInDirection(center, candidates, "right")?.path).toBe("right");
  });

  it("不选择反方向或与锚点重合的节点；没有候选时返回 null", () => {
    expect(
      pickNodeInDirection(center, [{ path: "same", x: 0, y: 0 }, { path: "behind", x: -20, y: 0 }], "right")
    ).toBeNull();
    expect(pickNodeInDirection(center, [], "down")).toBeNull();
  });

  it("从非零锚点计算方向", () => {
    const anchor = { x: 500, y: 300 };
    const nodes: NavPoint[] = [
      { path: "above", x: 510, y: 200 },
      { path: "below", x: 490, y: 420 },
      { path: "right", x: 650, y: 305 },
    ];
    expect(pickNodeInDirection(anchor, nodes, "up")?.path).toBe("above");
    expect(pickNodeInDirection(anchor, nodes, "down")?.path).toBe("below");
    expect(pickNodeInDirection(anchor, nodes, "right")?.path).toBe("right");
  });
});
