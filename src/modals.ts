import { App, Modal } from "obsidian";

export interface ConfirmModalOptions {
  title: string;
  lines: string[];
  confirmText: string;
  cancelText?: string;
  warning?: boolean;
  onConfirm: () => void | Promise<void>;
}

/** 只用于破坏性 / 容易误解的操作：写清影响面，再让用户确认。 */
export class ConfirmModal extends Modal {
  private options: ConfirmModalOptions;
  private busy = false;

  constructor(app: App, options: ConfirmModalOptions) {
    super(app);
    this.options = options;
  }

  override onOpen(): void {
    const { contentEl, titleEl } = this;
    titleEl.setText(this.options.title);
    contentEl.addClass("kmb-modal");
    const body = contentEl.createDiv({ cls: "kmb-modal-lines" });
    for (const line of this.options.lines) {
      body.createDiv({ cls: "kmb-modal-line", text: line });
    }
    const row = contentEl.createDiv({ cls: "kmb-modal-buttons" });
    const cancel = row.createEl("button", { text: this.options.cancelText ?? "取消" });
    cancel.addEventListener("click", () => this.close());
    const confirm = row.createEl("button", {
      text: this.options.confirmText,
      cls: this.options.warning ? "mod-warning" : "mod-cta",
    });
    confirm.addEventListener("click", () => {
      if (this.busy) return;
      this.busy = true;
      confirm.disabled = true;
      void Promise.resolve(this.options.onConfirm())
        .catch((error) => {
          console.error("[K-Mind-Brain] confirm action failed", error);
        })
        .finally(() => {
          this.close();
        });
    });
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}

export interface RenameFallbackModalOptions {
  initialName: string;
  onSubmit: (newName: string) => void | Promise<void>;
}

/** 仅在原生重命名提示不可用时兜底。 */
export class RenameFallbackModal extends Modal {
  private options: RenameFallbackModalOptions;

  constructor(app: App, options: RenameFallbackModalOptions) {
    super(app);
    this.options = options;
  }

  override onOpen(): void {
    const { contentEl, titleEl } = this;
    titleEl.setText("重命名笔记");
    const input = contentEl.createEl("input", {
      cls: "kmb-modal-input",
      type: "text",
      value: this.options.initialName,
    });
    const row = contentEl.createDiv({ cls: "kmb-modal-buttons" });
    const cancel = row.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());
    const save = row.createEl("button", { text: "重命名", cls: "mod-cta" });
    const submit = (): void => {
      const value = input.value.trim();
      if (value.length === 0) return;
      this.close();
      void Promise.resolve(this.options.onSubmit(value)).catch((error) => {
        console.error("[K-Mind-Brain] rename failed", error);
      });
    };
    save.addEventListener("click", submit);
    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        submit();
      } else if (event.key === "Escape") {
        event.preventDefault();
        this.close();
      }
    });
    window.setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}

const SHORTCUTS: { key: string; description: string }[] = [
  { key: "F1", description: "打开新建 / 关联浮层（K-Mind-Brain 视图可见时）" },
  { key: "方向键", description: "按屏幕方位移动选中" },
  { key: "Enter", description: "打开选中的笔记" },
  { key: "Ctrl / Cmd + 单击", description: "只选中，不打开笔记" },
  { key: "单击", description: "打开笔记并选中" },
  { key: "双击", description: "把节点设为中心" },
  { key: "F", description: "把选中的笔记设为中心" },
  { key: "F2", description: "重命名选中的笔记（走 Obsidian 重命名）" },
  { key: "Delete", description: "删除选中的笔记（确认后移入回收站）" },
  { key: "Space", description: "在全局视图折叠 / 展开选中节点" },
  { key: "Esc", description: "关闭浮层 / 清空搜索 / 取消选中" },
  { key: "/", description: "聚焦搜索框" },
  { key: "?", description: "打开这份快捷键帮助" },
];

export class HelpModal extends Modal {
  override onOpen(): void {
    const { contentEl, titleEl } = this;
    titleEl.setText("K-Mind-Brain 快捷键");
    contentEl.addClass("kmb-modal");
    const list = contentEl.createDiv({ cls: "kmb-help-list" });
    for (const item of SHORTCUTS) {
      const row = list.createDiv({ cls: "kmb-help-row" });
      row.createEl("kbd", { text: item.key });
      row.createSpan({ text: item.description });
    }
    contentEl.createDiv({
      cls: "kmb-help-footnote",
      text: "输入框里的方向键与 Enter 用于选择候选；输入法组合输入期间不会误触发。",
    });
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
