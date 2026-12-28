import type { GraphNode, KnowledgeGraph } from "./graph";
import { compareTitles } from "./links";
import { titleFromPath } from "./paths";

export type RelationAction = "child" | "sibling";

export const RELATION_ACTION_LABEL: Record<RelationAction, string> = {
  child: "分解（子）",
  sibling: "同级",
};

export type RelationTargetDecision =
  | { kind: "ok"; message?: string }
  | { kind: "noop"; message: string }
  | { kind: "reject"; message: string };

export interface RelationCreateStep {
  kind: "create";
  path: string;
  /** 新笔记的父路径；null 表示新笔记没有父节点。 */
  parentPath: string | null;
}

export interface RelationUpdateStep {
  kind: "update";
  path: string;
  /** null 表示移除 kmb_parent（节点进入未归类）。 */
  parentPath: string | null;
}

export type RelationStep = RelationCreateStep | RelationUpdateStep;

export type RelationPlan =
  | { kind: "reject"; message: string }
  | { kind: "noop"; message: string; selectedPath: string | null }
  | {
      kind: "plan";
      steps: RelationStep[];
      selectedPath: string;
      /** 仅新建笔记时设置：创建后在原生编辑器打开。 */
      openPath: string | null;
      message: string;
    };

export type ParentChangePlan =
  | { kind: "reject"; message: string }
  | { kind: "noop"; message: string; selectedPath: string | null }
  | {
      kind: "plan";
      steps: RelationStep[];
      selectedPath: string;
      /** true 表示节点原本已有父节点（或将移出未归类），执行前应清晰提示。 */
      replacesParent: boolean;
      previousParentPath: string | null;
      message: string;
    };

export interface RelationPlanContext {
  /** 生成一个不冲突的知识区根目录新笔记路径（含 .md）。 */
  newNotePath(title: string): string;
}

export interface RelationExecutionResult {
  ok: boolean;
  /** false 时保留浮层并把 message 显示为行内错误。 */
  close: boolean;
  message: string;
}

export interface RelationCandidate {
  path: string;
  title: string;
  aliases: string[];
  parentPath: string | null;
  decision: RelationTargetDecision;
}

export interface RelationSearch {
  candidates: RelationCandidate[];
  totalMatches: number;
}

function reject(message: string): RelationPlan {
  return { kind: "reject", message };
}

/** 旧 kmb_parent 未解析 / 自引用 / 区外：写入新父前提醒会覆盖旧链接，但不阻止显式操作。 */
function unresolvedParentNotice(node: GraphNode): string | null {
  if (node.parentPath === null && node.parentLink !== null) {
    return `旧父链接「${node.parentLink}」未生效，执行后会替换它`;
  }
  return null;
}

/** 当前动作是否可用（按钮置灰、输入框禁用时显示原因）。 */
export function relationActionDisabled(
  graph: KnowledgeGraph,
  centerPath: string,
  action: RelationAction
): string | null {
  if (!graph.has(centerPath)) return "当前中心不在知识区内";
  if (action !== "child" && action !== "sibling") return "不支持的关联动作";
  if (action === "sibling" && graph.getParent(centerPath) === null) {
    return centerPath === graph.rootPath
      ? "根笔记没有父节点，无法创建或关联同级"
      : "当前中心未归类（没有父节点），无法创建或关联同级";
  }
  return null;
}

/** 判断已有目标在当前动作下可写、已是目标状态，还是必须拒绝。 */
export function relationTargetDecision(
  graph: KnowledgeGraph,
  centerPath: string,
  action: RelationAction,
  targetPath: string
): RelationTargetDecision {
  const center = graph.get(centerPath);
  if (!center) return { kind: "reject", message: "当前中心不在知识区内" };
  const target = graph.get(targetPath);
  if (!target) return { kind: "reject", message: "目标笔记不在知识区内" };
  if (targetPath === centerPath) return { kind: "reject", message: "不能把笔记与自己建立关系" };
  if (action !== "child" && action !== "sibling") {
    return { kind: "reject", message: "不支持的关联动作" };
  }

  if (action === "child") {
    if (targetPath === graph.rootPath) return { kind: "reject", message: "根笔记不能有父节点" };
    const parent = graph.getParent(targetPath);
    if (parent === centerPath) {
      return { kind: "noop", message: `「${target.title}」已经是当前中心的子节点` };
    }
    if (parent !== null) {
      return { kind: "reject", message: `「${target.title}」已有父节点；单父模式不能再挂到第二个父节点下` };
    }
    if (graph.wouldCreateCycle(centerPath, targetPath)) {
      return { kind: "reject", message: `不能把「${target.title}」放到当前中心下：会形成环` };
    }
    const warning = unresolvedParentNotice(target);
    return warning ? { kind: "ok", message: warning } : { kind: "ok" };
  }

  // sibling
  const sharedParent = graph.getParent(centerPath);
  if (sharedParent === null) {
    return { kind: "reject", message: "当前中心没有父节点（根或未归类），无法关联同级" };
  }
  if (targetPath === graph.rootPath) return { kind: "reject", message: "根笔记不能有父节点" };
  if (targetPath === sharedParent) {
    return { kind: "reject", message: "不能把当前中心的父节点设为同级" };
  }
  const targetParent = graph.getParent(targetPath);
  if (targetParent === sharedParent) {
    return { kind: "noop", message: `「${target.title}」已经是当前中心的同级` };
  }
  if (targetParent !== null) {
    return { kind: "reject", message: `「${target.title}」已有父节点；单父模式不能再挂到第二个父节点下` };
  }
  if (graph.wouldCreateCycle(sharedParent, targetPath)) {
    return { kind: "reject", message: `不能把「${target.title}」设为同级：会形成环` };
  }
  const warning = unresolvedParentNotice(target);
  return warning ? { kind: "ok", message: warning } : { kind: "ok" };
}

/** 拖拽设父 / 改父的校验：单父、拒绝根 / 自指 / 成环 / 已是子节点。 */
export function parentChangeDecision(
  graph: KnowledgeGraph,
  nodePath: string,
  parentPath: string
): RelationTargetDecision {
  const node = graph.get(nodePath);
  if (!node) return { kind: "reject", message: "被拖动的笔记不在知识区内" };
  const parent = graph.get(parentPath);
  if (!parent) return { kind: "reject", message: "目标父节点不在知识区内" };
  if (nodePath === graph.rootPath) {
    return { kind: "reject", message: "根笔记不能有父节点，不能拖到其他节点下" };
  }
  if (nodePath === parentPath) {
    return { kind: "reject", message: "不能把节点设为它自己的父节点" };
  }
  const currentParent = graph.getParent(nodePath);
  if (currentParent === parentPath) {
    return {
      kind: "noop",
      message: `「${node.title}」已经是「${parent.title}」的子节点`,
    };
  }
  if (graph.wouldCreateCycle(parentPath, nodePath)) {
    return {
      kind: "reject",
      message: `不能把「${node.title}」挂到「${parent.title}」下：会形成环（目标在它的后代中）`,
    };
  }
  const warning = unresolvedParentNotice(node);
  return warning ? { kind: "ok", message: warning } : { kind: "ok" };
}

/**
 * 拖拽设父 / 改父的写入计划。
 * 已有父节点时替换旧父（单父）；未归类节点直接接入；具体确认由执行层负责。
 */
export function planParentChange(
  graph: KnowledgeGraph,
  nodePath: string,
  parentPath: string
): ParentChangePlan {
  const decision = parentChangeDecision(graph, nodePath, parentPath);
  if (decision.kind === "reject") return { kind: "reject", message: decision.message };
  if (decision.kind === "noop") {
    return { kind: "noop", message: decision.message, selectedPath: nodePath };
  }
  const node = graph.get(nodePath)!;
  const parent = graph.get(parentPath)!;
  const previousParentPath = graph.getParent(nodePath);
  const previousParentTitle =
    previousParentPath === null
      ? null
      : graph.get(previousParentPath)?.title ?? previousParentPath;
  const warning = decision.message;
  const message =
    previousParentPath === null
      ? `已将「${node.title}」挂到「${parent.title}」下${warning ? `；${warning}` : ""}`
      : `已将「${node.title}」的父节点从「${previousParentTitle}」改为「${parent.title}」`;
  return {
    kind: "plan",
    steps: [{ kind: "update", path: nodePath, parentPath }],
    selectedPath: nodePath,
    replacesParent: previousParentPath !== null,
    previousParentPath,
    message,
  };
}

/** 拖到未归类托盘：移除父节点（kmb_parent）。根拒绝；已未归类无操作。 */
export function planNodeDetach(graph: KnowledgeGraph, nodePath: string): ParentChangePlan {
  const node = graph.get(nodePath);
  if (!node) return { kind: "reject", message: "被拖动的笔记不在知识区内" };
  if (nodePath === graph.rootPath) {
    return { kind: "reject", message: "根笔记不能移入未归类托盘" };
  }
  const previousParentPath = graph.getParent(nodePath);
  if (previousParentPath === null) {
    return {
      kind: "noop",
      message: `「${node.title}」已经在未归类托盘中`,
      selectedPath: nodePath,
    };
  }
  const previousParentTitle =
    graph.get(previousParentPath)?.title ?? previousParentPath;
  const descendantCount = graph.getDescendantCount(nodePath);
  const suffix =
    descendantCount > 0 ? `；它的 ${descendantCount} 个后代仍保留在它下面` : "";
  return {
    kind: "plan",
    steps: [{ kind: "update", path: nodePath, parentPath: null }],
    selectedPath: nodePath,
    replacesParent: true,
    previousParentPath,
    message: `已将「${node.title}」移入未归类（原父节点「${previousParentTitle}」）${suffix}`,
  };
}

function decisionToPlan(
  graph: KnowledgeGraph,
  centerPath: string,
  action: RelationAction,
  targetPath: string
): RelationPlan {
  const decision = relationTargetDecision(graph, centerPath, action, targetPath);
  if (decision.kind === "reject") return reject(decision.message);
  if (decision.kind === "noop") {
    return { kind: "noop", message: decision.message, selectedPath: targetPath };
  }

  const center = graph.get(centerPath)!;
  const target = graph.get(targetPath)!;
  if (action === "child") {
    const warning = unresolvedParentNotice(target);
    return {
      kind: "plan",
      steps: [{ kind: "update", path: targetPath, parentPath: centerPath }],
      selectedPath: targetPath,
      openPath: null,
      message: `已将「${target.title}」挂到当前中心「${center.title}」下${
        warning ? `；${warning}` : ""
      }`,
    };
  }
  const sharedParent = graph.getParent(centerPath);
  if (!sharedParent) return reject("当前中心没有父节点，无法关联同级");
  const warning = unresolvedParentNotice(target);
  return {
    kind: "plan",
    steps: [{ kind: "update", path: targetPath, parentPath: sharedParent }],
    selectedPath: targetPath,
    openPath: null,
    message: `已将「${target.title}」挂为当前中心「${center.title}」的同级${
      warning ? `；${warning}` : ""
    }`,
  };
}

/**
 * 以当前中心 C 为基准，为“分解（子）/ 同级”生成单父写入计划。
 * 单父树中除根外每个节点都应有父；不提供给中心再挂 / 插父的“总结（父）”动作。
 * 只描述改哪些笔记和父路径；实际链接文本由执行层按当前 Vault 路径计算。
 */
export function planRelationAction(
  graph: KnowledgeGraph,
  centerPath: string,
  action: RelationAction,
  input: string,
  existingPath: string | null,
  ctx: RelationPlanContext
): RelationPlan {
  const center = graph.get(centerPath);
  if (!center) return reject("当前中心不在知识区内");
  if (action !== "child" && action !== "sibling") return reject("不支持的关联动作");

  if (existingPath !== null) {
    return decisionToPlan(graph, centerPath, action, existingPath);
  }

  const title = input.trim();
  if (title.length === 0) return reject("请先输入标题或选择已有笔记");

  const disabled = relationActionDisabled(graph, centerPath, action);
  if (disabled) return reject(disabled);

  const newPath = ctx.newNotePath(title);
  if (!newPath) return reject("无法生成新笔记路径");
  if (graph.has(newPath)) return reject(`新笔记路径已存在：${newPath}`);
  const newTitle = titleFromPath(newPath);

  if (action === "child") {
    return {
      kind: "plan",
      steps: [{ kind: "create", path: newPath, parentPath: centerPath }],
      selectedPath: newPath,
      openPath: newPath,
      message: `已新建子节点「${newTitle}」`,
    };
  }

  const sharedParent = graph.getParent(centerPath);
  if (!sharedParent) return reject("当前中心没有父节点，无法创建同级");
  return {
    kind: "plan",
    steps: [{ kind: "create", path: newPath, parentPath: sharedParent }],
    selectedPath: newPath,
    openPath: newPath,
    message: `已新建同级节点「${newTitle}」`,
  };
}

/**
 * 标题 / 别名搜索（不包含“新建”行）。
 * 查询为空时不返回候选，避免在 1 万篇知识区里一次渲染整棵树。
 */
export function searchRelationCandidates(
  graph: KnowledgeGraph,
  centerPath: string,
  action: RelationAction,
  query: string,
  limit = 50
): RelationSearch {
  const q = query.trim().toLocaleLowerCase();
  if (q.length === 0) return { candidates: [], totalMatches: 0 };

  const matched: { node: GraphNode; rank: number }[] = [];
  for (const node of graph.nodes.values()) {
    const title = node.title.toLocaleLowerCase();
    const aliases = node.aliases.map((alias) => alias.toLocaleLowerCase());
    const exact = title === q || aliases.includes(q);
    const includes = title.includes(q) || aliases.some((alias) => alias.includes(q));
    if (includes) matched.push({ node, rank: exact ? 0 : 1 });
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
    candidates: matched.slice(0, cap).map(({ node }) => ({
      path: node.path,
      title: node.title,
      aliases: [...node.aliases],
      parentPath: node.parentPath,
      decision: relationTargetDecision(graph, centerPath, action, node.path),
    })),
  };
}
