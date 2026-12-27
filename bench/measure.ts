import { performance } from "node:perf_hooks";

import { KnowledgeGraph } from "../src/core/graph";
import { buildFocusModel, buildGlobalTree, layoutGlobalTree } from "../src/core/layout";
import { rawMetaFromFrontmatter } from "../src/core/meta";
import { SearchIndex } from "../src/core/search";

const N = 10000;
const FOLDER = "知识区";
const rootTitle = "节点1";

interface NoteRecord {
  path: string;
  fm: Record<string, unknown>;
}

const records: NoteRecord[] = [];
const titleToPath = new Map<string, string>();
for (let i = 1; i <= N; i += 1) {
  const title = `节点${i}`;
  const path = `${FOLDER}/${title}.md`;
  titleToPath.set(title.toLowerCase(), path);
}

let primaryEdges = 0;
let reuseEdges = 0;
let relatedDeclarations = 0;

for (let i = 1; i <= N; i += 1) {
  const title = `节点${i}`;
  const path = `${FOLDER}/${title}.md`;
  const fm: Record<string, unknown> = {};
  if (i > 1) {
    const parent = Math.floor((i - 2) / 4) + 1;
    fm.kmb_parent = `[[节点${parent}]]`;
    primaryEdges += 1;
  }
  if (i > 1 && i % 2 === 0) {
    const primary = Math.floor((i - 2) / 4) + 1;
    const candidate = Math.max(1, Math.floor(i / 16) - 1);
    if (candidate !== primary && candidate !== i) {
      fm.kmb_reuse = [`[[节点${candidate}]]`];
      reuseEdges += 1;
    }
  }
  if (i > 1) {
    const related = i === N ? 2 : i + 1;
    fm.kmb_related = [`[[节点${related}]]`];
    relatedDeclarations += 1;
  }
  if (i % 7 === 0) fm.kmb_order = i;
  if (i % 10 === 0) fm.aliases = [`别名${i}`, `alias-${i}`];
  records.push({ path, fm });
}

const resolver = (link: string, _source: string): { path: string; inArea: boolean } | null => {
  const path = titleToPath.get(link.toLowerCase());
  return path ? { path, inArea: true } : null;
};
const rootPath = titleToPath.get(rootTitle.toLowerCase()) as string;

function round(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function measure(fn: () => void, iterations = 1): number {
  // 预热
  fn();
  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) fn();
  return (performance.now() - start) / iterations;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

// 冷启动索引：frontmatter → 图 + 邻接 + 问题
const coldStart = performance.now();
const graph = new KnowledgeGraph(resolver, rootPath);
for (const record of records) graph.upsertNode(rawMetaFromFrontmatter(record.path, record.fm));
graph.resolveAllLinks();
graph.rebuildDerived();
const coldMs = performance.now() - coldStart;

// 搜索索引
const searchIndex = new SearchIndex();
const searchRebuildMs = measure(() => searchIndex.rebuild(graph));
searchIndex.rebuild(graph);
const searchQueries = ["节点1234", "12", "节点", "别名1230", "alias-1230", "不存在的关键词"];
const searchMs: { [key: string]: number } = {};
for (const query of searchQueries) {
  const times: number[] = [];
  for (let i = 0; i < 30; i += 1) {
    const start = performance.now();
    searchIndex.search(query, 30);
    times.push(performance.now() - start);
  }
  searchMs[query] = round(median(times));
}

// 切换中心：聚焦模型
const centerCandidates: string[] = [];
for (let i = 1; i <= 200; i += 1) centerCandidates.push(`节点${1 + ((i * 37) % N)}`);
centerCandidates.push(rootTitle);
const focusTimes: number[] = [];
for (const title of centerCandidates) {
  const path = titleToPath.get(title.toLowerCase()) as string;
  const start = performance.now();
  buildFocusModel(graph, path);
  focusTimes.push(performance.now() - start);
}

// 全局视图：2 层 / 3 层 / 全部
const depthResults: { [key: string]: { ms: number; nodes: number; truncated: boolean } } = {};
for (const depth of [2, 3, -1]) {
  const times: number[] = [];
  let lastModel = { nodes: 0, truncated: false };
  for (let round = 0; round < 10; round += 1) {
    const start = performance.now();
    const tree = buildGlobalTree(graph, rootPath, {
      depthLimit: depth,
      collapsed: new Set(),
      locallyExpanded: new Set(),
    });
    const layout = layoutGlobalTree(tree);
    times.push(performance.now() - start);
    lastModel = { nodes: layout.nodes.length, truncated: layout.truncated };
  }
  depthResults[String(depth)] = {
    ms: round(median(times)),
    nodes: lastModel.nodes,
    truncated: lastModel.truncated,
  };
}

// 多父/相关读取
const sampleNode = `节点${Math.floor(N / 2)}`;
const samplePath = titleToPath.get(sampleNode.toLowerCase()) as string;
const queryTimes: number[] = [];
for (let i = 0; i < 1000; i += 1) {
  const start = performance.now();
  graph.getParents(samplePath);
  graph.getChildren(samplePath);
  graph.getRelated(samplePath);
  graph.getSiblings(samplePath);
  queryTimes.push(performance.now() - start);
}

const result = {
  dataset: {
    notes: N,
    primaryEdges,
    reuseEdges,
    relatedDeclarations,
    totalRelationDeclarations: primaryEdges + reuseEdges + relatedDeclarations,
    issues: graph.issues.length,
    searchDocs: searchIndex.size,
  },
  coldIndexMs: round(coldMs),
  searchRebuildMs: round(searchRebuildMs),
  searchMs,
  focusSwitch: {
    samples: focusTimes.length,
    medianMs: round(median(focusTimes)),
    maxMs: round(Math.max(...focusTimes)),
  },
  globalView: depthResults,
  queryMs: round(median(queryTimes)),
};

console.log(JSON.stringify(result, null, 2));
