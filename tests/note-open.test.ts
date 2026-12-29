import { describe, expect, it } from "vitest";

import {
  resolveNodeClickAction,
  resolveNoteOpenMode,
  resolveNoteOpenTarget,
  type NoteOpenContext,
  type NoteOpenModifiers,
} from "../src/core/note-open";

const plain: NoteOpenModifiers = {
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
};

function withModifiers(patch: Partial<NoteOpenModifiers>): NoteOpenModifiers {
  return { ...plain, ...patch };
}

function context(patch: Partial<NoteOpenContext>): NoteOpenContext {
  return {
    hasOpenLeaf: false,
    mainLeafKind: "markdown",
    mainLeafPinned: false,
    ...patch,
  };
}

describe("笔记打开手势", () => {
  it("普通单击保持默认打开；托盘等入口的 Shift 不改成多选", () => {
    expect(resolveNodeClickAction(plain)).toBe("reuse");
    expect(resolveNodeClickAction(withModifiers({ altKey: true }))).toBe("reuse");
    expect(resolveNoteOpenMode(withModifiers({ shiftKey: true }))).toBe("reuse");
  });

  it("只有单独 Shift+单击才是多选；带 Alt 不触发多选", () => {
    expect(resolveNodeClickAction(withModifiers({ shiftKey: true }))).toBe("select");
    expect(resolveNodeClickAction(withModifiers({ shiftKey: true, altKey: true }))).toBe("reuse");
  });

  it("Ctrl/Cmd+单击新标签页，Ctrl/Cmd+Alt 右侧分屏", () => {
    expect(resolveNodeClickAction(withModifiers({ ctrlKey: true }))).toBe("new-tab");
    expect(resolveNodeClickAction(withModifiers({ metaKey: true }))).toBe("new-tab");
    expect(resolveNodeClickAction(withModifiers({ ctrlKey: true, altKey: true }))).toBe(
      "split-right"
    );
    expect(resolveNodeClickAction(withModifiers({ metaKey: true, altKey: true }))).toBe(
      "split-right"
    );
  });

  it("Ctrl/Cmd+Shift 不误判为多选", () => {
    expect(resolveNodeClickAction(withModifiers({ ctrlKey: true, shiftKey: true }))).toBe(
      "new-tab"
    );
    expect(resolveNoteOpenMode(withModifiers({ metaKey: true, altKey: true }))).toBe(
      "split-right"
    );
  });
});

describe("笔记打开目标选择", () => {
  it("默认打开：已在标签页中的笔记直接定位，不占其他标签页", () => {
    expect(resolveNoteOpenTarget("reuse", context({ hasOpenLeaf: true }))).toBe(
      "focus-existing"
    );
    expect(
      resolveNoteOpenTarget("reuse", context({ hasOpenLeaf: true, mainLeafKind: "other" }))
    ).toBe("focus-existing");
  });

  it("默认打开：未打开时只复用最近主区的笔记或空标签页", () => {
    expect(resolveNoteOpenTarget("reuse", context({}))).toBe("reuse-main");
    expect(resolveNoteOpenTarget("reuse", context({ mainLeafKind: "empty" }))).toBe(
      "reuse-main"
    );
    expect(resolveNoteOpenTarget("reuse", context({ mainLeafKind: "other" }))).toBe(
      "new-tab"
    );
    expect(resolveNoteOpenTarget("reuse", context({ mainLeafKind: "none" }))).toBe(
      "new-tab"
    );
    expect(resolveNoteOpenTarget("reuse", context({ mainLeafPinned: true }))).toBe(
      "new-tab"
    );
  });

  it("新标签页与分屏始终新建，即使笔记已打开", () => {
    expect(resolveNoteOpenTarget("new-tab", context({ hasOpenLeaf: true }))).toBe("new-tab");
    expect(resolveNoteOpenTarget("split-right", context({ hasOpenLeaf: true }))).toBe(
      "split-right"
    );
    expect(resolveNoteOpenTarget("split-down", context({ hasOpenLeaf: true }))).toBe(
      "split-down"
    );
  });

  it("分屏以主区最近的标签页为基准；主区没有任何标签页时退回新标签页", () => {
    expect(resolveNoteOpenTarget("split-right", context({ mainLeafKind: "other" }))).toBe(
      "split-right"
    );
    expect(resolveNoteOpenTarget("split-down", context({ mainLeafKind: "empty" }))).toBe(
      "split-down"
    );
    expect(resolveNoteOpenTarget("split-right", context({ mainLeafKind: "none" }))).toBe(
      "new-tab"
    );
    expect(resolveNoteOpenTarget("split-down", context({ mainLeafKind: "none" }))).toBe(
      "new-tab"
    );
  });
});
