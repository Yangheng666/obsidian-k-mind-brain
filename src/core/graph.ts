import { compareTitles } from "./links";
import { normalizeHexColor } from "./color";
import { normalizeOrder } from "./order";

export type LinkStatus = "ok" | "missing" | "outside" | "self";

export interface ResolvedParent {
  status: LinkStatus;
  path: string | null;
}

export type ResolveParent = (link: string, sourcePath: string) => ResolvedParent;

export interface RawNodeInput {
  path: string;
  title: string;
  aliases: string[];
  parentLinks: string[];
  color?: string | null;
  order?: number | null;
}

export interface GraphNode {
  path: string;
  title: string;
  aliases: string[];
  parentPath: string | null;
  parentLink: string | null;
  parentStatus: LinkStatus | null;
  /** 用户手动选择的节点颜色（#RRGGBB）；null 表示使用默认色。 */
  color: string | null;
  /** 同父兄弟间的手动排序序号；null 表示按标题自然顺序。 */
  order: number | null;
}

export type IssueKind =
  | "self-parent"
  | "missing-parent"
  | "outside-parent"
  | "root-has-parent"
  | "multiple-parent-values"
  | "cycle";

export interface GraphIssue {
  kind: IssueKind;
  path: string;
  link?: string;
  message: string;
}

/**
 * 单父结构索引：每个知识区笔记至多一个父节点。
 * 纯逻辑，不依赖 Obsidian；链接解析由调用方注入。
 */
export class KnowledgeGraph {
  readonly rootPath: string;
  readonly nodes = new Map<string, GraphNode>();
  readonly issues: GraphIssue[] = [];

  private readonly childrenByParent = new Map<string, string[]>();
  private readonly issuesByPath = new Map<string, GraphIssue[]>();

  constructor(rootPath: string, inputs: RawNodeInput[], resolveParent: ResolveParent) {
    this.rootPath = rootPath;
    const sorted = [...inputs].sort(
      (a, b) => compareTitles(a.title, b.title) || a.path.localeCompare(b.path)
    );

    for (const input of sorted) {
      if (this.nodes.has(input.path)) continue;
      this.nodes.set(input.path, {
        path: input.path,
        title: input.title,
        aliases: [...new Set(input.aliases)],
        parentPath: null,
        parentLink: null,
        parentStatus: null,
        color: normalizeHexColor(input.color),
        order: normalizeOrder(input.order),
      });
    }

    for (const input of sorted) {
      const node = this.nodes.get(input.path);
      if (!node) continue;
      const links = input.parentLinks.filter((entry) => entry.length > 0);
      if (links.length === 0) continue;

      if (node.path === this.rootPath) {
        node.parentLink = links[0];
        this.addIssue({
          kind: "root-has-parent",
          path: node.path,
          link: links[0],
          message: "根笔记不应有父节点；kmb_parent 已被忽略",
        });
        continue;
      }

      if (links.length > 1) {
        this.addIssue({
          kind: "multiple-parent-values",
          path: node.path,
          link: links.join(", "),
          message: "kmb_parent 有多个值；单父模式只使用第一个",
        });
      }

      const link = links[0];
      node.parentLink = link;
      const resolved = resolveParent(link, node.path);
      node.parentStatus = resolved.status;

      if (resolved.status === "self" || resolved.path === node.path) {
        this.addIssue({
          kind: "self-parent",
          path: node.path,
          link,
          message: "kmb_parent 指向自己，已忽略",
        });
        continue;
      }

      if (resolved.status === "missing" || !resolved.path) {
        this.addIssue({
          kind: "missing-parent",
          path: node.path,
          link,
          message: "kmb_parent 指向的笔记不存在，未挂到父节点",
        });
        continue;
      }

      if (resolved.status === "outside") {
        this.addIssue({
          kind: "outside-parent",
          path: node.path,
          link,
          message: "kmb_parent 指向知识区外的笔记或附件，未挂到父节点",
        });
        continue;
      }

      if (!this.nodes.has(resolved.path)) {
        this.addIssue({
          kind: "missing-parent",
          path: node.path,
          link,
          message: "kmb_parent 的目标不在知识区内，未挂到父节点",
        });
        continue;
      }

      node.parentPath = resolved.path;
    }

    for (const node of this.nodes.values()) {
      if (!node.parentPath) continue;
      const list = this.childrenByParent.get(node.parentPath) ?? [];
      list.push(node.path);
      this.childrenByParent.set(node.parentPath, list);
    }
    for (const list of this.childrenByParent.values()) {
      list.sort((a, b) => this.comparePaths(a, b));
    }

    this.detectCycles();
  }

  private comparePaths(a: string, b: string): number {
    const nodeA = this.nodes.get(a);
    const nodeB = this.nodes.get(b);
    const orderA = nodeA?.order ?? Number.POSITIVE_INFINITY;
    const orderB = nodeB?.order ?? Number.POSITIVE_INFINITY;
    if (orderA !== orderB) return orderA - orderB;
    return (
      compareTitles(nodeA?.title ?? a, nodeB?.title ?? b) ||
      a.localeCompare(b)
    );
  }

  private addIssue(issue: GraphIssue): void {
    this.issues.push(issue);
    const list = this.issuesByPath.get(issue.path) ?? [];
    list.push(issue);
    this.issuesByPath.set(issue.path, list);
  }

  private detectCycles(): void {
    const cycleNodes = new Set<string>();
    // 0/未记录 = 未访问，1 = 当前父链上，2 = 已处理（父链已全部检查过）。
    // 每个节点只会被压入栈一次，整张图 O(n)。
    const state = new Map<string, 1 | 2>();
    for (const start of this.nodes.keys()) {
      if (state.get(start) === 2) continue;
      const chain: string[] = [];
      let current: string | null = start;
      while (current && this.nodes.has(current) && state.get(current) !== 2) {
        if (state.get(current) === 1) {
          const seenAt = chain.indexOf(current);
          if (seenAt >= 0) {
            for (let i = seenAt; i < chain.length; i += 1) cycleNodes.add(chain[i]);
          }
          break;
        }
        state.set(current, 1);
        chain.push(current);
        current = this.nodes.get(current)?.parentPath ?? null;
      }
      for (const path of chain) state.set(path, 2);
    }
    for (const path of cycleNodes) {
      this.addIssue({
        kind: "cycle",
        path,
        message: "父子链形成环；请修正其中一个 kmb_parent",
      });
    }
  }

  has(path: string): boolean {
    return this.nodes.has(path);
  }

  get(path: string): GraphNode | undefined {
    return this.nodes.get(path);
  }

  get size(): number {
    return this.nodes.size;
  }

  getParent(path: string): string | null {
    return this.nodes.get(path)?.parentPath ?? null;
  }

  getChildren(path: string): string[] {
    return [...(this.childrenByParent.get(path) ?? [])];
  }

  getSiblings(path: string): string[] {
    const parent = this.getParent(path);
    if (!parent) return [];
    return this.getChildren(parent).filter((candidate) => candidate !== path);
  }

  /** 从最上层祖先到当前节点的链；遇到环时停止，不无限循环。 */
  getLineage(path: string): string[] {
    const chain: string[] = [];
    const seen = new Set<string>();
    let current: string | null = path;
    while (current && this.nodes.has(current) && !seen.has(current)) {
      seen.add(current);
      chain.push(current);
      current = this.nodes.get(current)?.parentPath ?? null;
    }
    return chain.reverse();
  }

  isConnectedToRoot(path: string): boolean {
    const lineage = this.getLineage(path);
    return lineage.length > 0 && lineage[0] === this.rootPath;
  }

  /**
   * 判断把 childPath 的父节点设为 parentPath 是否会形成环。
   * 父链在 parentPath 上已经包含 childPath 时，写入会使 childPath 成为自己的祖先。
   */
  wouldCreateCycle(parentPath: string, childPath: string): boolean {
    if (!this.has(parentPath) || !this.has(childPath)) return false;
    return parentPath === childPath || this.getLineage(parentPath).includes(childPath);
  }

  getUnclassifiedRoots(): string[] {
    const result: string[] = [];
    for (const node of this.nodes.values()) {
      if (node.path === this.rootPath) continue;
      if (node.parentPath === null) result.push(node.path);
    }
    return result.sort((a, b) => this.comparePaths(a, b));
  }

  /** 某节点的后代数量（不含自己）；环与重复路径用 visited 保护。 */
  getDescendantCount(path: string): number {
    if (!this.nodes.has(path)) return 0;
    const seen = new Set<string>([path]);
    const stack = [path];
    let count = 0;
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const child of this.getChildren(current)) {
        if (seen.has(child)) continue;
        seen.add(child);
        count += 1;
        stack.push(child);
      }
    }
    return count;
  }

  getIssuesFor(path: string): GraphIssue[] {
    return [...(this.issuesByPath.get(path) ?? [])];
  }
}
