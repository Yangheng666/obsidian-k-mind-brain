import { App, Modal } from "obsidian";

import { normalizeHexColor, textColorForBackground } from "../core/color";
import type KMindBrainPlugin from "../main";

const DEFAULT_PREVIEW_COLOR = "#2F6FDE";

const COLOR_PRESETS = [
  "#2F6FDE",
  "#808080",
  "#ECF0F1",
  "#6A9955",
  "#519ABA",
  "#5AC3C3",
  "#B180D7",
  "#FFC732",
  "#FF8C00",
  "#C83C1E",
  "#9F650F",
];

/** 手动节点颜色选择：预设色板 + 自定义颜色 + 恢复默认；不涉及 kq 语义。 */
export class KmbColorModal extends Modal {
  private selected: string | null;
  private inputEl: HTMLInputElement | null = null;
  private previewEl: HTMLElement | null = null;
  private hexEl: HTMLElement | null = null;
  private swatches: HTMLButtonElement[] = [];
  private applying = false;

  constructor(
    app: App,
    private readonly plugin: KMindBrainPlugin,
    private readonly path: string
  ) {
    super(app);
    this.selected = plugin.graph.get(path)?.color ?? null;
  }

  override onOpen(): void {
    const title = this.plugin.graph.get(this.path)?.title ?? this.path;
    this.titleEl.textContent = "节点颜色";
    this.contentEl.empty();
    this.contentEl.addClass("kmb-color-modal");
    this.contentEl.createEl("p", {
      cls: "kmb-color-subject",
      text: `节点「${title}」`,
    });

    const previewRow = this.contentEl.createDiv({ cls: "kmb-color-preview-row" });
    const preview = previewRow.createDiv({ cls: "kmb-color-preview" });
    preview.textContent = title;
    this.previewEl = preview;

    const grid = this.contentEl.createDiv({ cls: "kmb-color-grid" });
    for (const color of COLOR_PRESETS) {
      const swatch = grid.createEl("button", {
        cls: "kmb-color-swatch",
        attr: { type: "button", "aria-label": color, title: color },
      });
      swatch.style.backgroundColor = color;
      swatch.dataset.color = color;
      swatch.addEventListener("click", () => {
        this.selected = color;
        if (this.inputEl) this.inputEl.value = color.toLowerCase();
        this.updateSelection();
      });
      this.swatches.push(swatch);
    }

    const customRow = this.contentEl.createDiv({ cls: "kmb-color-custom" });
    customRow.createSpan({ text: "自定义颜色" });
    const input = document.createElement("input");
    input.type = "color";
    input.className = "kmb-color-input";
    input.value = (this.selected ?? DEFAULT_PREVIEW_COLOR).toLowerCase();
    input.addEventListener("input", () => {
      this.selected = normalizeHexColor(input.value) ?? this.selected;
      this.updateSelection();
    });
    customRow.append(input);
    this.inputEl = input;
    const hex = customRow.createSpan({ cls: "kmb-color-hex" });
    this.hexEl = hex;

    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
    const reset = buttons.createEl("button", { text: "恢复默认", attr: { type: "button" } });
    reset.addEventListener("click", () => void this.applyColor(null));
    const cancel = buttons.createEl("button", { text: "取消", attr: { type: "button" } });
    cancel.addEventListener("click", () => this.close());
    const apply = buttons.createEl("button", {
      cls: "mod-cta",
      text: "应用",
      attr: { type: "button" },
    });
    apply.addEventListener("click", () => void this.applyColor(this.selected));

    this.updateSelection();
  }

  private updateSelection(): void {
    const color = this.selected;
    for (const swatch of this.swatches) {
      swatch.classList.toggle(
        "is-selected",
        !!color && swatch.dataset.color?.toUpperCase() === color.toUpperCase()
      );
    }
    const previewColor = color ?? DEFAULT_PREVIEW_COLOR;
    if (this.previewEl) {
      this.previewEl.style.backgroundColor = previewColor;
      this.previewEl.style.color = textColorForBackground(previewColor);
    }
    if (this.hexEl) this.hexEl.textContent = color ?? "默认";
  }

  private async applyColor(color: string | null): Promise<void> {
    if (this.applying) return;
    this.applying = true;
    try {
      const ok = await this.plugin.setNodeColor(this.path, color);
      if (ok) this.close();
    } finally {
      this.applying = false;
    }
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
