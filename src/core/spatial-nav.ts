export type NavDirection = "up" | "down" | "left" | "right";

export interface NavPoint {
  path: string;
  x: number;
  y: number;
}

/**
 * 按视觉方向从锚点出发选择最近的节点。
 * 主要看该方向上的距离，同时惩罚垂直偏移，避免斜向跳跃得太远。
 */
export function pickNodeInDirection<T extends NavPoint>(
  anchor: { x: number; y: number },
  candidates: readonly T[],
  direction: NavDirection
): T | null {
  let best: T | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const dx = candidate.x - anchor.x;
    const dy = candidate.y - anchor.y;
    const primary =
      direction === "right"
        ? dx
        : direction === "left"
          ? -dx
          : direction === "down"
            ? dy
            : -dy;
    if (primary <= 1) continue;
    const secondary = direction === "left" || direction === "right" ? Math.abs(dy) : Math.abs(dx);
    const score = primary + secondary * 2.2;
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}
