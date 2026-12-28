import type { KnowledgeGraph } from "./graph";

export interface FocusModel {
  center: string;
  parent: string | null;
  children: string[];
  siblings: string[];
  lineage: string[];
  connectedToRoot: boolean;
}

/** 聚焦视图所需的结构模型：单父的父 / 子 / 兄弟与知识族谱。 */
export function buildFocusModel(graph: KnowledgeGraph, centerPath: string): FocusModel | null {
  if (!graph.has(centerPath)) return null;
  const lineage = graph.getLineage(centerPath);
  return {
    center: centerPath,
    parent: graph.getParent(centerPath),
    children: graph.getChildren(centerPath),
    siblings: graph.getSiblings(centerPath),
    lineage,
    connectedToRoot: lineage.length > 0 && lineage[0] === graph.rootPath,
  };
}
