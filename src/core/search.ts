import { compareTitles } from "./links";
import type { GraphNode, KnowledgeGraph } from "./graph";

export interface KnowledgeSearchHit {
  path: string;
  title: string;
  aliases: string[];
  parentPath: string | null;
  /** 根之外、当前没有有效父节点的笔记（显示在未归类托盘）。 */
  unclassified: boolean;
}

export interface KnowledgeSearchResult {
  hits: KnowledgeSearchHit[];
  totalMatches: number;
}

function matchRank(node: GraphNode, query: string): number {
  const title = node.title.toLocaleLowerCase();
  let rank = -1;
  if (title === query) rank = 0;
  else if (title.startsWith(query)) rank = 2;
  else if (title.includes(query)) rank = 4;

  for (const alias of node.aliases) {
    const lower = alias.toLocaleLowerCase();
    if (lower === query) rank = rank < 0 ? 1 : Math.min(rank, 1);
    else if (lower.startsWith(query)) rank = rank < 0 ? 3 : Math.min(rank, 3);
    else if (lower.includes(query)) rank = rank < 0 ? 5 : Math.min(rank, 5);
  }
  return rank;
}

/**
 * F09 顶部搜索：只匹配知识区内笔记的标题 / 别名，不含正文全文。
 * 查询为空时不返回候选，避免在 1 万篇知识区里一次渲染整张列表。
 */
export function searchKnowledgeNodes(
  graph: KnowledgeGraph,
  query: string,
  limit = 50
): KnowledgeSearchResult {
  const q = query.trim().toLocaleLowerCase();
  if (q.length === 0) return { hits: [], totalMatches: 0 };

  const matched: { node: GraphNode; rank: number }[] = [];
  for (const node of graph.nodes.values()) {
    const rank = matchRank(node, q);
    if (rank >= 0) matched.push({ node, rank });
  }
  matched.sort(
    (a, b) =>
      a.rank - b.rank ||
      compareTitles(a.node.title, b.node.title) ||
      a.node.path.localeCompare(b.node.path)
  );

  const cap = Math.max(1, limit);
  return {
    totalMatches: matched.length,
    hits: matched.slice(0, cap).map(({ node }) => ({
      path: node.path,
      title: node.title,
      aliases: [...node.aliases],
      parentPath: node.parentPath,
      unclassified:
        node.path !== graph.rootPath && node.parentPath === null,
    })),
  };
}
