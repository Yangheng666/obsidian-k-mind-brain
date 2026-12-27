import type { KnowledgeGraph } from "./graph";

/** 分支色槽数量；与 styles.css 的 .kmb-tone-N 对应。 */
export const BRANCH_TONE_COUNT = 8;

export function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * 根下第一层分支节点（颜色继承锚点）。
 * 根自身返回根；未连接到根的节点返回沿主父链能到达的最高祖先。
 */
export function branchAnchorPath(graph: KnowledgeGraph, path: string): string {
  if (!graph.get(path)) return path;
  const root = graph.getRootPath();
  let current = path;
  const seen = new Set<string>([path]);
  while (current !== root) {
    const parent = graph.getPrimaryParent(current);
    if (!parent || seen.has(parent) || !graph.get(parent)) return current;
    if (parent === root) return current;
    seen.add(parent);
    current = parent;
  }
  return current;
}

/**
 * 当前节点所属分支的结构色编号（0..7）；根由视图单独用金色。
 * 连接到根的分支按主父下的顺序取色，避免不同分支撞色；
 * 未归类 / 仅复用链的锚点退化为路径哈希。
 */
export function branchToneIndex(graph: KnowledgeGraph, path: string): number {
  const anchor = branchAnchorPath(graph, path);
  const root = graph.getRootPath();
  if (anchor && anchor !== root) {
    const branchOrder = graph
      .getChildren(root)
      .filter((edge) => edge.via === "primary")
      .map((edge) => edge.path);
    const index = branchOrder.indexOf(anchor);
    if (index >= 0) return index % BRANCH_TONE_COUNT;
  }
  return hashString(anchor) % BRANCH_TONE_COUNT;
}

/** 知识族谱：沿主父链从最高可达祖先到当前节点。 */
export function primaryLineage(graph: KnowledgeGraph, path: string): string[] {
  if (!graph.get(path)) return [];
  const chain: string[] = [path];
  const seen = new Set<string>([path]);
  let current = path;
  for (let guard = 0; guard < 10000; guard += 1) {
    const parent = graph.getPrimaryParent(current);
    if (!parent || seen.has(parent) || !graph.get(parent)) break;
    chain.unshift(parent);
    seen.add(parent);
    current = parent;
  }
  return chain;
}
