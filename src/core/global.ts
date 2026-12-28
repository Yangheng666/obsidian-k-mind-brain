import type { KnowledgeGraph } from "./graph";
import { compareTitles } from "./links";
import { nodeSizeForTitle, type NodeSize } from "./node-style";

export const GLOBAL_MIN_WIDTH = 760;
export const GLOBAL_MIN_HEIGHT = 760;
export const GLOBAL_ROOT_WIDTH = 160;
export const GLOBAL_ROOT_HEIGHT = 38;
export const GLOBAL_NODE_WIDTH = 120;
export const GLOBAL_NODE_HEIGHT = 30;
/** 「全部」层的安全可见节点阈值；超过时视图降级到 3 层 / 2 层并提示。 */
export const GLOBAL_ALL_SAFE_LIMIT = 1500;

const H_GAP = 62;
const V_GAP = 16;
const PADDING_X = 48;
const PADDING_Y = 40;

export type GlobalSide = "left" | "right" | "center";

export interface GlobalLayoutNode {
  path: string;
  depth: number;
  side: GlobalSide;
  /** 画布绝对坐标（节点中心）。 */
  x: number;
  y: number;
  width: number;
  height: number;
  parentPath: string | null;
  hasChildren: boolean;
  collapsed: boolean;
  /** 子节点是否仍受层数 / 折叠限制而可展开。 */
  childrenEligible: boolean;
  /** 达到层数上限且仍有下级；显示 … 提示。 */
  cutoff: boolean;
  subtreeSize: number;
}

export interface GlobalLayoutEdge {
  from: string;
  to: string;
  side: "left" | "right";
}

export interface GlobalLayout {
  nodes: GlobalLayoutNode[];
  edges: GlobalLayoutEdge[];
  width: number;
  height: number;
  rootX: number;
  rootY: number;
  visibleCount: number;
  maxDepth: number;
}

export interface GlobalLayoutOptions {
  /** 中心以下展开层数；Infinity 表示全部。 */
  maxDepth: number;
  collapsed?: ReadonlySet<string>;
  /** 按节点标题和深度测量宽高；未提供时使用 node-style 的默认估算。 */
  measureNodeSize?: (title: string, depth: number) => NodeSize;
}

interface DraftNode {
  path: string;
  title: string;
  depth: number;
  side: GlobalSide;
  parentPath: string | null;
  hasChildren: boolean;
  collapsed: boolean;
  childrenEligible: boolean;
  cutoff: boolean;
  subtreeSize: number;
  nodeWidth: number;
  nodeHeight: number;
  blockHeight: number;
  children: DraftNode[];
  x: number;
  y: number;
}

function compareDraftTitles(graph: KnowledgeGraph, a: DraftNode, b: DraftNode): number {
  return (
    compareTitles(graph.get(a.path)?.title ?? a.title, graph.get(b.path)?.title ?? b.title) ||
    a.path.localeCompare(b.path)
  );
}

/** 第一层分支的完整子树大小（忽略层数 / 折叠），用迭代遍历避免深链爆栈。 */
function fullSubtreeSize(graph: KnowledgeGraph, startPath: string): number {
  const seen = new Set<string>();
  const stack = [startPath];
  let count = 0;
  while (stack.length > 0) {
    const path = stack.pop()!;
    if (seen.has(path)) continue;
    seen.add(path);
    count += 1;
    for (const child of graph.getChildren(path)) {
      if (!seen.has(child)) stack.push(child);
    }
  }
  return count;
}

/**
 * 构建以中心为根的草稿树：迭代后序遍历，显式维护祖先集合与子节点游标。
 * 只展开 childrenEligible 且未折叠的分支，同时计算 visible 子树的 subtreeSize / blockHeight。
 */
function buildDraftTree(
  graph: KnowledgeGraph,
  centerPath: string,
  maxDepth: number,
  collapsedSet: ReadonlySet<string>,
  measureNodeSize?: (title: string, depth: number) => NodeSize
): DraftNode {
  const ancestors = new Set<string>([centerPath]);

  const makeNode = (
    path: string,
    depth: number,
    parentPath: string | null,
    safeChildren: string[]
  ): DraftNode => {
    const hasChildren = safeChildren.length > 0;
    const title = graph.get(path)?.title ?? path;
    const measured = measureNodeSize?.(title, depth) ?? nodeSizeForTitle(title, depth === 0);
    const nodeWidth = Math.max(1, Math.ceil(measured.width));
    const nodeHeight = Math.max(1, Math.ceil(measured.height));
    return {
      path,
      title,
      depth,
      side: "center",
      parentPath,
      hasChildren,
      collapsed: collapsedSet.has(path),
      childrenEligible: hasChildren && depth < maxDepth,
      cutoff: hasChildren && depth >= maxDepth,
      subtreeSize: 1,
      nodeWidth,
      nodeHeight,
      blockHeight: nodeHeight,
      children: [],
      x: 0,
      y: 0,
    };
  };

  interface Frame {
    node: DraftNode;
    children: string[];
    nextChild: number;
  }

  const rootSafeChildren = graph
    .getChildren(centerPath)
    .filter((child) => !ancestors.has(child));
  const rootDraft = makeNode(centerPath, 0, null, rootSafeChildren);
  const frames: Frame[] = [{ node: rootDraft, children: rootSafeChildren, nextChild: 0 }];

  while (frames.length > 0) {
    const frame = frames[frames.length - 1];
    const node = frame.node;
    const canExpand = node.childrenEligible && !node.collapsed;
    if (canExpand && frame.nextChild < frame.children.length) {
      const childPath = frame.children[frame.nextChild];
      frame.nextChild += 1;
      ancestors.add(childPath);
      const childSafeChildren = graph
        .getChildren(childPath)
        .filter((child) => !ancestors.has(child));
      const child = makeNode(childPath, node.depth + 1, node.path, childSafeChildren);
      child.side = node.side;
      node.children.push(child);
      frames.push({ node: child, children: childSafeChildren, nextChild: 0 });
      continue;
    }

    if (node.children.length > 0) {
      let childHeightSum = 0;
      let subtreeSize = 1;
      for (const child of node.children) {
        childHeightSum += child.blockHeight;
        subtreeSize += child.subtreeSize;
      }
      node.subtreeSize = subtreeSize;
      node.blockHeight = Math.max(
        node.nodeHeight,
        childHeightSum + V_GAP * (node.children.length - 1)
      );
    } else {
      node.subtreeSize = 1;
      node.blockHeight = node.nodeHeight;
    }
    frames.pop();
    ancestors.delete(node.path);
  }

  return rootDraft;
}

function assignSideRecursive(node: DraftNode, side: GlobalSide): void {
  const stack: DraftNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    current.side = side;
    for (const child of current.children) stack.push(child);
  }
}

/**
 * 全局视图的纯布局：中心为根，第一层按子树大小平衡分到左右两侧，子树向外逐层展开。
 * 根始终位于画布正中；画布最小尺寸固定，内容更大时按内容扩展。
 */
export function buildGlobalLayout(
  graph: KnowledgeGraph,
  centerPath: string,
  options: GlobalLayoutOptions
): GlobalLayout {
  const empty: GlobalLayout = {
    nodes: [],
    edges: [],
    width: GLOBAL_MIN_WIDTH,
    height: GLOBAL_MIN_HEIGHT,
    rootX: GLOBAL_MIN_WIDTH / 2,
    rootY: GLOBAL_MIN_HEIGHT / 2,
    visibleCount: 0,
    maxDepth: options.maxDepth,
  };
  if (!graph.has(centerPath)) return empty;

  const collapsed = options.collapsed ?? new Set<string>();
  const rootDraft = buildDraftTree(
    graph,
    centerPath,
    options.maxDepth,
    collapsed,
    options.measureNodeSize
  );

  // 第一层：按子树大小从大到小贪心分配到当前较轻的一侧。
  const orderedBranches = rootDraft.children;
  const fullSizes = new Map<string, number>();
  for (const branch of orderedBranches) {
    fullSizes.set(branch.path, fullSubtreeSize(graph, branch.path));
  }
  const sideWeight = (branch: DraftNode): number =>
    fullSizes.get(branch.path) ?? branch.subtreeSize;
  const bySize = [...orderedBranches].sort(
    (a, b) =>
      sideWeight(b) - sideWeight(a) ||
      compareDraftTitles(graph, a, b) ||
      a.path.localeCompare(b.path)
  );
  let leftWeight = 0;
  let rightWeight = 0;
  for (const branch of bySize) {
    const side: GlobalSide = leftWeight <= rightWeight ? "left" : "right";
    assignSideRecursive(branch, side);
    if (side === "left") leftWeight += sideWeight(branch);
    else rightWeight += sideWeight(branch);
  }
  const leftBranches = orderedBranches
    .filter((branch) => branch.side === "left")
    .sort((a, b) => compareDraftTitles(graph, a, b));
  const rightBranches = orderedBranches
    .filter((branch) => branch.side === "right")
    .sort((a, b) => compareDraftTitles(graph, a, b));

  const collected: DraftNode[] = [rootDraft];
  const layoutBranch = (node: DraftNode, x: number, yCenter: number): void => {
    const stack: { node: DraftNode; x: number; yCenter: number }[] = [{ node, x, yCenter }];
    while (stack.length > 0) {
      const current = stack.pop()!;
      const currentX = current.x;
      const currentY = current.yCenter;
      current.node.x = currentX;
      current.node.y = currentY;
      collected.push(current.node);
      if (current.node.children.length === 0) continue;
      const totalChildrenHeight =
        current.node.children.reduce((sum, child) => sum + child.blockHeight, 0) +
        V_GAP * (current.node.children.length - 1);
      const sign = current.node.side === "left" ? -1 : 1;
      let top = currentY - totalChildrenHeight / 2;
      const positioned: { node: DraftNode; x: number; y: number }[] = [];
      for (const child of current.node.children) {
        // 子节点按自身宽度贴到父节点外侧；左右两侧分别以右侧 / 左侧为对齐边。
        const childX =
          currentX + sign * (current.node.nodeWidth / 2 + H_GAP + child.nodeWidth / 2);
        positioned.push({ node: child, x: childX, y: top + child.blockHeight / 2 });
        top += child.blockHeight + V_GAP;
      }
      for (let index = positioned.length - 1; index >= 0; index -= 1) {
        stack.push({
          node: positioned[index].node,
          x: positioned[index].x,
          yCenter: positioned[index].y,
        });
      }
    }
  };

  const layoutSide = (branches: DraftNode[], side: "left" | "right"): void => {
    if (branches.length === 0) return;
    const totalHeight =
      branches.reduce((sum, branch) => sum + branch.blockHeight, 0) +
      V_GAP * (branches.length - 1);
    const sign = side === "left" ? -1 : 1;
    let top = -totalHeight / 2;
    for (const branch of branches) {
      const x = sign * (rootDraft.nodeWidth / 2 + H_GAP + branch.nodeWidth / 2);
      const centerY = top + branch.blockHeight / 2;
      layoutBranch(branch, x, centerY);
      top += branch.blockHeight + V_GAP;
    }
  };
  layoutSide(leftBranches, "left");
  layoutSide(rightBranches, "right");

  let maxAbsX = rootDraft.nodeWidth / 2;
  let maxAbsY = rootDraft.nodeHeight / 2;
  for (const node of collected) {
    if (node === rootDraft) continue;
    maxAbsX = Math.max(maxAbsX, Math.abs(node.x) + node.nodeWidth / 2);
    maxAbsY = Math.max(maxAbsY, Math.abs(node.y) + node.nodeHeight / 2);
  }
  const width = Math.max(GLOBAL_MIN_WIDTH, Math.ceil(2 * (maxAbsX + PADDING_X)));
  const height = Math.max(GLOBAL_MIN_HEIGHT, Math.ceil(2 * (maxAbsY + PADDING_Y)));
  const rootX = width / 2;
  const rootY = height / 2;

  const nodes: GlobalLayoutNode[] = collected.map((node) => ({
    path: node.path,
    depth: node.depth,
    side: node.side,
    x: node.x + rootX,
    y: node.y + rootY,
    width: node.nodeWidth,
    height: node.nodeHeight,
    parentPath: node.parentPath,
    hasChildren: node.hasChildren,
    collapsed: node.collapsed,
    childrenEligible: node.childrenEligible,
    cutoff: node.cutoff,
    subtreeSize: node.subtreeSize,
  }));

  const edges: GlobalLayoutEdge[] = [];
  const collectEdges = (node: DraftNode): void => {
    const stack: DraftNode[] = [node];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (let index = current.children.length - 1; index >= 0; index -= 1) {
        const child = current.children[index];
        stack.push(child);
      }
      for (const child of current.children) {
        edges.push({
          from: current.path,
          to: child.path,
          side: child.side === "left" ? "left" : "right",
        });
      }
    }
  };
  collectEdges(rootDraft);

  return {
    nodes,
    edges,
    width,
    height,
    rootX,
    rootY,
    visibleCount: nodes.length,
    maxDepth: options.maxDepth,
  };
}

/**
 * 估算当前层级 / 折叠状态下的可见节点数（含中心），不构建布局和 DOM。
 * 用于「全部」层超过安全阈值时先决定降级，避免 1 万篇一次性渲染。
 */
export function estimateGlobalVisibleCount(
  graph: KnowledgeGraph,
  centerPath: string,
  maxDepth: number,
  collapsed?: ReadonlySet<string>
): number {
  if (!graph.has(centerPath)) return 0;
  const collapsedSet = collapsed ?? new Set<string>();
  const seen = new Set<string>();
  const stack: { path: string; depth: number }[] = [{ path: centerPath, depth: 0 }];
  let count = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (seen.has(current.path) || !graph.has(current.path)) continue;
    seen.add(current.path);
    count += 1;
    if (current.depth >= maxDepth || collapsedSet.has(current.path)) continue;
    for (const child of graph.getChildren(current.path)) {
      if (!seen.has(child)) stack.push({ path: child, depth: current.depth + 1 });
    }
  }
  return count;
}
