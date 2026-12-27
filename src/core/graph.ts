import { compareTitles } from "./links";
import type { RawKmbFields, RawNodeMeta } from "./meta";

export type LinkStatus = "ok" | "missing" | "outside" | "self";

export interface LinkRef {
  /** 链接内文（不含 [[ ]]）。 */
  link: string;
  /** 有效的知识区节点路径；仅 status === "ok" 时非空。 */
  target: string | null;
  status: LinkStatus;
  /** Obsidian 实际解析到的文件路径（可能指向知识区外）。 */
  resolvedPath?: string | null;
}

export interface ResolvedDestination {
  path: string;
  inArea: boolean;
}

export type LinkResolver = (linkpath: string, sourcePath: string) => ResolvedDestination | null;

export interface GraphNode {
  path: string;
  title: string;
  aliases: string[];
  order: number | null;
  type: string | null;
  parent: LinkRef | null;
  reuse: LinkRef[];
  related: LinkRef[];
}

export interface ChildEdge {
  path: string;
  via: "primary" | "reuse";
}

export interface ParentEdge {
  path: string;
  via: "primary" | "reuse";
}

export interface UncategorizedItem {
  path: string;
  /** 仅沿主父子边计算的唯一后代数量。 */
  descendants: number;
}

export type IssueKind =
  | "unresolved-link"
  | "parentless-reuse"
  | "cycle"
  | "self-reference"
  | "duplicate-entry"
  | "root-has-parent";

export type IssueField = "kmb_parent" | "kmb_reuse" | "kmb_related";

export interface IssueRepair {
  type: "remove-link" | "promote-reuse" | "clear-root-parents";
  path: string;
  field?: IssueField;
  index?: number;
}

export interface Issue {
  id: string;
  kind: IssueKind;
  nodePath: string;
  field?: IssueField;
  link?: string;
  detail: string;
  relatedPaths?: string[];
  repair?: IssueRepair;
}

/** 一次结构写入涉及的字段；undefined 表示不动，null 表示删除该属性。 */
export interface KmbFieldEdit {
  parent?: string | null;
  reuse?: string[] | null;
  related?: string[] | null;
  order?: number | null;
  type?: string | null;
}

export interface GraphEdit {
  path: string;
  edit: KmbFieldEdit;
}

function compareNodeValues(
  a: { order: number | null; title: string; path: string },
  b: { order: number | null; title: string; path: string }
): number {
  if (a.order !== null && b.order !== null) {
    if (a.order !== b.order) return a.order - b.order;
  } else if (a.order !== null) {
    return -1;
  } else if (b.order !== null) {
    return 1;
  }
  const byTitle = compareTitles(a.title, b.title);
  if (byTitle !== 0) return byTitle;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export class KnowledgeGraph {
  readonly nodes = new Map<string, GraphNode>();
  issues: Issue[] = [];

  private resolver: LinkResolver;
  private rootPath: string;

  private effectivePrimary = new Map<string, string>();
  private effectiveReuse = new Map<string, string[]>();
  private effectiveReuseEntries = new Map<string, { target: string; index: number }[]>();
  private childrenMap = new Map<string, ChildEdge[]>();
  private primaryChildrenMap = new Map<string, string[]>();
  private relatedMap = new Map<string, Set<string>>();
  private relatedDeclarers = new Map<string, Map<string, Set<string>>>();
  private issueCountByNode = new Map<string, number>();

  constructor(resolver: LinkResolver, rootPath = "") {
    this.resolver = resolver;
    this.rootPath = rootPath;
  }

  // ── 基础操作 ──────────────────────────────────────────────────────────────

  setResolver(resolver: LinkResolver): void {
    this.resolver = resolver;
  }

  setRootPath(rootPath: string): void {
    this.rootPath = rootPath;
  }

  getRootPath(): string {
    return this.rootPath;
  }

  has(path: string): boolean {
    return this.nodes.has(path);
  }

  get(path: string): GraphNode | undefined {
    return this.nodes.get(path);
  }

  size(): number {
    return this.nodes.size;
  }

  nodeList(): GraphNode[] {
    return [...this.nodes.values()];
  }

  private resolveRef(link: string, sourcePath: string): LinkRef {
    const resolved = this.resolver(link, sourcePath);
    if (!resolved) return { link, target: null, status: "missing", resolvedPath: null };
    if (resolved.path === sourcePath) {
      return { link, target: null, status: "self", resolvedPath: resolved.path };
    }
    if (!resolved.inArea) {
      return { link, target: null, status: "outside", resolvedPath: resolved.path };
    }
    return { link, target: resolved.path, status: "ok", resolvedPath: resolved.path };
  }

  upsertNode(meta: RawNodeMeta): void {
    const node: GraphNode = {
      path: meta.path,
      title: meta.title,
      aliases: [...meta.aliases],
      order: meta.order,
      type: meta.type,
      parent: meta.parent === null ? null : this.resolveRef(meta.parent, meta.path),
      reuse: meta.reuse.map((link) => this.resolveRef(link, meta.path)),
      related: meta.related.map((link) => this.resolveRef(link, meta.path)),
    };
    this.nodes.set(meta.path, node);
  }

  removeNode(path: string): void {
    this.nodes.delete(path);
  }

  /** 直接替换节点的 kmb_* 原始字段（链接内文），重新解析该节点的链接。 */
  updateNodeRaw(path: string, fields: Partial<RawKmbFields>): boolean {
    const node = this.nodes.get(path);
    if (!node) return false;
    if (fields.parent !== undefined) {
      node.parent = fields.parent === null ? null : this.resolveRef(fields.parent, path);
    }
    if (fields.reuse !== undefined) {
      node.reuse = fields.reuse.map((link) => this.resolveRef(link, path));
    }
    if (fields.related !== undefined) {
      node.related = fields.related.map((link) => this.resolveRef(link, path));
    }
    if (fields.order !== undefined) node.order = fields.order;
    if (fields.type !== undefined) node.type = fields.type;
    return true;
  }

  /** 按写入计划里的字段编辑更新节点原始字段（链接内文；无需重新解析其他节点）。 */
  applyEdits(edits: GraphEdit[]): void {
    for (const { path, edit } of edits) {
      const node = this.nodes.get(path);
      if (!node) continue;
      if (edit.parent !== undefined) {
        node.parent = edit.parent === null ? null : this.resolveRef(edit.parent, path);
      }
      if (edit.reuse !== undefined) {
        node.reuse = (edit.reuse ?? []).map((link) => this.resolveRef(link, path));
      }
      if (edit.related !== undefined) {
        node.related = (edit.related ?? []).map((link) => this.resolveRef(link, path));
      }
      if (edit.order !== undefined) node.order = edit.order;
      if (edit.type !== undefined) node.type = edit.type;
    }
    this.rebuildDerived();
  }

  /** 用新建笔记的字段创建节点（用于写入后立即更新界面）。 */
  addNodeFromEdit(path: string, edit: KmbFieldEdit, title?: string, aliases: string[] = []): void {
    const node: GraphNode = {
      path,
      title: title ?? path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, ""),
      aliases: [...aliases],
      order: edit.order ?? null,
      type: edit.type ?? null,
      parent: edit.parent ? this.resolveRef(edit.parent, path) : null,
      reuse: (edit.reuse ?? []).map((link) => this.resolveRef(link, path)),
      related: (edit.related ?? []).map((link) => this.resolveRef(link, path)),
    };
    this.nodes.set(path, node);
  }

  /** 文件增删改名后重新解析所有 kmb_* 链接（调用方随后调用 rebuildDerived）。 */
  resolveAllLinks(): void {
    for (const node of this.nodes.values()) {
      if (node.parent) node.parent = this.resolveRef(node.parent.link, node.path);
      node.reuse = node.reuse.map((ref) => this.resolveRef(ref.link, node.path));
      node.related = node.related.map((ref) => this.resolveRef(ref.link, node.path));
    }
  }

  // ── 派生图与问题 ──────────────────────────────────────────────────────────

  rebuildDerived(): void {
    this.effectivePrimary.clear();
    this.effectiveReuse.clear();
    this.effectiveReuseEntries.clear();
    this.childrenMap.clear();
    this.primaryChildrenMap.clear();
    this.relatedMap.clear();
    this.relatedDeclarers.clear();

    const issues: Issue[] = [];
    const issueIds = new Set<string>();
    const addIssue = (issue: Issue): void => {
      if (issueIds.has(issue.id)) return;
      issueIds.add(issue.id);
      issues.push(issue);
    };

    const unresolvedIssue = (
      node: GraphNode,
      field: IssueField,
      index: number,
      ref: LinkRef
    ): Issue => {
      const reason = ref.status === "outside" ? "指向知识区外的笔记" : "指向找不到的笔记";
      const label = field === "kmb_parent" ? "主父" : field === "kmb_reuse" ? "复用父" : "相关";
      return {
        id: `unresolved-link|${node.path}|${field}|${index}|${ref.link}`,
        kind: "unresolved-link",
        nodePath: node.path,
        field,
        link: ref.link,
        detail: `「${node.title}」的${label}字段${reason}「${ref.link}」`,
        repair: { type: "remove-link", path: node.path, field, index },
      };
    };

    const selfIssue = (node: GraphNode, field: IssueField, index: number, link: string): Issue => ({
      id: `self-reference|${node.path}|${field}|${index}|${link}`,
      kind: "self-reference",
      nodePath: node.path,
      field,
      link,
      detail: `「${node.title}」的${field === "kmb_parent" ? "主父" : field === "kmb_reuse" ? "复用父" : "相关"}字段指向自身「${link}」`,
      repair: { type: "remove-link", path: node.path, field, index },
    });

    const duplicateIssue = (node: GraphNode, field: IssueField, index: number, link: string): Issue => ({
      id: `duplicate-entry|${node.path}|${field}|${index}|${link}`,
      kind: "duplicate-entry",
      nodePath: node.path,
      field,
      link,
      detail: `「${node.title}」的${field === "kmb_reuse" ? "复用父" : "相关"}字段重复声明了「${link}」`,
      repair: { type: "remove-link", path: node.path, field, index },
    });

    for (const node of this.nodes.values()) {
      const isRoot = node.path === this.rootPath;

      // 主父
      let primary: string | null = null;
      if (node.parent) {
        const ref = node.parent;
        if (ref.status === "self") {
          addIssue(selfIssue(node, "kmb_parent", 0, ref.link));
        } else if (ref.status !== "ok" || !ref.target || !this.nodes.has(ref.target)) {
          addIssue(unresolvedIssue(node, "kmb_parent", 0, ref));
        } else if (!isRoot) {
          primary = ref.target;
        }
      }
      if (isRoot && (node.parent !== null || node.reuse.length > 0)) {
        addIssue({
          id: `root-has-parent|${node.path}`,
          kind: "root-has-parent",
          nodePath: node.path,
          detail: `根笔记「${node.title}」被写入了父字段（已忽略）`,
          repair: { type: "clear-root-parents", path: node.path },
        });
      }
      if (primary) this.effectivePrimary.set(node.path, primary);

      // 复用父
      const reuseTargets: string[] = [];
      const reuseEntries: { target: string; index: number }[] = [];
      const seenReuse = new Set<string>();
      for (let i = 0; i < node.reuse.length; i += 1) {
        const ref = node.reuse[i];
        if (ref.status === "self") {
          addIssue(selfIssue(node, "kmb_reuse", i, ref.link));
          continue;
        }
        if (ref.status !== "ok" || !ref.target || !this.nodes.has(ref.target)) {
          addIssue(unresolvedIssue(node, "kmb_reuse", i, ref));
          continue;
        }
        const target = ref.target;
        if (isRoot) continue;
        if (primary !== null && target === primary) {
          addIssue(duplicateIssue(node, "kmb_reuse", i, ref.link));
          continue;
        }
        if (seenReuse.has(target)) {
          addIssue(duplicateIssue(node, "kmb_reuse", i, ref.link));
          continue;
        }
        seenReuse.add(target);
        reuseTargets.push(target);
        reuseEntries.push({ target, index: i });
      }
      this.effectiveReuse.set(node.path, reuseTargets);
      this.effectiveReuseEntries.set(node.path, reuseEntries);

      if (!isRoot && primary === null && reuseEntries.length > 0) {
        addIssue({
          id: `parentless-reuse|${node.path}`,
          kind: "parentless-reuse",
          nodePath: node.path,
          detail: `「${node.title}」没有主父，但声明了复用父（可提升为第一个复用父）`,
          repair: {
            type: "promote-reuse",
            path: node.path,
            index: reuseEntries[0].index,
          },
        });
      }

      // 相关
      const seenRelated = new Set<string>();
      for (let i = 0; i < node.related.length; i += 1) {
        const ref = node.related[i];
        if (ref.status === "self") {
          addIssue(selfIssue(node, "kmb_related", i, ref.link));
          continue;
        }
        if (ref.status !== "ok" || !ref.target || !this.nodes.has(ref.target)) {
          addIssue(unresolvedIssue(node, "kmb_related", i, ref));
          continue;
        }
        const target = ref.target;
        if (seenRelated.has(target)) {
          addIssue(duplicateIssue(node, "kmb_related", i, ref.link));
          continue;
        }
        seenRelated.add(target);
        this.addRelatedPair(node.path, target, node.path);
      }
    }

    // 子边（主父 + 有效复用父）
    for (const [child, parent] of this.effectivePrimary) {
      if (!this.nodes.has(parent)) continue;
      this.addChildEdge(parent, child, "primary");
      const list = this.primaryChildrenMap.get(parent) ?? [];
      list.push(child);
      this.primaryChildrenMap.set(parent, list);
    }
    for (const [child, parents] of this.effectiveReuse) {
      for (const parent of parents) {
        if (!this.nodes.has(parent)) continue;
        this.addChildEdge(parent, child, "reuse");
      }
    }
    for (const [parent, edges] of this.childrenMap) {
      edges.sort((a, b) => {
        if (a.via !== b.via) return a.via === "primary" ? -1 : 1;
        return compareNodeValues(
          this.nodes.get(a.path) ?? { order: null, title: a.path, path: a.path },
          this.nodes.get(b.path) ?? { order: null, title: b.path, path: b.path }
        );
      });
      this.childrenMap.set(parent, edges);
    }

    // 父边成环（Kosaraju 强连通分量，迭代实现）
    this.collectCycleIssues(addIssue);

    issues.sort((a, b) => {
      if (a.nodePath !== b.nodePath) return a.nodePath < b.nodePath ? -1 : 1;
      if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    this.issues = issues;

    this.issueCountByNode.clear();
    for (const issue of issues) {
      const paths = new Set<string>([issue.nodePath, ...(issue.relatedPaths ?? [])]);
      for (const path of paths) {
        this.issueCountByNode.set(path, (this.issueCountByNode.get(path) ?? 0) + 1);
      }
    }
  }

  private addRelatedPair(a: string, b: string, declarer: string): void {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      let set = this.relatedMap.get(from);
      if (!set) {
        set = new Set<string>();
        this.relatedMap.set(from, set);
      }
      set.add(to);
      let byNeighbor = this.relatedDeclarers.get(from);
      if (!byNeighbor) {
        byNeighbor = new Map<string, Set<string>>();
        this.relatedDeclarers.set(from, byNeighbor);
      }
      let declarers = byNeighbor.get(to);
      if (!declarers) {
        declarers = new Set<string>();
        byNeighbor.set(to, declarers);
      }
      declarers.add(declarer);
    }
  }

  private addChildEdge(parent: string, child: string, via: "primary" | "reuse"): void {
    let edges = this.childrenMap.get(parent);
    if (!edges) {
      edges = [];
      this.childrenMap.set(parent, edges);
    }
    if (edges.some((edge) => edge.path === child && edge.via === via)) return;
    edges.push({ path: child, via });
  }

  private collectCycleIssues(addIssue: (issue: Issue) => void): void {
    const paths = [...this.nodes.keys()];
    const visited = new Set<string>();
    const order: string[] = [];
    for (const start of paths) {
      if (visited.has(start)) continue;
      visited.add(start);
      const stack: { node: string; index: number }[] = [{ node: start, index: 0 }];
      while (stack.length > 0) {
        const frame = stack[stack.length - 1];
        const children = this.childrenMap.get(frame.node) ?? [];
        if (frame.index < children.length) {
          const next = children[frame.index].path;
          frame.index += 1;
          if (!visited.has(next)) {
            visited.add(next);
            stack.push({ node: next, index: 0 });
          }
        } else {
          order.push(frame.node);
          stack.pop();
        }
      }
    }

    const assigned = new Set<string>();
    const components: string[][] = [];
    for (let i = order.length - 1; i >= 0; i -= 1) {
      const start = order[i];
      if (assigned.has(start)) continue;
      assigned.add(start);
      const comp: string[] = [];
      const stack = [start];
      while (stack.length > 0) {
        const node = stack.pop() as string;
        comp.push(node);
        for (const parent of this.parentsOfEffective(node)) {
          if (!assigned.has(parent)) {
            assigned.add(parent);
            stack.push(parent);
          }
        }
      }
      if (comp.length > 1) components.push(comp);
    }

    for (const comp of components) {
      comp.sort();
      const inComp = new Set(comp);
      const titles = comp.map((path) => this.nodes.get(path)?.title ?? path).join("、");
      let repair: IssueRepair | undefined;
      // 优先断开复用父边，保留主父
      outer: for (const child of comp) {
        const entries = this.effectiveReuseEntries.get(child) ?? [];
        for (const entry of entries) {
          if (inComp.has(entry.target)) {
            repair = { type: "remove-link", path: child, field: "kmb_reuse", index: entry.index };
            break outer;
          }
        }
      }
      if (!repair) {
        for (const child of comp) {
          const parent = this.effectivePrimary.get(child);
          if (parent && inComp.has(parent)) {
            repair = { type: "remove-link", path: child, field: "kmb_parent" };
            break;
          }
        }
      }
      addIssue({
        id: `cycle|${comp.join("|")}`,
        kind: "cycle",
        nodePath: comp[0],
        relatedPaths: comp,
        detail: `父边成环：${titles}`,
        repair,
      });
    }
  }

  private parentsOfEffective(nodePath: string): string[] {
    const result: string[] = [];
    const primary = this.effectivePrimary.get(nodePath);
    if (primary) result.push(primary);
    const reuse = this.effectiveReuse.get(nodePath);
    if (reuse) result.push(...reuse);
    return result;
  }

  // ── 查询 ──────────────────────────────────────────────────────────────────

  getPrimaryParent(path: string): string | null {
    return this.effectivePrimary.get(path) ?? null;
  }

  getReuseParents(path: string): string[] {
    return this.effectiveReuse.get(path) ?? [];
  }

  getParents(path: string): ParentEdge[] {
    const result: ParentEdge[] = [];
    const primary = this.effectivePrimary.get(path);
    if (primary) result.push({ path: primary, via: "primary" });
    const reuse = [...(this.effectiveReuse.get(path) ?? [])];
    reuse.sort((a, b) =>
      compareNodeValues(
        this.nodes.get(a) ?? { order: null, title: a, path: a },
        this.nodes.get(b) ?? { order: null, title: b, path: b }
      )
    );
    for (const parent of reuse) result.push({ path: parent, via: "reuse" });
    return result;
  }

  getChildren(path: string): ChildEdge[] {
    return this.childrenMap.get(path) ?? [];
  }

  getSiblings(path: string): ChildEdge[] {
    const primaryParent = this.effectivePrimary.get(path);
    if (!primaryParent) return [];
    return this.getChildren(primaryParent).filter((edge) => edge.path !== path);
  }

  getRelated(path: string): string[] {
    const set = this.relatedMap.get(path);
    if (!set) return [];
    return [...set].sort((a, b) =>
      compareNodeValues(
        this.nodes.get(a) ?? { order: null, title: a, path: a },
        this.nodes.get(b) ?? { order: null, title: b, path: b }
      )
    );
  }

  /** 谁声明了 nodePath 与 neighborPath 的相关关系（用于显示来源）。 */
  getRelatedSources(nodePath: string, neighborPath: string): string[] {
    const sources = this.relatedDeclarers.get(nodePath)?.get(neighborPath);
    return sources ? [...sources].sort() : [];
  }

  getIssueCount(path: string): number {
    return this.issueCountByNode.get(path) ?? 0;
  }

  /** 没有有效主父、且不是根笔记的顶层条目（未归类托盘）。 */
  getUncategorized(): UncategorizedItem[] {
    const items: UncategorizedItem[] = [];
    for (const node of this.nodes.values()) {
      if (node.path === this.rootPath) continue;
      if (this.effectivePrimary.has(node.path)) continue;
      items.push({ path: node.path, descendants: this.countPrimaryDescendants(node.path) });
    }
    items.sort((a, b) =>
      compareNodeValues(
        this.nodes.get(a.path) ?? { order: null, title: a.path, path: a.path },
        this.nodes.get(b.path) ?? { order: null, title: b.path, path: b.path }
      )
    );
    return items;
  }

  private countPrimaryDescendants(path: string): number {
    const seen = new Set<string>([path]);
    const stack = [path];
    let count = 0;
    while (stack.length > 0) {
      const current = stack.pop() as string;
      for (const child of this.primaryChildrenMap.get(current) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        count += 1;
        stack.push(child);
      }
    }
    return count;
  }

  /** ancestor 是否为 node 的祖先（沿主父 + 复用父向上，不含相等）。 */
  isAncestor(ancestor: string, node: string): boolean {
    if (ancestor === node) return false;
    const seen = new Set<string>([node]);
    const stack = [node];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      for (const parent of this.parentsOfEffective(current)) {
        if (parent === ancestor) return true;
        if (!seen.has(parent)) {
          seen.add(parent);
          stack.push(parent);
        }
      }
    }
    return false;
  }

  /** 增加 parentPath -> childPath 的父边是否会成环。 */
  wouldCreateCycle(parentPath: string, childPath: string): boolean {
    if (parentPath === childPath) return true;
    return this.isAncestor(childPath, parentPath);
  }

  compareNodePaths(a: string, b: string): number {
    return compareNodeValues(
      this.nodes.get(a) ?? { order: null, title: a, path: a },
      this.nodes.get(b) ?? { order: null, title: b, path: b }
    );
  }
}
