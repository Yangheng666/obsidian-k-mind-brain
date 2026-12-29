export type NoteOpenMode = "reuse" | "new-tab" | "split-right" | "split-down";

export interface NoteOpenModifiers {
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export type NodeClickAction = "select" | NoteOpenMode;

/** 主编辑区最近使用标签页的类型；none 表示主区还没有任何标签页。 */
export type MainLeafKind = "markdown" | "empty" | "other" | "none";

export type NoteOpenTarget =
  | "focus-existing"
  | "reuse-main"
  | "new-tab"
  | "split-right"
  | "split-down";

export interface NoteOpenContext {
  /** 被点击的笔记是否已经在某个标签页中打开。 */
  hasOpenLeaf: boolean;
  /** 主编辑区最近使用标签页的类型；侧栏视图不计入。 */
  mainLeafKind: MainLeafKind;
  /** 最近使用标签页是否被固定；固定标签页不能被复用替换。 */
  mainLeafPinned: boolean;
}

/**
 * 节点主键点击的手势：
 * - Shift+单击：多选（不含 Ctrl/Cmd/Alt，避免与打开手势冲突）
 * - Ctrl/Cmd+单击：新标签页
 * - Ctrl/Cmd+Alt/Option+单击：右侧分屏
 * - 其余：默认打开
 */
export function resolveNodeClickAction(modifiers: NoteOpenModifiers): NodeClickAction {
  const primary = modifiers.ctrlKey || modifiers.metaKey;
  if (modifiers.shiftKey && !primary && !modifiers.altKey) return "select";
  if (primary && modifiers.altKey) return "split-right";
  if (primary) return "new-tab";
  return "reuse";
}

/** 托盘、搜索结果等不支持多选的入口：Shift 不改变打开方式。 */
export function resolveNoteOpenMode(modifiers: NoteOpenModifiers): NoteOpenMode {
  const action = resolveNodeClickAction(modifiers);
  return action === "select" ? "reuse" : action;
}

/** 根据打开方式与当前工作区状态，决定最终要使用哪个标签页。 */
export function resolveNoteOpenTarget(mode: NoteOpenMode, context: NoteOpenContext): NoteOpenTarget {
  if (mode === "reuse") {
    if (context.hasOpenLeaf) return "focus-existing";
    const reusableMain =
      (context.mainLeafKind === "markdown" || context.mainLeafKind === "empty") &&
      !context.mainLeafPinned;
    return reusableMain ? "reuse-main" : "new-tab";
  }
  if (mode === "new-tab") return "new-tab";
  // 主区没有任何标签页时无法确定分屏位置，退回到主区新标签页。
  if (context.mainLeafKind === "none") return "new-tab";
  return mode;
}
