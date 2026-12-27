import { compareTitles } from "./links";
import type { KnowledgeGraph } from "./graph";

export interface SearchResult {
  path: string;
  title: string;
  score: number;
  matched: "title" | "alias" | "path" | "token";
}

interface SearchDoc {
  path: string;
  title: string;
  titleLower: string;
  aliases: string[];
  aliasesLower: string[];
  combinedLower: string;
}

export class SearchIndex {
  private docs: SearchDoc[] = [];
  private version = 0;

  /** 从图重建索引（只依赖标题与别名，不读正文）。 */
  rebuild(graph: KnowledgeGraph): void {
    const docs: SearchDoc[] = [];
    for (const node of graph.nodes.values()) {
      const titleLower = node.title.toLowerCase();
      const aliasesLower = node.aliases.map((alias) => alias.toLowerCase());
      docs.push({
        path: node.path,
        title: node.title,
        titleLower,
        aliases: node.aliases,
        aliasesLower,
        combinedLower: [titleLower, ...aliasesLower].join(" "),
      });
    }
    this.docs = docs;
    this.version += 1;
  }

  get size(): number {
    return this.docs.length;
  }

  getVersion(): number {
    return this.version;
  }

  /** 按标题 / 别名匹配知识区内全部笔记（含未归类）；query 为空返回空数组。 */
  search(query: string, limit = 30): SearchResult[] {
    const q = query.trim().toLowerCase();
    if (q.length === 0) return [];
    const tokens = q.split(/\s+/).filter((token) => token.length > 0);
    const results: SearchResult[] = [];
    for (const doc of this.docs) {
      let score = 0;
      let matched: SearchResult["matched"] = "path";
      if (doc.titleLower === q) {
        score = 1000;
        matched = "title";
      } else {
        let aliasExact = false;
        for (const alias of doc.aliasesLower) {
          if (alias === q) {
            aliasExact = true;
            break;
          }
        }
        if (aliasExact) {
          score = 960;
          matched = "alias";
        } else if (doc.titleLower.startsWith(q)) {
          score = 900 - Math.min(50, doc.titleLower.length - q.length);
          matched = "title";
        } else {
          let aliasPrefix = false;
          for (const alias of doc.aliasesLower) {
            if (alias.startsWith(q)) {
              aliasPrefix = true;
              break;
            }
          }
          if (aliasPrefix) {
            score = 850;
            matched = "alias";
          } else {
            const titleIndex = doc.titleLower.indexOf(q);
            if (titleIndex >= 0) {
              score = 800 - Math.min(100, titleIndex);
              matched = "title";
            } else {
              let aliasIndex = -1;
              for (const alias of doc.aliasesLower) {
                const index = alias.indexOf(q);
                if (index >= 0 && (aliasIndex < 0 || index < aliasIndex)) aliasIndex = index;
              }
              if (aliasIndex >= 0) {
                score = 750 - Math.min(100, aliasIndex);
                matched = "alias";
              } else if (tokens.length > 1 && tokens.every((token) => doc.combinedLower.includes(token))) {
                score = 400;
                matched = "token";
              } else if (doc.path.toLowerCase().includes(q)) {
                score = 300;
                matched = "path";
              }
            }
          }
        }
      }
      if (score > 0) results.push({ path: doc.path, title: doc.title, score, matched });
    }
    results.sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      const byTitle = compareTitles(a.title, b.title);
      if (byTitle !== 0) return byTitle;
      return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
    });
    return results.slice(0, limit);
  }
}
