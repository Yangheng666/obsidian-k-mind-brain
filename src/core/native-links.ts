import type { KnowledgeGraph } from "./graph";
import { compareTitles } from "./links";

export type NativeLinkDirection = "out" | "in" | "both";

export interface NativeLinkReference {
  link: string;
  origin: "link" | "embed" | "frontmatter";
}

/** 与 Obsidian CachedMetadata 的最小结构兼容，便于纯逻辑测试。 */
export interface NativeLinkCacheLike {
  links?: ReadonlyArray<{ link: string }>;
  embeds?: ReadonlyArray<{ link: string }>;
  frontmatterLinks?: ReadonlyArray<{ link: string }>;
}

export interface NativeLinkSource {
  path: string;
  cache: NativeLinkCacheLike | null | undefined;
}

export type ResolveNativeLink = (link: string, sourcePath: string) => string | null;

export interface NativeLinkEntry {
  path: string;
  direction: NativeLinkDirection;
}

export const NATIVE_LINK_DIRECTION_GLYPH: Record<NativeLinkDirection, string> = {
  out: "→",
  in: "←",
  both: "↔",
};

export const NATIVE_LINK_DIRECTION_LABEL: Record<NativeLinkDirection, string> = {
  out: "出链",
  in: "入链",
  both: "双向（出链 + 入链）",
};

/** 收集一篇笔记的正文、嵌入、属性里的 Obsidian 原生链接。 */
export function collectNativeLinkRefs(
  cache: NativeLinkCacheLike | null | undefined
): NativeLinkReference[] {
  const refs: NativeLinkReference[] = [];
  const add = (
    list: ReadonlyArray<{ link: string }> | undefined,
    origin: NativeLinkReference["origin"]
  ): void => {
    for (const entry of list ?? []) {
      const link = typeof entry?.link === "string" ? entry.link.trim() : "";
      if (link.length > 0) refs.push({ link, origin });
    }
  };
  add(cache?.links, "link");
  add(cache?.embeds, "embed");
  add(cache?.frontmatterLinks, "frontmatter");
  return refs;
}

/**
 * 原生链接索引：只保存已解析到具体笔记的链接目标，不读正文。
 * 入链由 setOutgoing 反向维护；同一来源到同一目标多次链接只算一次。
 */
export class NativeLinkIndex {
  private readonly outgoing = new Map<string, Set<string>>();
  private readonly incoming = new Map<string, Set<string>>();

  setOutgoing(sourcePath: string, targets: Iterable<string>): void {
    const previous = this.outgoing.get(sourcePath);
    if (previous) {
      for (const target of previous) {
        const sources = this.incoming.get(target);
        sources?.delete(sourcePath);
        if (sources && sources.size === 0) this.incoming.delete(target);
      }
    }

    const next = new Set<string>();
    for (const target of targets) {
      if (!target || target === sourcePath) continue;
      next.add(target);
    }

    if (next.size === 0) {
      this.outgoing.delete(sourcePath);
      return;
    }

    this.outgoing.set(sourcePath, next);
    for (const target of next) {
      const sources = this.incoming.get(target) ?? new Set<string>();
      sources.add(sourcePath);
      this.incoming.set(target, sources);
    }
  }

  getOutgoing(sourcePath: string): string[] {
    return [...(this.outgoing.get(sourcePath) ?? [])];
  }

  getIncoming(targetPath: string): string[] {
    return [...(this.incoming.get(targetPath) ?? [])];
  }

  /** 出链 / 入链合并：同一目标只出现一次，并标记方向。 */
  getLinksFor(centerPath: string): NativeLinkEntry[] {
    const outgoing = this.outgoing.get(centerPath) ?? new Set<string>();
    const incoming = this.incoming.get(centerPath) ?? new Set<string>();
    const all = new Set<string>([...outgoing, ...incoming]);
    all.delete(centerPath);
    return [...all].map((path) => ({
      path,
      direction: outgoing.has(path)
        ? incoming.has(path)
          ? "both"
          : "out"
        : "in",
    }));
  }
}

/** 从 Obsidian metadataCache 的缓存结构构建原生链接索引；解析失败或区外目标由 resolver 返回 null。 */
export function buildNativeLinkIndex(
  sources: readonly NativeLinkSource[],
  resolveTarget: ResolveNativeLink
): NativeLinkIndex {
  const index = new NativeLinkIndex();
  for (const source of sources) {
    const targets = new Set<string>();
    for (const ref of collectNativeLinkRefs(source.cache)) {
      const target = resolveTarget(ref.link, source.path);
      if (target && target !== source.path) targets.add(target);
    }
    index.setOutgoing(source.path, targets);
  }
  return index;
}

/**
 * 聚焦左区模型：只保留知识区内、已解析、未出现在父 / 子 / 兄弟区的链接目标；
 * 同一目标已在索引中合并方向。
 */
export function buildLinkZoneItems(
  graph: KnowledgeGraph,
  index: NativeLinkIndex,
  centerPath: string
): NativeLinkEntry[] {
  if (!graph.has(centerPath)) return [];
  const structural = new Set<string>([centerPath]);
  const parent = graph.getParent(centerPath);
  if (parent) structural.add(parent);
  for (const child of graph.getChildren(centerPath)) structural.add(child);
  for (const sibling of graph.getSiblings(centerPath)) structural.add(sibling);

  return index
    .getLinksFor(centerPath)
    .filter((entry) => !structural.has(entry.path) && graph.has(entry.path))
    .sort(
      (a, b) =>
        compareTitles(graph.get(a.path)?.title ?? a.path, graph.get(b.path)?.title ?? b.path) ||
        a.path.localeCompare(b.path)
    );
}
