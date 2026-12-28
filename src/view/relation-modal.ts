import { App, Modal, Notice } from "obsidian";

import {
  RELATION_ACTION_LABEL,
  relationActionDisabled,
  searchRelationCandidates,
  type RelationAction,
  type RelationCandidate,
} from "../core/relation";
import { sanitizeNoteTitle } from "../core/links";
import type KMindBrainPlugin from "../main";

const ACTIONS: RelationAction[] = ["child", "sibling"];

type RelationListItem =
  | { kind: "existing"; candidate: RelationCandidate }
  | { kind: "new"; title: string };

/**
 * F04 的标题输入浮层：一个动作（分解（子）/ 同级）+ 一个标题搜索。
 * 这里只做选择与输入；真正的单父校验和写入由插件（core/relation.ts）负责。
 */
export class KmbRelationModal extends Modal {
  private readonly plugin: KMindBrainPlugin;
  private readonly centerPath: string;
  private action: RelationAction = "child";
  private query = "";
  private items: RelationListItem[] = [];
  private selectedIndex = 0;
  private error = "";
  private busy = false;
  private closed = false;
  private composing = false;

  private inputEl!: HTMLInputElement;
  private resultsEl!: HTMLElement;
  private errorEl!: HTMLElement;
  private countEl!: HTMLElement;
  private actionButtons: HTMLButtonElement[] = [];

  constructor(app: App, plugin: KMindBrainPlugin, centerPath: string) {
    super(app);
    this.plugin = plugin;
    this.centerPath = centerPath;
  }

  override onOpen(): void {
    this.modalEl.style.width = "min(560px, 92vw)";
    this.titleEl.textContent = "新建 / 关联笔记";
    this.contentEl.empty();
    this.contentEl.addClass("kmb-relation-modal");

    const center = this.plugin.graph.get(this.centerPath);
    const centerInfo = this.contentEl.createDiv({ cls: "kmb-relation-center" });
    const issueCount = this.plugin.graph.getIssuesFor(this.centerPath).length;
    centerInfo.textContent = `当前中心：${center?.title ?? this.centerPath}${
      issueCount > 0 ? ` · 有 ${issueCount} 个结构问题` : ""
    }`;

    const actionRow = this.contentEl.createDiv({ cls: "kmb-relation-actions" });
    for (const action of ACTIONS) {
      const button = actionRow.createEl("button", {
        cls: "kmb-relation-action",
        text: RELATION_ACTION_LABEL[action],
      });
      button.type = "button";
      button.dataset.action = action;
      button.addEventListener("click", () => {
        if (button.disabled) return;
        this.action = action;
        this.selectedIndex = 0;
        this.error = "";
        this.update();
        this.inputEl.focus();
      });
      this.actionButtons.push(button);
    }

    this.inputEl = this.contentEl.createEl("input", {
      cls: "kmb-relation-input",
      type: "text",
      placeholder: "输入标题或别名，Enter 执行当前动作",
    });
    this.inputEl.autocomplete = "off";
    this.inputEl.spellcheck = false;
    this.inputEl.setAttribute("aria-label", "搜索笔记标题或别名，或输入新标题");
    this.inputEl.setAttribute("role", "combobox");
    this.inputEl.setAttribute("aria-autocomplete", "list");
    this.inputEl.setAttribute("aria-expanded", "true");
    this.inputEl.setAttribute("aria-controls", "kmb-relation-results");
    this.inputEl.addEventListener("compositionstart", () => {
      this.composing = true;
    });
    this.inputEl.addEventListener("compositionend", () => {
      this.composing = false;
      this.onQueryChanged();
    });
    this.inputEl.addEventListener("input", () => {
      if (this.composing) return;
      this.onQueryChanged();
    });
    this.inputEl.addEventListener("keydown", (event) => this.onInputKeydown(event as KeyboardEvent));

    this.errorEl = this.contentEl.createDiv({ cls: "kmb-relation-error" });
    this.errorEl.hidden = true;
    this.errorEl.setAttribute("role", "alert");
    this.errorEl.setAttribute("aria-live", "assertive");

    this.countEl = this.contentEl.createDiv({ cls: "kmb-relation-count" });
    this.countEl.setAttribute("aria-live", "polite");
    this.resultsEl = this.contentEl.createDiv({ cls: "kmb-relation-results" });
    this.resultsEl.id = "kmb-relation-results";
    this.resultsEl.setAttribute("role", "listbox");
    this.resultsEl.setAttribute("aria-label", "搜索结果");

    this.contentEl.createDiv({
      cls: "kmb-relation-foot",
      text: "↑↓ 选择 · Enter 执行 · Esc 关闭 · F1 打开",
    });

    this.update();
    window.setTimeout(() => {
      this.inputEl.focus();
    }, 0);
  }

  override onClose(): void {
    this.closed = true;
    this.contentEl.empty();
    this.contentEl.removeClass("kmb-relation-modal");
    this.actionButtons = [];
    this.items = [];
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    if (!busy) return;
    if (this.inputEl) this.inputEl.disabled = true;
    for (const button of this.actionButtons) button.disabled = true;
    for (const row of Array.from(this.resultsEl.querySelectorAll<HTMLButtonElement>("button"))) {
      row.disabled = true;
    }
    this.countEl.textContent = "写入中…";
    this.errorEl.hidden = true;
  }

  private onQueryChanged(): void {
    this.query = this.inputEl.value;
    this.selectedIndex = 0;
    this.error = "";
    this.update();
  }

  private onInputKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      this.moveSelection(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      this.moveSelection(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      this.executeIndex(this.selectedIndex);
    } else if (event.key === "Escape") {
      event.preventDefault();
      this.close();
    }
  }

  private moveSelection(delta: number): void {
    if (this.items.length === 0) return;
    const count = this.items.length;
    this.selectedIndex = (this.selectedIndex + delta + count) % count;
    this.renderResults();
  }

  private syncActionButtons(): void {
    const graph = this.plugin.graph;
    for (const button of this.actionButtons) {
      const action = button.dataset.action as RelationAction;
      const active = action === this.action;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
      const disabled = relationActionDisabled(graph, this.centerPath, action);
      button.disabled = disabled !== null;
      button.title = disabled ?? "";
    }
  }

  private update(): void {
    const graph = this.plugin.graph;
    // 当前动作因为中心状态变化不可用时退回到分解（子）。
    if (
      relationActionDisabled(graph, this.centerPath, this.action) &&
      this.action !== "child"
    ) {
      this.action = "child";
    }
    this.query = this.inputEl.value;
    this.syncActionButtons();

    const disabled = relationActionDisabled(graph, this.centerPath, this.action);
    const query = this.query.trim();
    this.items = [];
    let totalMatches = 0;

    if (query.length > 0 && disabled === null) {
      const search = searchRelationCandidates(
        graph,
        this.centerPath,
        this.action,
        query,
        50
      );
      totalMatches = search.totalMatches;
      for (const candidate of search.candidates) {
        this.items.push({ kind: "existing", candidate });
      }
      this.items.push({ kind: "new", title: sanitizeNoteTitle(query) });
    }

    if (this.selectedIndex >= this.items.length) this.selectedIndex = this.items.length - 1;
    if (this.selectedIndex < 0) this.selectedIndex = 0;

    this.errorEl.hidden = this.error.length === 0;
    this.errorEl.textContent = this.error;
    this.countEl.textContent =
      query.length === 0
        ? ""
        : disabled ?? (totalMatches > 50 ? `共 ${totalMatches} 条匹配，只显示前 50 条` : "");
    this.renderResults(query);
  }

  private badgeFor(item: RelationListItem): { text: string; rejected: boolean; noop: boolean } {
    if (item.kind === "new") return { text: "新建", rejected: false, noop: false };
    const { candidate } = item;
    const graph = this.plugin.graph;
    const decision = candidate.decision;
    if (candidate.path === this.centerPath) {
      return { text: "当前中心", rejected: decision.kind === "reject", noop: false };
    }
    if (decision.kind === "reject") {
      if (decision.message.includes("已有父节点")) {
        return { text: "已有父节点", rejected: true, noop: false };
      }
      if (candidate.path === graph.rootPath) {
        return { text: "根笔记", rejected: true, noop: false };
      }
      return { text: "不可用", rejected: true, noop: false };
    }
    if (decision.kind === "noop") {
      return { text: "已是当前关系", rejected: false, noop: true };
    }
    if (decision.kind === "ok" && decision.message) {
      return { text: "将替换旧父链", rejected: false, noop: false };
    }
    if (candidate.path === graph.rootPath) {
      return { text: "根笔记", rejected: false, noop: false };
    }
    if (candidate.parentPath !== null) {
      return { text: "已有父节点", rejected: false, noop: false };
    }
    return { text: "未归类", rejected: false, noop: false };
  }

  private renderResults(query = this.query.trim()): void {
    this.resultsEl.empty();

    if (query.length === 0) {
      this.inputEl.removeAttribute("aria-activedescendant");
      this.resultsEl.createDiv({
        cls: "kmb-relation-hint",
        text: "输入标题或别名搜索已有笔记；没有匹配时按 Enter 新建空笔记。",
      });
      return;
    }
    if (this.items.length === 0) {
      this.inputEl.removeAttribute("aria-activedescendant");
      this.resultsEl.createDiv({
        cls: "kmb-relation-hint",
        text: relationActionDisabled(this.plugin.graph, this.centerPath, this.action) ?? "没有可用操作。",
      });
      return;
    }

    this.inputEl.setAttribute(
      "aria-activedescendant",
      `kmb-relation-option-${this.selectedIndex}`
    );

    for (const [index, item] of this.items.entries()) {
      const selected = index === this.selectedIndex;
      const badge = this.badgeFor(item);
      const row = this.resultsEl.createEl("button", {
        cls: `kmb-relation-row${selected ? " is-selected" : ""}${
          badge.rejected ? " is-rejected" : ""
        }${badge.noop ? " is-noop" : ""}`,
      });
      row.type = "button";
      row.id = `kmb-relation-option-${index}`;
      row.setAttribute("role", "option");
      row.dataset.index = String(index);
      row.setAttribute("aria-selected", String(selected));
      row.setAttribute("aria-disabled", String(badge.rejected));

      const main = document.createElement("div");
      main.className = "kmb-relation-row-main";
      const title = document.createElement("div");
      title.className = "kmb-relation-row-title";
      title.textContent =
        item.kind === "new" ? `新建「${item.title}」` : item.candidate.title;
      const sub = document.createElement("div");
      sub.className = "kmb-relation-row-sub";
      sub.textContent =
        item.kind === "new"
          ? "空笔记 · 知识区根目录"
          : item.candidate.aliases.length > 0
            ? `${item.candidate.path} · 别名：${item.candidate.aliases.join(" / ")}`
            : item.candidate.path;
      main.append(title, sub);
      const badgeEl = document.createElement("span");
      badgeEl.className = "kmb-relation-badge";
      badgeEl.textContent = badge.text;
      row.append(main, badgeEl);
      row.addEventListener("click", () => this.executeIndex(index));
      if (selected) {
        window.requestAnimationFrame(() => {
          row.scrollIntoView({ block: "nearest" });
        });
      }
    }
  }

  private executeIndex(index: number): void {
    if (this.busy) return;
    const item = this.items[index];
    if (!item) return;
    const existingPath = item.kind === "existing" ? item.candidate.path : null;
    this.error = "";
    this.setBusy(true);
    void this.plugin
      .executeRelationAction(this.centerPath, this.action, this.query, existingPath)
      .then((result) => {
        if (this.closed) {
          if (result.message) new Notice(result.message, result.close ? 2600 : 4000);
          return;
        }
        if (result.close) {
          this.close();
          new Notice(result.message, 2600);
          return;
        }
        this.error = result.message;
        this.selectedIndex = Math.max(0, Math.min(this.selectedIndex, this.items.length - 1));
        this.update();
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (this.closed) {
          new Notice(message, 4000);
          return;
        }
        this.error = message;
        this.update();
      })
      .finally(() => {
        this.busy = false;
        if (this.closed) return;
        if (this.inputEl) this.inputEl.disabled = false;
        this.update();
        if (this.inputEl && this.inputEl.isConnected) this.inputEl.focus();
      });
  }
}
