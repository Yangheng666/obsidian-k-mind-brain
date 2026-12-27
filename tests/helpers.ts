import { KnowledgeGraph, type KmbFieldEdit } from "../src/core/graph";
import { sanitizeNoteTitle, uniqueNotePath } from "../src/core/links";
import { rawMetaFromFrontmatter, type RawNodeMeta } from "../src/core/meta";
import type { OperationContext, WritePlan } from "../src/core/operations";
import { titleFromPath } from "../src/core/paths";

export interface NodeSpec {
  title: string;
  path?: string;
  parent?: string;
  reuse?: string[];
  related?: string[];
  order?: number;
  type?: string;
  aliases?: string[];
}

interface NodeState {
  path: string;
  title: string;
  parent?: string;
  reuse: string[];
  related: string[];
  order?: number;
  type?: string;
  aliases: string[];
}

export interface TestVaultOptions {
  root?: string;
  folder?: string;
  /** 知识区外的 Markdown 路径（用于解析到 outside）。 */
  outside?: string[];
}

/** 纯内存的测试用“知识区”：按标题解析链接，不依赖 Obsidian。 */
export class TestVault {
  nodes = new Map<string, NodeState>();
  outside: { path: string; title: string }[];
  folder: string;
  rootPath: string;
  graph!: KnowledgeGraph;

  constructor(specs: NodeSpec[], options: TestVaultOptions = {}) {
    this.folder = options.folder ?? "K";
    this.outside = (options.outside ?? []).map((path) => ({ path, title: titleFromPath(path) }));
    for (const spec of specs) {
      const path = spec.path ?? `${this.folder}/${spec.title}.md`;
      this.nodes.set(path, {
        path,
        title: spec.title,
        parent: spec.parent,
        reuse: [...(spec.reuse ?? [])],
        related: [...(spec.related ?? [])],
        order: spec.order,
        type: spec.type,
        aliases: [...(spec.aliases ?? [])],
      });
    }
    const first = this.nodes.values().next().value as NodeState | undefined;
    const rootTitle = options.root ?? first?.title;
    const rootNode = rootTitle ? this.findByTitle(rootTitle) : undefined;
    this.rootPath = rootNode?.path ?? first?.path ?? "";
    this.rebuild();
  }

  findByTitle(title: string): NodeState | undefined {
    const lower = title.toLowerCase();
    for (const node of this.nodes.values()) {
      if (node.title.toLowerCase() === lower) return node;
    }
    return undefined;
  }

  pathOf(title: string): string {
    const node = this.findByTitle(title);
    if (!node) throw new Error(`no node titled ${title}`);
    return node.path;
  }

  private resolver = (link: string, _source: string): { path: string; inArea: boolean } | null => {
    const lower = link.toLowerCase();
    const noExt = lower.replace(/\.md$/, "");
    for (const node of this.nodes.values()) {
      if (node.title.toLowerCase() === lower) return { path: node.path, inArea: true };
      if (node.path.replace(/\.md$/i, "").toLowerCase() === noExt) return { path: node.path, inArea: true };
    }
    for (const out of this.outside) {
      if (out.title.toLowerCase() === lower) return { path: out.path, inArea: false };
      if (out.path.replace(/\.md$/i, "").toLowerCase() === noExt) return { path: out.path, inArea: false };
    }
    return null;
  };

  private metaOf(node: NodeState): RawNodeMeta {
    const fm: Record<string, unknown> = {};
    if (node.parent !== undefined) fm.kmb_parent = `[[${node.parent}]]`;
    if (node.reuse.length > 0) fm.kmb_reuse = node.reuse.map((entry) => `[[${entry}]]`);
    if (node.related.length > 0) fm.kmb_related = node.related.map((entry) => `[[${entry}]]`);
    if (node.order !== undefined) fm.kmb_order = node.order;
    if (node.type !== undefined) fm.kmb_type = node.type;
    if (node.aliases.length > 0) fm.aliases = [...node.aliases];
    return rawMetaFromFrontmatter(node.path, fm);
  }

  rebuild(): void {
    const graph = new KnowledgeGraph(this.resolver, this.rootPath);
    for (const node of this.nodes.values()) graph.upsertNode(this.metaOf(node));
    graph.resolveAllLinks();
    graph.rebuildDerived();
    this.graph = graph;
  }

  linkFor(targetPath: string): string {
    const base = titleFromPath(targetPath);
    const same = [...this.nodes.values()].filter(
      (node) => node.title.toLowerCase() === base.toLowerCase()
    );
    return same.length <= 1 ? base : targetPath.replace(/\.md$/i, "");
  }

  newNotePath(title: string): string {
    const safe = sanitizeNoteTitle(title);
    return uniqueNotePath(`${this.folder}/${safe}`, (candidate) => this.nodes.has(candidate));
  }

  ctx(): OperationContext {
    return {
      linkFor: (targetPath) => this.linkFor(targetPath),
      newNotePath: (title) => this.newNotePath(title),
    };
  }

  private patch(node: NodeState, edit: KmbFieldEdit): void {
    if (edit.parent !== undefined) node.parent = edit.parent ?? undefined;
    if (edit.reuse !== undefined) node.reuse = [...(edit.reuse ?? [])];
    if (edit.related !== undefined) node.related = [...(edit.related ?? [])];
    if (edit.order !== undefined) node.order = edit.order ?? undefined;
    if (edit.type !== undefined) node.type = edit.type ?? undefined;
  }

  applyPlan(plan: WritePlan): void {
    if (plan.rejected) throw new Error(`plan rejected: ${plan.rejected}`);
    for (const step of plan.steps) {
      if (step.kind === "create") {
        const path = step.path;
        this.nodes.set(path, {
          path,
          title: step.title ?? titleFromPath(path),
          parent: step.edit.parent ?? undefined,
          reuse: [...(step.edit.reuse ?? [])],
          related: [...(step.edit.related ?? [])],
          order: step.edit.order ?? undefined,
          type: step.edit.type ?? undefined,
          aliases: [],
        });
      } else {
        const node = this.nodes.get(step.path);
        if (!node) throw new Error(`no node at ${step.path}`);
        this.patch(node, step.edit);
      }
    }
    this.rebuild();
  }

  titles(): string[] {
    return [...this.nodes.values()].map((node) => node.title).sort();
  }

  titlesOf(paths: string[]): string[] {
    return paths.map((path) => this.graph.get(path)?.title ?? titleFromPath(path));
  }
}
