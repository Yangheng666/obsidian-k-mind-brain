import type { ChildEdge, KnowledgeGraph } from "./graph";

export interface FocusModel {
  center: string;
  parents: { path: string; via: "primary" | "reuse" }[];
  children: { path: string; via: "primary" | "reuse" }[];
  related: string[];
  /** 与主父共享主父的其它子节点（含主父的复用子）。 */
  siblings: { path: string; via: "primary" | "reuse" }[];
}

export function buildFocusModel(graph: KnowledgeGraph, centerPath: string): FocusModel | null {
  if (!graph.get(centerPath)) return null;
  return {
    center: centerPath,
    parents: graph.getParents(centerPath),
    children: graph.getChildren(centerPath).map((edge) => ({ path: edge.path, via: edge.via })),
    related: graph.getRelated(centerPath),
    siblings: graph.getSiblings(centerPath).map((edge) => ({ path: edge.path, via: edge.via })),
  };
}

export interface GlobalTreeOptions {
  depthLimit: number;
  collapsed: ReadonlySet<string>;
  locallyExpanded: ReadonlySet<string>;
  maxInstances?: number;
}

export type GlobalMarker = "collapse" | "expand" | "limit" | null;

export interface GlobalTreeInstance {
  key: string;
  path: string;
  parentKey: string | null;
  depth: number;
  via: "root" | "primary" | "reuse";
  hasChildren: boolean;
  collapsed: boolean;
  depthLimited: boolean;
  marker: GlobalMarker;
}

export interface GlobalTree {
  instances: GlobalTreeInstance[];
  truncated: boolean;
  centerPath: string;
}

export const GLOBAL_MAX_INSTANCES_DEFAULT = 12000;

/** 以中心为根、沿主父 + 复用父子边展开的可见树；带环保护与最大实例数保护。 */
export function buildGlobalTree(
  graph: KnowledgeGraph,
  centerPath: string,
  options: GlobalTreeOptions
): GlobalTree {
  const root = graph.get(centerPath);
  if (!root) return { instances: [], truncated: false, centerPath };
  const maxInstances = options.maxInstances ?? GLOBAL_MAX_INSTANCES_DEFAULT;
  const instances: GlobalTreeInstance[] = [];
  let truncated = false;
  let counter = 0;

  const visit = (
    path: string,
    depth: number,
    parentKey: string | null,
    via: GlobalTreeInstance["via"],
    ancestors: Set<string>
  ): string | null => {
    if (instances.length >= maxInstances) {
      truncated = true;
      return null;
    }
    const children = graph.getChildren(path);
    const hasChildren = children.length > 0;
    const collapsed = hasChildren && options.collapsed.has(path);
    const atLimit =
      hasChildren &&
      options.depthLimit >= 0 &&
      depth >= options.depthLimit &&
      !options.locallyExpanded.has(path);
    let marker: GlobalMarker = null;
    if (hasChildren) {
      if (collapsed) marker = "expand";
      else if (atLimit) marker = "limit";
      else marker = "collapse";
    }
    const key = `${parentKey ?? "root"}>${path}#${counter}`;
    counter += 1;
    instances.push({
      key,
      path,
      parentKey,
      depth,
      via,
      hasChildren,
      collapsed,
      depthLimited: atLimit,
      marker,
    });
    if (!hasChildren || collapsed || atLimit) return key;
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(path);
    for (const child of children) {
      if (nextAncestors.has(child.path)) continue;
      visit(child.path, depth + 1, key, child.via, nextAncestors);
      if (instances.length >= maxInstances) {
        truncated = true;
        break;
      }
    }
    return key;
  };

  visit(centerPath, 0, null, "root", new Set());
  return { instances, truncated, centerPath };
}

export const GLOBAL_NODE_WIDTH = 184;
export const GLOBAL_NODE_HEIGHT = 30;
export const GLOBAL_COL_GAP = 44;
export const GLOBAL_ROW_GAP = 10;
export const GLOBAL_PADDING = 28;

export interface GlobalLayoutNode extends GlobalTreeInstance {
  x: number;
  y: number;
  width: number;
  height: number;
  side: "root" | "left" | "right";
}

export interface GlobalLayoutEdge {
  fromKey: string;
  toKey: string;
}

export interface GlobalLayoutModel {
  nodes: GlobalLayoutNode[];
  edges: GlobalLayoutEdge[];
  width: number;
  height: number;
  rootKey: string | null;
  truncated: boolean;
}

/**
 * 固定两侧树布局：根居中，一级分支按叶子数左右均衡，各侧按列向外展开。
 * 坐标原点在世界内容左上角（已加内边距）；节点宽高固定。
 */
export function layoutGlobalTree(tree: GlobalTree): GlobalLayoutModel {
  const empty: GlobalLayoutModel = {
    nodes: [],
    edges: [],
    width: 0,
    height: 0,
    rootKey: null,
    truncated: tree.truncated,
  };
  if (tree.instances.length === 0) return empty;

  const W = GLOBAL_NODE_WIDTH;
  const H = GLOBAL_NODE_HEIGHT;
  const byKey = new Map<string, GlobalTreeInstance>();
  for (const instance of tree.instances) byKey.set(instance.key, instance);
  const childrenOf = new Map<string, string[]>();
  for (const instance of tree.instances) {
    if (instance.parentKey === null) continue;
    const list = childrenOf.get(instance.parentKey) ?? [];
    list.push(instance.key);
    childrenOf.set(instance.parentKey, list);
  }
  const rootKey = tree.instances[0].key;

  // 迭代后序遍历：计算叶子数
  const postOrder: string[] = [];
  {
    const stack: { key: string; visited: boolean }[] = [{ key: rootKey, visited: false }];
    while (stack.length > 0) {
      const frame = stack.pop() as { key: string; visited: boolean };
      if (frame.visited) {
        postOrder.push(frame.key);
        continue;
      }
      stack.push({ key: frame.key, visited: true });
      const children = childrenOf.get(frame.key) ?? [];
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push({ key: children[i], visited: false });
      }
    }
  }
  const leafCount = new Map<string, number>();
  for (const key of postOrder) {
    const children = childrenOf.get(key) ?? [];
    if (children.length === 0) {
      leafCount.set(key, 1);
    } else {
      let total = 0;
      for (const child of children) total += leafCount.get(child) ?? 1;
      leafCount.set(key, total);
    }
  }

  // 根的一级分支按叶子数左右均衡
  const sideOf = new Map<string, "root" | "left" | "right">();
  sideOf.set(rootKey, "root");
  const sideRoots: { left: string[]; right: string[] } = { left: [], right: [] };
  let leftWeight = 0;
  let rightWeight = 0;
  for (const childKey of childrenOf.get(rootKey) ?? []) {
    const weight = leafCount.get(childKey) ?? 1;
    const side = leftWeight <= rightWeight ? "left" : "right";
    if (side === "left") {
      leftWeight += weight;
      sideRoots.left.push(childKey);
    } else {
      rightWeight += weight;
      sideRoots.right.push(childKey);
    }
    sideOf.set(childKey, side);
  }
  // 非根节点的后代继承所属侧
  for (const side of ["left", "right"] as const) {
    const stack = [...sideRoots[side]];
    while (stack.length > 0) {
      const key = stack.pop() as string;
      for (const childKey of childrenOf.get(key) ?? []) {
        if (!sideOf.has(childKey)) {
          sideOf.set(childKey, side);
          stack.push(childKey);
        }
      }
    }
  }

  const xOf = new Map<string, number>();
  const yOf = new Map<string, number>();
  xOf.set(rootKey, 0);
  yOf.set(rootKey, 0);

  for (const side of ["left", "right"] as const) {
    const sign = side === "left" ? -1 : 1;
    const sideList: string[] = [];
    // 该侧子树的节点（按后序）
    const stack: { key: string; visited: boolean }[] = [];
    for (let i = sideRoots[side].length - 1; i >= 0; i -= 1) {
      stack.push({ key: sideRoots[side][i], visited: false });
    }
    while (stack.length > 0) {
      const frame = stack.pop() as { key: string; visited: boolean };
      if (frame.visited) {
        sideList.push(frame.key);
        continue;
      }
      stack.push({ key: frame.key, visited: true });
      const children = childrenOf.get(frame.key) ?? [];
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push({ key: children[i], visited: false });
      }
    }
    let cursor = 0;
    for (const key of sideList) {
      const instance = byKey.get(key);
      if (!instance) continue;
      const children = childrenOf.get(key) ?? [];
      if (children.length === 0) {
        yOf.set(key, cursor);
        cursor += H + GLOBAL_ROW_GAP;
      } else {
        const first = yOf.get(children[0]) ?? 0;
        const last = yOf.get(children[children.length - 1]) ?? first;
        yOf.set(key, (first + last) / 2);
      }
    }
    // 该侧垂直居中到根
    let minY = Infinity;
    let maxY = -Infinity;
    for (const key of sideList) {
      const y = yOf.get(key) ?? 0;
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    if (minY !== Infinity) {
      const shift = -(minY + maxY) / 2;
      for (const key of sideList) yOf.set(key, (yOf.get(key) ?? 0) + shift);
    }
    for (const key of sideList) {
      const instance = byKey.get(key);
      if (!instance) continue;
      xOf.set(key, sign * instance.depth * (W + GLOBAL_COL_GAP));
    }
  }

  // 计算包围盒并平移到非负坐标
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const instance of tree.instances) {
    const x = xOf.get(instance.key) ?? 0;
    const y = yOf.get(instance.key) ?? 0;
    minX = Math.min(minX, x - W / 2);
    maxX = Math.max(maxX, x + W / 2);
    minY = Math.min(minY, y - H / 2);
    maxY = Math.max(maxY, y + H / 2);
  }
  const offsetX = -minX + GLOBAL_PADDING;
  const offsetY = -minY + GLOBAL_PADDING;

  const nodes: GlobalLayoutNode[] = tree.instances.map((instance) => ({
    ...instance,
    x: (xOf.get(instance.key) ?? 0) + offsetX,
    y: (yOf.get(instance.key) ?? 0) + offsetY,
    width: W,
    height: H,
    side: sideOf.get(instance.key) ?? "root",
  }));
  const edges: GlobalLayoutEdge[] = [];
  for (const instance of tree.instances) {
    if (instance.parentKey !== null) {
      edges.push({ fromKey: instance.parentKey, toKey: instance.key });
    }
  }
  return {
    nodes,
    edges,
    width: Math.max(1, maxX - minX + GLOBAL_PADDING * 2),
    height: Math.max(1, maxY - minY + GLOBAL_PADDING * 2),
    rootKey,
    truncated: tree.truncated,
  };
}

export interface TreeNodeMetrics {
  width: number;
  height: number;
}

/** 供测试与视图共用：把 ChildEdge 列表转成节点路径（保留 via）。 */
export function edgePaths(edges: ChildEdge[]): { path: string; via: "primary" | "reuse" }[] {
  return edges.map((edge) => ({ path: edge.path, via: edge.via }));
}

export interface DirectionalItem {
  id: string;
  /** 节点中心的屏幕坐标与尺寸。 */
  cx: number;
  cy: number;
  width: number;
  height: number;
}

export type Direction = "up" | "down" | "left" | "right";

/** 按屏幕方位找最近的可选节点；当前节点不存在时返回 null。 */
export function pickNearestInDirection(
  items: DirectionalItem[],
  currentId: string,
  direction: Direction
): string | null {
  const current = items.find((item) => item.id === currentId);
  if (!current) return null;
  let best: { id: string; score: number } | null = null;
  for (const item of items) {
    if (item.id === currentId) continue;
    let primary = 0;
    let secondary = 0;
    if (direction === "right") {
      const dx = item.cx - current.cx;
      if (dx <= 1) continue;
      primary = dx;
      secondary = Math.max(0, Math.abs(item.cy - current.cy) - (current.height + item.height) / 2);
    } else if (direction === "left") {
      const dx = current.cx - item.cx;
      if (dx <= 1) continue;
      primary = dx;
      secondary = Math.max(0, Math.abs(item.cy - current.cy) - (current.height + item.height) / 2);
    } else if (direction === "down") {
      const dy = item.cy - current.cy;
      if (dy <= 1) continue;
      primary = dy;
      secondary = Math.max(0, Math.abs(item.cx - current.cx) - (current.width + item.width) / 2);
    } else {
      const dy = current.cy - item.cy;
      if (dy <= 1) continue;
      primary = dy;
      secondary = Math.max(0, Math.abs(item.cx - current.cx) - (current.width + item.width) / 2);
    }
    // 主方向距离优先，横向/纵向错位其次
    const score = primary + secondary * 2;
    if (!best || score < best.score || (score === best.score && item.id < best.id)) {
      best = { id: item.id, score };
    }
  }
  return best ? best.id : null;
}
