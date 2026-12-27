import type { Issue, IssueRepair, KmbFieldEdit, KnowledgeGraph, LinkRef } from "./graph";
import { titleFromPath } from "./paths";

export type RelationAction = "child" | "parent" | "related" | "sibling";

export interface OperationContext {
  /** 把知识区节点路径转成 kmb_* 链接内文（唯一时用 basename，否则用路径）。 */
  linkFor(targetPath: string): string;
  /** 根据标题生成一个不冲突的新笔记 Vault 路径（含 .md）。 */
  newNotePath(title: string): string;
}

export interface PlanStep {
  kind: "create" | "update";
  path: string;
  title?: string;
  edit: KmbFieldEdit;
}

export interface WritePlan {
  steps: PlanStep[];
  selectedPath?: string;
  notices: string[];
  rejected?: string;
}

function rawLinks(refs: LinkRef[]): string[] {
  return refs.map((ref) => ref.link);
}

function targetOf(ref: LinkRef): string | null {
  return ref.status === "ok" ? ref.target : null;
}

function reject(reason: string): WritePlan {
  return { steps: [], notices: [], rejected: reason };
}

function noop(notices: string[], selectedPath?: string): WritePlan {
  return { steps: [], notices, selectedPath };
}

function update(path: string, edit: KmbFieldEdit): PlanStep {
  return { kind: "update", path, edit };
}

function create(path: string, edit: KmbFieldEdit): PlanStep {
  return { kind: "create", path, edit, title: titleFromPath(path) };
}

function isChildVia(graph: KnowledgeGraph, child: string, parent: string): boolean {
  if (graph.getPrimaryParent(child) === parent) return true;
  return graph.getReuseParents(child).includes(parent);
}

function titleOf(graph: KnowledgeGraph, path: string): string {
  return graph.get(path)?.title ?? titleFromPath(path);
}

/** 去掉 reuse 原始数组里所有指向 target 的条目。 */
function removeReuseTarget(refs: LinkRef[], target: string): string[] {
  return refs.filter((ref) => targetOf(ref) !== target).map((ref) => ref.link);
}

/** 当前中心 C 与标题输入：分解（子）/ 总结（父）/ 联系（相关）/ 同级。 */
export function planRelationAction(
  graph: KnowledgeGraph,
  centerPath: string,
  action: RelationAction,
  input: string,
  existingPath: string | null,
  ctx: OperationContext
): WritePlan {
  const center = graph.get(centerPath);
  if (!center) return reject("当前中心不是知识区内的笔记");
  const trimmed = input.trim();
  if (!existingPath && trimmed.length === 0) return reject("请先输入标题");

  if (existingPath !== null) {
    const target = graph.get(existingPath);
    if (!target) return reject("目标笔记不在知识区内");
    if (existingPath === centerPath) return reject("不能把笔记与自己建立关系");
    if (action === "parent" && centerPath === graph.getRootPath()) {
      return reject("根笔记不能有父节点");
    }
    if (action === "sibling" && graph.getPrimaryParent(centerPath) === null) {
      return reject("当前中心没有主父，无法创建或复用同级");
    }

    switch (action) {
      case "child": {
        if (existingPath === graph.getRootPath()) return reject("根笔记不能有父节点");
        if (isChildVia(graph, existingPath, centerPath)) {
          return noop([`「${target.title}」已经是当前中心的子节点`], existingPath);
        }
        if (graph.wouldCreateCycle(centerPath, existingPath)) {
          return reject(`不能把「${target.title}」放到当前中心下：会形成环`);
        }
        const primary = graph.getPrimaryParent(existingPath);
        if (primary === null) {
          return {
            steps: [update(existingPath, { parent: ctx.linkFor(centerPath) })],
            selectedPath: existingPath,
            notices: [`已将「${target.title}」的主父设为当前中心`],
          };
        }
        return {
          steps: [
            update(existingPath, {
              reuse: [...rawLinks(target.reuse), ctx.linkFor(centerPath)],
            }),
          ],
          selectedPath: existingPath,
          notices: [`已将当前中心加为「${target.title}」的复用父`],
        };
      }
      case "parent": {
        if (isChildVia(graph, centerPath, existingPath)) {
          return noop([`「${target.title}」已经是当前中心的父节点`], existingPath);
        }
        if (graph.wouldCreateCycle(existingPath, centerPath)) {
          return reject(`不能把「${target.title}」设为当前中心的父节点：会形成环`);
        }
        const primary = graph.getPrimaryParent(centerPath);
        if (primary === null) {
          return {
            steps: [update(centerPath, { parent: ctx.linkFor(existingPath) })],
            selectedPath: existingPath,
            notices: [`已将「${target.title}」设为主父`],
          };
        }
        return {
          steps: [
            update(centerPath, {
              reuse: [...rawLinks(center.reuse), ctx.linkFor(existingPath)],
            }),
          ],
          selectedPath: existingPath,
          notices: [`已将「${target.title}」加为复用父（主父未改）`],
        };
      }
      case "related": {
        if (graph.getRelated(centerPath).includes(existingPath)) {
          return noop([`当前中心与「${target.title}」已经相关`], existingPath);
        }
        return {
          steps: [
            update(centerPath, {
              related: [...rawLinks(center.related), ctx.linkFor(existingPath)],
            }),
          ],
          selectedPath: existingPath,
          notices: [`已建立与「${target.title}」的相关关系`],
        };
      }
      case "sibling": {
        const sharedParent = graph.getPrimaryParent(centerPath);
        if (!sharedParent) return reject("当前中心没有主父，无法创建或复用同级");
        if (existingPath === sharedParent) return reject("不能把当前中心的父节点设为同级");
        if (isChildVia(graph, existingPath, sharedParent)) {
          return noop([`「${target.title}」已经是当前中心的同级`], existingPath);
        }
        if (graph.wouldCreateCycle(sharedParent, existingPath)) {
          return reject(`不能把「${target.title}」设为同级：会形成环`);
        }
        const primary = graph.getPrimaryParent(existingPath);
        if (primary === null) {
          return {
            steps: [update(existingPath, { parent: ctx.linkFor(sharedParent) })],
            selectedPath: existingPath,
            notices: [`已将「${target.title}」的主父设为同一主父`],
          };
        }
        return {
          steps: [
            update(existingPath, {
              reuse: [...rawLinks(target.reuse), ctx.linkFor(sharedParent)],
            }),
          ],
          selectedPath: existingPath,
          notices: [`已将「${target.title}」加为同一主父下的复用同级`],
        };
      }
    }
  }

  // 新建节点
  const createPath = ctx.newNotePath(trimmed);
  const createTitle = titleFromPath(createPath);
  switch (action) {
    case "child": {
      const link = ctx.linkFor(centerPath);
      return {
        steps: [create(createPath, { parent: link })],
        selectedPath: createPath,
        notices: [`已新建子节点「${createTitle}」`],
      };
    }
    case "parent": {
      if (centerPath === graph.getRootPath()) return reject("根笔记不能有父节点");
      const link = ctx.linkFor(createPath);
      const primary = graph.getPrimaryParent(centerPath);
      let reuse = rawLinks(center.reuse);
      if (primary && !reuse.some((entry) => entry === ctx.linkFor(primary))) {
        // 旧主父进入复用父；如果已有等价条目则不再追加
        const primaryLink = ctx.linkFor(primary);
        const already = center.reuse.some((ref) => targetOf(ref) === primary);
        if (!already) reuse = [...reuse, primaryLink];
      }
      const edit: KmbFieldEdit = { parent: link };
      if (primary !== null) edit.reuse = reuse;
      return {
        steps: [create(createPath, {}), update(centerPath, edit)],
        selectedPath: createPath,
        notices: [`已新建父节点「${createTitle}」${primary ? "，原主父进入复用父" : ""}`],
      };
    }
    case "related": {
      return {
        steps: [
          create(createPath, { related: [ctx.linkFor(centerPath)] }),
        ],
        selectedPath: createPath,
        notices: [`已新建相关节点「${createTitle}」（未归类，可在相关区看到）`],
      };
    }
    case "sibling": {
      const sharedParent = graph.getPrimaryParent(centerPath);
      if (!sharedParent) return reject("当前中心没有主父，无法创建或复用同级");
      return {
        steps: [create(createPath, { parent: ctx.linkFor(sharedParent) })],
        selectedPath: createPath,
        notices: [`已新建同级节点「${createTitle}」`],
      };
    }
  }
}

/** 把 X 的主父设为 P（改主父）：旧主父进入复用父；P 若原本在复用父中会被移除。 */
export function planSetPrimaryParent(
  graph: KnowledgeGraph,
  childPath: string,
  parentPath: string,
  ctx: OperationContext
): WritePlan {
  const child = graph.get(childPath);
  const parent = graph.get(parentPath);
  if (!child) return reject("要修改的笔记不在知识区内");
  if (!parent) return reject("目标父节点不在知识区内");
  if (childPath === graph.getRootPath()) return reject("根笔记不能有父节点");
  if (childPath === parentPath) return reject("不能把笔记设为自己的父节点");
  if (graph.wouldCreateCycle(parentPath, childPath)) {
    return reject(`不能把「${parent.title}」设为「${child.title}」的主父：会形成环`);
  }
  const oldPrimary = graph.getPrimaryParent(childPath);
  if (oldPrimary === parentPath) {
    return noop([`「${parent.title}」已经是「${child.title}」的主父`], childPath);
  }

  let reuse = removeReuseTarget(child.reuse, parentPath);
  if (oldPrimary && oldPrimary !== parentPath) {
    const alreadyReuse = child.reuse.some((ref) => targetOf(ref) === oldPrimary);
    if (!alreadyReuse) reuse = [...reuse, ctx.linkFor(oldPrimary)];
  }
  const notices = [`已将「${parent.title}」设为「${child.title}」的主父`];
  if (oldPrimary) notices.push(`原主父「${titleOf(graph, oldPrimary)}」保留在复用父`);
  return {
    steps: [
      update(childPath, {
        parent: ctx.linkFor(parentPath),
        reuse,
      }),
    ],
    selectedPath: childPath,
    notices,
  };
}

/** 给 X 增加复用父 P；没有主父时第一个父成为主父。 */
export function planAddReuseParent(
  graph: KnowledgeGraph,
  childPath: string,
  parentPath: string,
  ctx: OperationContext
): WritePlan {
  const child = graph.get(childPath);
  const parent = graph.get(parentPath);
  if (!child) return reject("要修改的笔记不在知识区内");
  if (!parent) return reject("目标父节点不在知识区内");
  if (childPath === graph.getRootPath()) return reject("根笔记不能有父节点");
  if (childPath === parentPath) return reject("不能把笔记设为自己的父节点");
  if (graph.getPrimaryParent(childPath) === parentPath) {
    return noop([`「${parent.title}」已经是「${child.title}」的主父`], childPath);
  }
  if (graph.getReuseParents(childPath).includes(parentPath)) {
    return noop([`「${parent.title}」已经是「${child.title}」的复用父`], childPath);
  }
  if (graph.wouldCreateCycle(parentPath, childPath)) {
    return reject(`不能把「${parent.title}」加为「${child.title}」的复用父：会形成环`);
  }
  if (graph.getPrimaryParent(childPath) === null) {
    // 给未归类节点添加第一个父链接时，它成为主父
    return {
      steps: [
        update(childPath, {
          parent: ctx.linkFor(parentPath),
          reuse: removeReuseTarget(child.reuse, parentPath),
        }),
      ],
      selectedPath: childPath,
      notices: [`「${child.title}」原本没有主父，已将「${parent.title}」设为主父`],
    };
  }
  return {
    steps: [
      update(childPath, {
        reuse: [...rawLinks(child.reuse), ctx.linkFor(parentPath)],
      }),
    ],
    selectedPath: childPath,
    notices: [`已将「${parent.title}」加为「${child.title}」的复用父`],
  };
}

/** 断开 X 的主父：有有效复用父则提升第一个，否则进入未归类。 */
export function planDisconnectPrimaryParent(graph: KnowledgeGraph, childPath: string, ctx: OperationContext): WritePlan {
  const child = graph.get(childPath);
  if (!child) return reject("要断开的笔记不在知识区内");
  if (childPath === graph.getRootPath()) return reject("根笔记没有主父可断开");
  const primary = graph.getPrimaryParent(childPath);
  if (!primary) return noop(["这篇笔记没有主父"], childPath);
  const reuseTargets = graph.getReuseParents(childPath);
  if (reuseTargets.length > 0) {
    const promote = reuseTargets[0];
    const remaining = removeReuseTarget(child.reuse, promote);
    return {
      steps: [
        update(childPath, {
          parent: ctx.linkFor(promote),
          reuse: remaining,
        }),
      ],
      selectedPath: childPath,
      notices: [`已断开主父；复用父「${titleOf(graph, promote)}」提升为主父`],
    };
  }
  return {
    steps: [update(childPath, { parent: null })],
    selectedPath: childPath,
    notices: [`已断开主父；「${child.title}」进入未归类`],
  };
}

/** 断开 X 与 P 的复用父关系（移除所有指向 P 的条目）。 */
export function planDisconnectReuseParent(graph: KnowledgeGraph, childPath: string, parentPath: string): WritePlan {
  const child = graph.get(childPath);
  if (!child) return reject("要断开的笔记不在知识区内");
  if (childPath === graph.getRootPath()) return reject("根笔记不应有复用父");
  const remaining = removeReuseTarget(child.reuse, parentPath);
  if (remaining.length === child.reuse.length) {
    return noop(["没有找到这条复用父关系"], childPath);
  }
  return {
    steps: [update(childPath, { reuse: remaining })],
    selectedPath: childPath,
    notices: [`已断开与「${titleOf(graph, parentPath)}」的复用父关系`],
  };
}

/** 断开相关：在所有声明该边的笔记（双方）中移除。 */
export function planDisconnectRelated(graph: KnowledgeGraph, a: string, b: string): WritePlan {
  const nodeA = graph.get(a);
  const nodeB = graph.get(b);
  if (!nodeA || !nodeB) return reject("相关节点不在知识区内");
  if (a === b) return reject("不能与自己断开相关");
  const steps: PlanStep[] = [];
  const remainingA = removeReuseTarget(nodeA.related, b);
  if (remainingA.length !== nodeA.related.length) {
    steps.push(update(a, { related: remainingA }));
  }
  const remainingB = removeReuseTarget(nodeB.related, a);
  if (remainingB.length !== nodeB.related.length) {
    steps.push(update(b, { related: remainingB }));
  }
  if (steps.length === 0) return noop(["两边都没有声明这条相关关系"], a);
  return {
    steps,
    selectedPath: a,
    notices: [`已断开与「${nodeB.title}」的相关关系`],
  };
}

export interface DeletionPlan {
  edits: { path: string; edit: KmbFieldEdit }[];
  /** 主父是待删节点、需要提升复用父或进入未归类的节点。 */
  primaryChildren: { path: string; title: string; promotedTo: string | null }[];
  /** 仅清理复用/相关引用的节点数。 */
  referenceOnly: number;
  impactedNodeCount: number;
}

/**
 * 删除笔记前的结构协调：主父是它的子节点提升复用父或进入未归类；
 * 同时清理其它笔记里指向它的复用/相关引用，避免留下悬空链接。
 */
export function planDeletionCoordination(graph: KnowledgeGraph, path: string, ctx: OperationContext): DeletionPlan | { rejected: string } {
  if (!graph.get(path)) return { rejected: "要删除的笔记不在知识区内" };
  if (path === graph.getRootPath()) return { rejected: "根笔记不可删除" };

  const edits: { path: string; edit: KmbFieldEdit }[] = [];
  const primaryChildren: DeletionPlan["primaryChildren"] = [];
  let referenceOnly = 0;

  for (const node of graph.nodes.values()) {
    if (node.path === path) continue;
    let edit: KmbFieldEdit | null = null;
    const primary = graph.getPrimaryParent(node.path);
    const isPrimaryChild = primary === path;
    if (isPrimaryChild) {
      const reuseTargets = graph.getReuseParents(node.path).filter((target) => target !== path);
      if (reuseTargets.length > 0) {
        const promote = reuseTargets[0];
        const reuse = node.reuse
          .filter((ref) => targetOf(ref) !== path && targetOf(ref) !== promote)
          .map((ref) => ref.link);
        edit = { parent: ctx.linkFor(promote), reuse };
        primaryChildren.push({ path: node.path, title: node.title, promotedTo: promote });
      } else {
        const reuse = removeReuseTarget(node.reuse, path);
        edit = { parent: null, reuse };
        primaryChildren.push({ path: node.path, title: node.title, promotedTo: null });
      }
      // 作为主父的子节点，也可能同时声明了相关关系，一并清理
      const childRelated = removeReuseTarget(node.related, path);
      if (childRelated.length !== node.related.length) edit.related = childRelated;
    } else {
      const reuse = removeReuseTarget(node.reuse, path);
      const related = removeReuseTarget(node.related, path);
      const reuseChanged = reuse.length !== node.reuse.length;
      const relatedChanged = related.length !== node.related.length;
      if (reuseChanged || relatedChanged) {
        edit = {};
        if (reuseChanged) edit.reuse = reuse;
        if (relatedChanged) edit.related = related;
        referenceOnly += 1;
      }
    }
    if (edit) edits.push({ path: node.path, edit });
  }

  return {
    edits,
    primaryChildren,
    referenceOnly,
    impactedNodeCount: edits.length,
  };
}

/** 把修复项转成字段编辑（只修这一项）。 */
export function planRepair(graph: KnowledgeGraph, issue: Issue): WritePlan {
  const repair = issue.repair;
  if (!repair) return reject("这个项目没有可自动修复的动作");
  const node = graph.get(repair.path);
  if (!node) return reject("问题已变化，请重试");
  return planRepairAction(graph, repair);
}

export function planRepairAction(graph: KnowledgeGraph, repair: IssueRepair): WritePlan {
  const node = graph.get(repair.path);
  if (!node) return reject("问题已变化，请重试");
  switch (repair.type) {
    case "clear-root-parents":
      return {
        steps: [update(repair.path, { parent: null, reuse: null })],
        selectedPath: repair.path,
        notices: ["已清除根笔记的父字段"],
      };
    case "promote-reuse": {
      const index = repair.index ?? 0;
      const ref = node.reuse[index];
      if (!ref) return reject("问题已变化，请重试");
      const remaining = node.reuse.filter((_, i) => i !== index).map((entry) => entry.link);
      return {
        steps: [update(repair.path, { parent: ref.link, reuse: remaining })],
        selectedPath: repair.path,
        notices: ["已将复用父提升为主父"],
      };
    }
    case "remove-link": {
      const field = repair.field;
      if (!field) return reject("问题缺少字段信息");
      if (field === "kmb_parent") {
        return {
          steps: [update(repair.path, { parent: null })],
          selectedPath: repair.path,
          notices: ["已移除这条主父链接"],
        };
      }
      const list = field === "kmb_reuse" ? node.reuse : node.related;
      const index = repair.index ?? -1;
      if (index < 0 || index >= list.length) return reject("问题已变化，请重试");
      const remaining = list.filter((_, i) => i !== index).map((entry) => entry.link);
      return {
        steps: [
          update(repair.path, field === "kmb_reuse" ? { reuse: remaining } : { related: remaining }),
        ],
        selectedPath: repair.path,
        notices: ["已移除这条链接"],
      };
    }
  }
}
