import { performance } from "node:perf_hooks";

import { buildFocusModel } from "../src/core/focus";
import {
  buildGlobalLayout,
  estimateGlobalVisibleCount,
  GLOBAL_ALL_SAFE_LIMIT,
} from "../src/core/global";
import { KnowledgeGraph, type RawNodeInput, type ResolvedParent } from "../src/core/graph";
import { buildNativeLinkIndex, type NativeLinkSource } from "../src/core/native-links";
import { rawMetaFromFrontmatter } from "../src/core/meta";
import { searchKnowledgeNodes } from "../src/core/search";

const N = 10000;
const FOLDER = "知识区";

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

for (let i = 1; i <= N; i += 1) {
  const title = `节点${i}`;
  const path = `${FOLDER}/${title}.md`;
  const fm: Record<string, unknown> = {};
  if (i > 1) {
    const parent = Math.floor((i - 2) / 4) + 1;
    fm.kmb_parent = `[[节点${parent}]]`;
  }
  if (i % 10 === 0) fm.aliases = [`别名${i}`, `alias-${i}`];
  records.push({ path, fm });
}

const rootPath = titleToPath.get("节点1") as string;

const resolveParent = (link: string): ResolvedParent => {
  const path = titleToPath.get(link.toLowerCase());
  return path ? { status: "ok", path } : { status: "missing", path: null };
};
const resolveNative = (link: string): string | null =>
  titleToPath.get(link.toLowerCase()) ?? null;

function round(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

const sources: NativeLinkSource[] = records.map((record, index) => ({
  path: record.path,
  cache:
    index % 5 === 0
      ? {
          links: [
            {
              link: `节点${((index + 7) % N) + 1}`,
            },
          ],
        }
      : null,
}));

// 冷启动索引：frontmatter → RawNodeInput → 单父图 + Obsidian 原生链接索引
const coldStart = performance.now();
const inputs: RawNodeInput[] = records.map((record) =>
  rawMetaFromFrontmatter(record.path, record.fm)
);
const graph = new KnowledgeGraph(rootPath, inputs, resolveParent);
const nativeLinks = buildNativeLinkIndex(sources, (link, sourcePath) => {
  const target = resolveNative(link);
  return target && target !== sourcePath ? target : null;
});
const coldIndexMs = performance.now() - coldStart;

// 标题 / 别名搜索首屏（取中位数）
const searchQueries = ["节点1234", "节点", "别名1230", "alias-1230", "不存在的关键词"];
const searchMs: Record<string, number> = {};
for (const query of searchQueries) {
  for (let warmup = 0; warmup < 2; warmup += 1) searchKnowledgeNodes(graph, query, 50);
  const times: number[] = [];
  for (let i = 0; i < 30; i += 1) {
    const start = performance.now();
    searchKnowledgeNodes(graph, query, 50);
    times.push(performance.now() - start);
  }
  searchMs[query] = round(median(times));
}

// 切换中心：聚焦模型
const focusTimes: number[] = [];
for (let i = 0; i < 200; i += 1) {
  const path = titleToPath.get(`节点${1 + ((i * 37) % N)}`);
  if (!path) continue;
  const start = performance.now();
  buildFocusModel(graph, path);
  focusTimes.push(performance.now() - start);
}

// 全局视图：2 层 / 3 层 / 全部层布局
const globalLevels: Record<string, { ms: number; nodes: number }> = {};
for (const depth of [2, 3, Number.POSITIVE_INFINITY]) {
  const label = Number.isFinite(depth) ? String(depth) : "all";
  const times: number[] = [];
  let nodes = 0;
  for (let i = 0; i < 10; i += 1) {
    const start = performance.now();
    const layout = buildGlobalLayout(graph, rootPath, { maxDepth: depth });
    times.push(performance.now() - start);
    nodes = layout.nodes.length;
  }
  globalLevels[label] = { ms: round(median(times)), nodes };
}

const estimatedAll = estimateGlobalVisibleCount(graph, rootPath, Number.POSITIVE_INFINITY);
const estimatedThree = estimateGlobalVisibleCount(graph, rootPath, 3);
const fallbackLevel =
  estimatedAll <= GLOBAL_ALL_SAFE_LIMIT ? "all" : estimatedThree <= GLOBAL_ALL_SAFE_LIMIT ? 3 : 2;

const result = {
  dataset: {
    notes: graph.size,
    parentRelations: graph.size - 1,
    nativeLinkSources: sources.filter((source) => source.cache?.links?.length).length,
    issues: graph.issues.length,
  },
  coldIndexMs: round(coldIndexMs),
  searchMs,
  focusSwitch: {
    samples: focusTimes.length,
    medianMs: round(median(focusTimes)),
    maxMs: round(Math.max(...focusTimes)),
  },
  globalView: globalLevels,
  allLayerSafety: {
    estimatedAll,
    estimatedThree,
    safeLimit: GLOBAL_ALL_SAFE_LIMIT,
    fallbackLevel,
  },
};

console.log(JSON.stringify(result, null, 2));
