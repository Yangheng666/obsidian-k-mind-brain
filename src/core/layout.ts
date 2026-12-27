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

export const GLOBAL_NODE_WIDTH = 136;
export const GLOBAL_NODE_HEIGHT = 28;
export const GLOBAL_PADDING = 28;
/** 第一层分支的半径与相邻层之间的最小径向距离。 */
export const GLOBAL_RADIAL_START = 280;
export const GLOBAL_RADIAL_STEP = 170;
/** 同层相邻节点按弦长留出的额外空隙（节点宽度之外的保险量）。 */
export const GLOBAL_RADIAL_GAP = 12;

export type GlobalSide = "root" | "top" | "bottom" | "left" | "right";

export interface GlobalLayoutNode extends GlobalTreeInstance {
  x: number;
  y: number;
  width: number;
  height: number;
  /** 节点相对于根的方向；仅用于折叠标记放在哪一边。 */
  side: GlobalSide;
  /** 以根为原点的极角（弧度）；根为 0。 */
  angle: number;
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
 * cBrain 式全局径向布局：当前中心放在世界中心，一级分支按可见叶子数分配
 * 360° 扇区，向四周发散；同一层的节点按弦长排布，避免重叠。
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

  // 角度：根占满 360°；每个分支及其后代按叶子数分得连续的扇区。
  // 从 -90° 开始顺时针，第一层分支的重心会自然分布在四周。
  const angleOf = new Map<string, number>();
  const startAngle = -Math.PI / 2;
  const assignAngles = (key: string, start: number, end: number): void => {
    if (key !== rootKey) angleOf.set(key, (start + end) / 2);
    const children = childrenOf.get(key) ?? [];
    if (children.length === 0) return;
    let total = 0;
    for (const child of children) total += leafCount.get(child) ?? 1;
    let cursor = start;
    for (const child of children) {
      const next = cursor + ((end - start) * (leafCount.get(child) ?? 1)) / total;
      assignAngles(child, cursor, next);
      cursor = next;
    }
  };
  const rootChildren = childrenOf.get(rootKey) ?? [];
  if (rootChildren.length > 0) {
    let total = 0;
    for (const child of rootChildren) total += leafCount.get(child) ?? 1;
    let cursor = startAngle;
    for (const child of rootChildren) {
      const next = cursor + (Math.PI * 2 * (leafCount.get(child) ?? 1)) / total;
      assignAngles(child, cursor, next);
      cursor = next;
    }
  }
  angleOf.set(rootKey, 0);

  // 各层的半径：基础半径之外，按同层最小角间隔保证弦长 ≥ 节点宽度 + 空隙。
  const maxDepth = tree.instances.reduce((max, instance) => Math.max(max, instance.depth), 0);
  const byDepth = new Map<number, { key: string; angle: number }[]>();
  for (const instance of tree.instances) {
    if (instance.depth === 0) continue;
    const list = byDepth.get(instance.depth) ?? [];
    list.push({ key: instance.key, angle: angleOf.get(instance.key) ?? 0 });
    byDepth.set(instance.depth, list);
  }
  const radiusByDepth: number[] = [0];
  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const entries = (byDepth.get(depth) ?? []).sort((a, b) => a.angle - b.angle);
    let required = 0;
    if (entries.length > 1) {
      for (let i = 0; i < entries.length; i += 1) {
        const current = entries[i].angle;
        const next = i === entries.length - 1 ? entries[0].angle + Math.PI * 2 : entries[i + 1].angle;
        const gap = next - current;
        if (gap <= 1e-9) {
          required = Number.POSITIVE_INFINITY;
          break;
        }
        required = Math.max(required, (W + GLOBAL_RADIAL_GAP) / (2 * Math.sin(gap / 2)));
      }
    }
    const base = GLOBAL_RADIAL_START + (depth - 1) * GLOBAL_RADIAL_STEP;
    const previous = radiusByDepth[depth - 1] ?? 0;
    radiusByDepth[depth] = Math.max(base, required, previous + GLOBAL_RADIAL_STEP);
  }

  const relX = new Map<string, number>();
  const relY = new Map<string, number>();
  relX.set(rootKey, 0);
  relY.set(rootKey, 0);
  for (const instance of tree.instances) {
    if (instance.key === rootKey) continue;
    const angle = angleOf.get(instance.key) ?? 0;
    const radius = radiusByDepth[instance.depth] ?? GLOBAL_RADIAL_START;
    relX.set(instance.key, Math.cos(angle) * radius);
    relY.set(instance.key, Math.sin(angle) * radius);
  }

  // 以根为中心的对称包围盒：根永远位于世界中心，便于全局居中。
  let halfW = W / 2;
  let halfH = H / 2;
  for (const instance of tree.instances) {
    const x = relX.get(instance.key) ?? 0;
    const y = relY.get(instance.key) ?? 0;
    halfW = Math.max(halfW, Math.abs(x) + W / 2);
    halfH = Math.max(halfH, Math.abs(y) + H / 2);
  }
  const offsetX = halfW + GLOBAL_PADDING;
  const offsetY = halfH + GLOBAL_PADDING;

  const sideFor = (angle: number): GlobalSide => {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    if (Math.abs(cos) >= Math.abs(sin)) return cos >= 0 ? "right" : "left";
    return sin >= 0 ? "bottom" : "top";
  };

  const nodes: GlobalLayoutNode[] = tree.instances.map((instance) => ({
    ...instance,
    x: (relX.get(instance.key) ?? 0) + offsetX,
    y: (relY.get(instance.key) ?? 0) + offsetY,
    width: W,
    height: H,
    side: instance.key === rootKey ? "root" : sideFor(angleOf.get(instance.key) ?? 0),
    angle: instance.key === rootKey ? 0 : angleOf.get(instance.key) ?? 0,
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
    width: Math.max(1, halfW * 2 + GLOBAL_PADDING * 2),
    height: Math.max(1, halfH * 2 + GLOBAL_PADDING * 2),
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
