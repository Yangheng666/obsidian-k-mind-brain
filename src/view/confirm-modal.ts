import { App, Modal } from "obsidian";

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  details?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
}

class KmbConfirmModal extends Modal {
  private readonly options: ConfirmDialogOptions;
  private readonly resolve: (confirmed: boolean) => void;
  private settled = false;

  constructor(app: App, options: ConfirmDialogOptions, resolve: (confirmed: boolean) => void) {
    super(app);
    this.options = options;
    this.resolve = resolve;
  }

  override onOpen(): void {
    this.titleEl.textContent = this.options.title;
    this.contentEl.empty();
    this.contentEl.createEl("p", { text: this.options.message });
    if (this.options.details && this.options.details.length > 0) {
      const list = this.contentEl.createEl("ul", { cls: "kmb-confirm-details" });
      for (const detail of this.options.details) list.createEl("li", { text: detail });
    }
    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
    const cancel = buttons.createEl("button", { text: this.options.cancelLabel ?? "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.finish(false));
    const confirm = buttons.createEl("button", {
      cls: "mod-warning",
      text: this.options.confirmLabel ?? "确认",
    });
    confirm.type = "button";
    confirm.addEventListener("click", () => this.finish(true));
    confirm.focus();
  }

  private finish(confirmed: boolean): void {
    if (this.settled) return;
    this.settled = true;
    this.resolve(confirmed);
    this.close();
  }

  override onClose(): void {
    if (!this.settled) {
      this.settled = true;
      this.resolve(false);
    }
    this.contentEl.empty();
  }
}

/** 弹出一个确认框；取消 / Esc / 关闭窗口都返回 false。 */
export function confirmDialog(app: App, options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    new KmbConfirmModal(app, options, resolve).open();
  });
}
