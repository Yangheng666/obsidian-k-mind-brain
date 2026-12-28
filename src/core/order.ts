/** 解析 kmb_order：接受有限数字或数字字符串；其他值忽略。 */
export function normalizeOrder(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function orderValueForIndex(index: number): number {
  return (index + 1) * 10;
}

/**
 * 把 dragged 从兄弟列表中取出，插到 target 前面（before）或后面。
 * 返回新的完整兄弟顺序；不存在 / 自身等无效目标返回 null。
 */
export function planSiblingMove(
  children: readonly string[],
  dragged: string,
  target: string,
  before: boolean
): { orderedPaths: string[] } | null {
  const from = children.indexOf(dragged);
  const targetIndex = children.indexOf(target);
  if (from < 0 || targetIndex < 0 || dragged === target) return null;
  const orderedPaths = [...children];
  orderedPaths.splice(from, 1);
  let to = targetIndex + (before ? 0 : 1);
  if (from < to) to -= 1;
  to = Math.max(0, Math.min(orderedPaths.length, to));
  orderedPaths.splice(to, 0, dragged);
  return { orderedPaths };
}
