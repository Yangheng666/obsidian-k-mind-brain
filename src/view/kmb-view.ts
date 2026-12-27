import { ItemView, Menu, type WorkspaceLeaf } from "obsidian";

import { KMB_ICON, KMB_VIEW_TYPE } from "../constants";
import {
  buildFocusModel,
  buildGlobalTree,
  layoutGlobalTree,
  pickNearestInDirection,
  type Direction,
  type DirectionalItem,
  type GlobalLayoutModel,
  type GlobalLayoutNode,
} from "../core/layout";
import { sanitizeNoteTitle } from "../core/links";
import {
  planAddReuseParent,
  planDisconnectPrimaryParent,
  planDisconnectRelated,
  planDisconnectReuseParent,
  planSetPrimaryParent,
  type RelationAction,
} from "../core/operations";
import type KMindBrainPlugin from "../main";
import { branchToneIndex, primaryLineage } from "../core/visual";
import type { TargetPickerOptions } from "../types";

const ACTION_LABEL: Record<RelationAction, string> = {
  child: "分解（子）",
  parent: "总结（父）",
  related: "联系（相关）",
  sibling: "同级",
};

const ACTION_LIST: RelationAction[] = ["child", "parent", "related", "sibling"];

type ActionSuggestion =
  | { kind: "existing"; path: string; title: string; subtitle: string }
  | { kind: "new"; title: string };

interface NodeButtonOptions {
  title?: string;
  badge?: string;
  tooltip?: string;
  external?: boolean;
  native?: boolean;
  isCenter?: boolean;
  draggable?: boolean;
}

interface ZoneItem {
  path: string;
  badge?: string;
  tooltip?: string;
  external?: boolean;
  native?: boolean;
  unresolved?: boolean;
  raw?: string;
}

interface PickerState {
  options: TargetPickerOptions;
  query: string;
  highlight: number;
  filtered: TargetPickerOptions["candidates"];
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class KMBView extends ItemView {
  plugin: KMindBrainPlugin;

  private rootEl!: HTMLElement;
  private bannerEl!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchResultsEl!: HTMLElement;
  private actionInput!: HTMLInputElement;
  private actionSuggestionsEl!: HTMLElement;
  private actionHintEl!: HTMLElement;
  private actionButtons: HTMLButtonElement[] = [];
  private modeButtons: HTMLButtonElement[] = [];
  private problemsBtn!: HTMLButtonElement;
  private bodyEl!: HTMLElement;
  private trayEl!: HTMLElement;
  private problemsPanelEl!: HTMLElement;
  private pickerEl!: HTMLElement;
  private pickerTitleEl!: HTMLElement;
  private pickerInputEl!: HTMLInputElement;
  private pickerListEl!: HTMLElement;

  private refreshScheduled = false;
  private refreshFrame: number | null = null;

  private searchQuery = "";
  private searchHighlight = 0;
  private searchResults: { path: string; title: string; matched: string }[] = [];

  private actionQuery = "";
  private actionType: RelationAction = "child";
  private actionSuggestions: ActionSuggestion[] = [];
  private actionHighlight = 0;
  private actionChoice: ActionSuggestion | null = null;

  private expandedAreas = new Set<string>();
  private draggingPath: string | null = null;

  private addButton!: HTMLButtonElement;
  private createPanelEl!: HTMLElement;
  private createPanelOpen = false;
  private lineageEl!: HTMLElement;
  private focusStageEl: HTMLElement | null = null;
  private focusSvgEl: SVGSVGElement | null = null;
  private focusCenterPath = "";
  private focusResizeObserver: ResizeObserver | null = null;
  private focusEdgesFrame: number | null = null;
  private globalResizeObserver: ResizeObserver | null = null;
  private globalScrollFrame: number | null = null;

  private picker: PickerState | null = null;

  private trayDisplayLimit = 200;
  private lastLayout: GlobalLayoutModel | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: KMindBrainPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  override getViewType(): string {
    return KMB_VIEW_TYPE;
  }

  override getDisplayText(): string {
    return "K-Mind-Brain";
  }

  override getIcon(): string {
    return KMB_ICON;
  }

  override async onOpen(): Promise<void> {
    this.contentEl.classList.add("kmb-host");
    this.contentEl.replaceChildren();
    this.buildShell();
    this.render();
  }

  override async onClose(): Promise<void> {
    if (this.refreshFrame !== null) window.cancelAnimationFrame(this.refreshFrame);
    this.refreshFrame = null;
    this.refreshScheduled = false;
    this.closeCreatePanel();
    this.disposeFocusEdges();
    this.disposeGlobalResize();
    this.contentEl.replaceChildren();
  }

  // ── 外壳 ──────────────────────────────────────────────────────────────────

  private buildShell(): void {
    this.rootEl = el("div", "kmb-view");
    this.rootEl.tabIndex = 0;
    this.rootEl.setAttribute("role", "application");
    this.rootEl.setAttribute("aria-label", "K-Mind-Brain 知识区视图");
    this.contentEl.append(this.rootEl);

    // 顶部：搜索 + 模式切换 + 问题 / 帮助
    const header = el("div", "kmb-header");
    const searchBox = el("div", "kmb-search-box");
    this.searchInput = el("input", "kmb-input kmb-search-input");
    this.searchInput.type = "search";
    this.searchInput.placeholder = "搜索标题或别名…（/）";
    this.searchInput.autocomplete = "off";
    this.searchInput.spellcheck = false;
    this.searchResultsEl = el("div", "kmb-search-results");
    this.searchResultsEl.hidden = true;
    searchBox.append(this.searchInput, this.searchResultsEl);

    const headerActions = el("div", "kmb-header-actions");
    const modeGroup = el("div", "kmb-seg");
    for (const [mode, label] of [
      ["focus", "聚焦"],
      ["global", "全局"],
    ] as const) {
      const button = el("button", "kmb-tool-btn", label);
      button.type = "button";
      button.dataset.mode = mode;
      button.addEventListener("click", () => this.plugin.switchMode(mode));
      this.modeButtons.push(button);
      modeGroup.append(button);
    }
    this.problemsBtn = el("button", "kmb-tool-btn kmb-problems-btn", "问题 0");
    this.problemsBtn.type = "button";
    this.problemsBtn.title = "问题列表 / 修复入口";
    this.problemsBtn.addEventListener("click", () => {
      this.plugin.setProblemsOpen(!this.plugin.data.ui.problemsOpen);
    });
    const helpBtn = el("button", "kmb-tool-btn", "?");
    helpBtn.type = "button";
    helpBtn.title = "快捷键帮助";
    helpBtn.addEventListener("click", () => this.plugin.showHelp());
    this.addButton = el("button", "kmb-tool-btn kmb-add-btn", "＋");
    this.addButton.type = "button";
    this.addButton.title = "新建 / 关联（F1）";
    this.addButton.setAttribute("aria-label", "新建 / 关联");
    this.addButton.addEventListener("click", () => this.toggleCreatePanel());
    headerActions.append(modeGroup, this.addButton, this.problemsBtn, helpBtn);
    header.append(searchBox, headerActions);

    // 状态横幅（知识区 / 根笔记缺失、加载中等）
    this.bannerEl = el("div", "kmb-banner");
    this.bannerEl.hidden = true;
    this.rootEl.append(this.bannerEl);

    // 标题输入 + 关系动作：收进右上角 ＋ / F1 的浮层
    const actionBar = el("div", "kmb-actionbar");
    this.actionInput = el("input", "kmb-input kmb-action-input");
    this.actionInput.type = "text";
    this.actionInput.placeholder = "输入标题… Enter 执行当前动作";
    this.actionInput.autocomplete = "off";
    this.actionInput.spellcheck = false;
    const buttonsEl = el("div", "kmb-action-buttons");
    for (const action of ACTION_LIST) {
      const button = el("button", "kmb-tool-btn", ACTION_LABEL[action]);
      button.type = "button";
      button.dataset.action = action;
      button.addEventListener("click", () => {
        this.actionType = action;
        void this.performAction(action);
      });
      this.actionButtons.push(button);
      buttonsEl.append(button);
    }
    this.actionSuggestionsEl = el("div", "kmb-suggestions");
    this.actionSuggestionsEl.hidden = true;
    this.actionHintEl = el("div", "kmb-action-hint", "");
    actionBar.append(this.actionInput, this.actionSuggestionsEl, buttonsEl, this.actionHintEl);

    this.createPanelEl = el("div", "kmb-create-panel");
    this.createPanelEl.hidden = true;
    const panelHead = el("div", "kmb-create-head");
    const panelTitle = el("span", "kmb-create-head-title");
    panelTitle.append(el("span", "kmb-create-title", "新建 / 关联"), el("span", "kmb-create-f1", "F1"));
    panelHead.append(panelTitle);
    const panelClose = el("button", "kmb-create-close", "×");
    panelClose.type = "button";
    panelClose.title = "关闭（Esc）";
    panelClose.addEventListener("click", () => this.closeCreatePanel());
    panelHead.append(panelClose);
    this.createPanelEl.append(panelHead, actionBar);

    const top = el("div", "kmb-top");
    top.append(header, this.createPanelEl);
    this.rootEl.insertBefore(top, this.bannerEl);

    this.lineageEl = el("div", "kmb-lineage");
    this.lineageEl.hidden = true;
    this.rootEl.insertBefore(this.lineageEl, this.bannerEl);

    // 问题列表
    this.problemsPanelEl = el("div", "kmb-problems");
    this.problemsPanelEl.hidden = true;
    this.rootEl.append(this.problemsPanelEl);

    // 视图主体
    this.bodyEl = el("div", "kmb-body");
    this.rootEl.append(this.bodyEl);

    // 未归类托盘（全局视图底部）
    this.trayEl = el("div", "kmb-tray");
    this.trayEl.hidden = true;
    this.rootEl.append(this.trayEl);

    // 目标选择浮层（非模态框）
    this.pickerEl = el("div", "kmb-picker");
    this.pickerEl.hidden = true;
    const pickerPanel = el("div", "kmb-picker-panel");
    this.pickerTitleEl = el("div", "kmb-picker-title");
    this.pickerInputEl = el("input", "kmb-input kmb-picker-input");
    this.pickerInputEl.type = "text";
    this.pickerInputEl.placeholder = "搜索要选择的节点…";
    this.pickerInputEl.autocomplete = "off";
    this.pickerInputEl.spellcheck = false;
    this.pickerListEl = el("div", "kmb-picker-list");
    const pickerHint = el("div", "kmb-picker-hint", "↑↓ 选择 · Enter 确认 · Esc 取消");
    pickerPanel.append(this.pickerTitleEl, this.pickerInputEl, this.pickerListEl, pickerHint);
    this.pickerEl.append(pickerPanel);
    this.rootEl.append(this.pickerEl);

    // 事件
    this.registerDomEvent(this.searchInput, "input", () => {
      this.searchQuery = this.searchInput.value;
      this.searchHighlight = 0;
      this.runSearch();
    });
    this.registerDomEvent(this.searchInput, "focus", () => {
      this.closeCreatePanel();
      if (this.searchQuery.trim().length > 0) this.runSearch();
    });
    this.registerDomEvent(this.searchInput, "blur", () => {
      window.setTimeout(() => {
        if (document.activeElement !== this.searchInput) this.searchResultsEl.hidden = true;
      }, 120);
    });
    this.registerDomEvent(this.searchInput, "keydown", (event) => this.onSearchKeydown(event as KeyboardEvent));

    this.registerDomEvent(this.actionInput, "input", () => {
      this.actionQuery = this.actionInput.value;
      this.refreshActionSuggestions(false);
      this.renderActionState();
    });
    this.registerDomEvent(this.actionInput, "focus", () => this.renderActionState());
    this.registerDomEvent(this.actionInput, "blur", () => {
      window.setTimeout(() => {
        if (document.activeElement !== this.actionInput) this.actionSuggestionsEl.hidden = true;
      }, 120);
    });
    this.registerDomEvent(this.actionInput, "keydown", (event) => this.onActionInputKeydown(event as KeyboardEvent));

    this.registerDomEvent(this.pickerInputEl, "input", () => {
      if (!this.picker) return;
      this.picker.query = this.pickerInputEl.value;
      this.picker.highlight = 0;
      this.filterPicker();
      this.renderPickerList();
    });
    this.registerDomEvent(this.pickerInputEl, "keydown", (event) => this.onPickerKeydown(event as KeyboardEvent));
    this.registerDomEvent(this.pickerEl, "mousedown", (event) => {
      if (event.target === this.pickerEl) this.closePicker();
    });

    this.registerDomEvent(
      document,
      "pointerdown",
      (event) => {
        if (!this.createPanelOpen) return;
        const target = event.target as Node | null;
        if (!target) return;
        if (this.createPanelEl.contains(target) || this.addButton.contains(target)) return;
        this.closeCreatePanel();
      },
      true
    );

    // Obsidian 会在 window 捕获阶段拦下 F1（帮助）；窗口级捕获仍能收到，先于插件视图判断焦点。
    this.registerDomEvent(window, "keydown", (event) => this.onWindowKeydown(event as KeyboardEvent), true);
    this.registerDomEvent(this.rootEl, "keydown", (event) => this.onKeydown(event as KeyboardEvent));
    this.registerDomEvent(this.rootEl, "mousedown", (event) => {
      const target = event.target as HTMLElement | null;
      if (target === this.rootEl || target === this.bodyEl) {
        this.rootEl.focus();
      }
    });
  }

  // ── 渲染 ──────────────────────────────────────────────────────────────────

  requestRender(): void {
    if (this.refreshScheduled) return;
    this.refreshScheduled = true;
    this.refreshFrame = window.requestAnimationFrame(() => {
      this.refreshScheduled = false;
      this.refreshFrame = null;
      this.render();
    });
  }

  updateSelection(): void {
    if (!this.rootEl) return;
    const selected = this.plugin.selectedPath;
    for (const node of Array.from(this.rootEl.querySelectorAll<HTMLElement>(".kmb-node[data-path]"))) {
      node.classList.toggle("is-selected", node.dataset.path === selected);
    }
  }

  private render(): void {
    if (!this.rootEl) return;
    const plugin = this.plugin;
    const data = plugin.data;
    const graph = plugin.graph;
    const centerPath = data.ui.centerPath && graph.has(data.ui.centerPath) ? data.ui.centerPath : "";

    this.renderBanner();
    this.renderHeaderState();
    this.renderLineage(centerPath);
    this.refreshActionSuggestions(true);
    this.renderActionState();
    this.renderProblemsPanel();
    this.renderBody(centerPath);
    this.renderTray(centerPath);
    if (this.picker) this.refreshPickerCandidates();
    this.updateSelection();
  }

  private renderBanner(): void {
    const banner = this.bannerEl;
    banner.replaceChildren();
    const plugin = this.plugin;
    const addButton = (label: string, onClick: () => void, cta = false): HTMLButtonElement => {
      const button = el("button", cta ? "kmb-tool-btn mod-cta" : "kmb-tool-btn", label);
      button.type = "button";
      button.addEventListener("click", onClick);
      return button;
    };
    if (!plugin.ready) {
      banner.hidden = false;
      banner.append(el("span", "kmb-banner-text", "正在读取知识区…"));
      return;
    }
    if (!plugin.folderExists()) {
      banner.hidden = false;
      banner.append(
        el("span", "kmb-banner-text", `还没有找到知识区文件夹「${plugin.getKnowledgeFolder()}」。`),
        addButton(
          "创建知识区与根笔记",
          () => {
            void plugin.ensureRootNote();
          },
          true
        ),
        addButton("打开设置", () => plugin.openPluginSettings())
      );
      return;
    }
    if (!plugin.hasRoot()) {
      const root = plugin.getRootPath();
      banner.hidden = false;
      banner.append(
        el("span", "kmb-banner-text", `根笔记还没有就绪：${root || "（未设置）"}`),
        addButton(
          "创建根笔记",
          () => {
            void plugin.ensureRootNote();
          },
          true
        ),
        addButton("打开设置", () => plugin.openPluginSettings())
      );
      return;
    }
    banner.hidden = true;
  }

  private renderHeaderState(): void {
    const mode = this.plugin.data.ui.mode;
    for (const button of this.modeButtons) {
      button.classList.toggle("is-active", button.dataset.mode === mode);
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    }
    const count = this.plugin.graph.issues.length;
    this.problemsBtn.textContent = `问题 ${count}`;
    this.problemsBtn.classList.toggle("has-issues", count > 0);
    this.problemsBtn.classList.toggle("is-active", this.plugin.data.ui.problemsOpen);
  }

  private renderLineage(centerPath: string): void {
    const container = this.lineageEl;
    if (!container) return;
    container.replaceChildren();
    if (!centerPath) {
      container.hidden = true;
      container.removeAttribute("title");
      return;
    }
    const chain = primaryLineage(this.plugin.graph, centerPath);
    if (chain.length === 0) {
      container.hidden = true;
      container.removeAttribute("title");
      return;
    }
    container.hidden = false;
    const titles = chain.map((path) => this.plugin.titleOfPath(path));
    container.title = `知识族谱：${titles.join(" / ")}`;
    const display: (string | null)[] =
      chain.length <= 4
        ? chain
        : [chain[0], null, chain[chain.length - 2], chain[chain.length - 1]];
    display.forEach((path, index) => {
      if (index > 0) container.append(el("span", "kmb-lineage-sep", "›"));
      if (path === null) {
        container.append(el("span", "kmb-lineage-more", "…"));
        return;
      }
      const title = this.plugin.titleOfPath(path);
      if (index === display.length - 1) {
        const current = el("span", "kmb-lineage-item is-current", title);
        current.title = `${title}\n${path}`;
        container.append(current);
      } else {
        const button = el("button", "kmb-lineage-item", title);
        button.type = "button";
        button.title = `设为中心：${title}\n${path}`;
        button.addEventListener("click", () => this.plugin.setCenter(path));
        container.append(button);
      }
    });
  }

  private openCreatePanel(): void {
    if (!this.createPanelEl) return;
    this.createPanelOpen = true;
    this.createPanelEl.hidden = false;
    this.addButton?.classList.add("is-active");
    this.actionSuggestionsEl.hidden = true;
    this.searchResultsEl.hidden = true;
    this.actionInput.focus();
    this.actionInput.select();
    this.renderActionState();
  }

  private closeCreatePanel(): void {
    this.createPanelOpen = false;
    if (this.createPanelEl) this.createPanelEl.hidden = true;
    this.addButton?.classList.remove("is-active");
    if (this.actionSuggestionsEl) this.actionSuggestionsEl.hidden = true;
    if (this.actionInput && document.activeElement === this.actionInput) this.actionInput.blur();
  }

  private toggleCreatePanel(): void {
    if (this.createPanelOpen) this.closeCreatePanel();
    else this.openCreatePanel();
  }

  private renderProblemsPanel(): void {
    const panel = this.problemsPanelEl;
    panel.replaceChildren();
    const open = this.plugin.data.ui.problemsOpen;
    panel.hidden = !open;
    if (!open) return;
    const issues = this.plugin.graph.issues;
    const header = el("div", "kmb-problems-header");
    header.append(el("span", "kmb-problems-title", `问题（${issues.length}）`));
    const close = el("button", "kmb-tool-btn", "收起");
    close.type = "button";
    close.addEventListener("click", () => this.plugin.setProblemsOpen(false));
    header.append(close);
    panel.append(header);
    if (issues.length === 0) {
      panel.append(el("div", "kmb-problems-empty", "没有发现问题。"));
      return;
    }
    const list = el("div", "kmb-issue-list");
    const MAX_SHOWN = 200;
    for (const issue of issues.slice(0, MAX_SHOWN)) {
      const row = el("div", `kmb-issue-row kmb-issue-${issue.kind}`);
      row.append(el("span", "kmb-issue-text", issue.detail));
      if (issue.repair) {
        const fix = el("button", "kmb-tool-btn kmb-repair-btn", "修复");
        fix.type = "button";
        fix.title = "只修复这一项";
        fix.addEventListener("click", () => {
          void this.plugin.applyRepair(issue.id);
        });
        row.append(fix);
      }
      list.append(row);
    }
    if (issues.length > MAX_SHOWN) {
      list.append(el("div", "kmb-problems-empty", `还有 ${issues.length - MAX_SHOWN} 项未显示。`));
    }
    panel.append(list);
  }

  // ── 搜索 ──────────────────────────────────────────────────────────────────

  focusSearch(): void {
    if (!this.searchInput) return;
    this.closeCreatePanel();
    this.searchInput.focus();
    this.searchInput.select();
    if (this.searchQuery.trim()) this.runSearch();
  }

  private runSearch(): void {
    const query = this.searchQuery.trim();
    this.searchResults = query
      ? this.plugin.searchIndex.search(query, 30).map((result) => ({
          path: result.path,
          title: result.title,
          matched: result.matched,
        }))
      : [];
    this.searchHighlight = Math.max(0, Math.min(this.searchHighlight, this.searchResults.length - 1));
    this.renderSearchResults();
  }

  private renderSearchResults(): void {
    const container = this.searchResultsEl;
    container.replaceChildren();
    if (this.searchQuery.trim().length === 0 || this.searchResults.length === 0) {
      container.hidden = true;
      return;
    }
    container.hidden = false;
    this.searchResults.forEach((result, index) => {
      const row = el("button", "kmb-result-row");
      row.type = "button";
      row.classList.toggle("is-selected", index === this.searchHighlight);
      row.append(el("span", "kmb-result-title", result.title));
      row.append(el("span", "kmb-result-path", result.path));
      row.addEventListener("mousedown", (event) => {
        event.preventDefault();
        this.chooseSearchResult(index);
      });
      container.append(row);
    });
  }

  private chooseSearchResult(index: number): void {
    const result = this.searchResults[index];
    if (!result) return;
    this.searchQuery = "";
    this.searchInput.value = "";
    this.searchResults = [];
    this.searchResultsEl.replaceChildren();
    this.searchResultsEl.hidden = true;
    void this.plugin.openNodeAndCenter(result.path);
  }

  private onSearchKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (this.searchResults.length === 0) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      this.searchHighlight =
        (this.searchHighlight + delta + this.searchResults.length) % this.searchResults.length;
      this.renderSearchResults();
    } else if (event.key === "Enter") {
      if (this.searchResults.length === 0) return;
      event.preventDefault();
      this.chooseSearchResult(this.searchHighlight);
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (this.searchQuery.length > 0) {
        this.searchQuery = "";
        this.searchInput.value = "";
        this.searchResults = [];
        this.renderSearchResults();
      } else {
        this.searchInput.blur();
        this.rootEl.focus();
      }
    }
  }

  // ── 标题输入 + 关系动作 ───────────────────────────────────────────────────

  private refreshActionSuggestions(preserveChoice: boolean): void {
    const query = this.actionQuery.trim();
    if (query.length === 0) {
      this.actionSuggestions = [];
      this.actionHighlight = 0;
      this.actionChoice = null;
      return;
    }
    const previous = preserveChoice ? this.actionChoice : null;
    const matches = this.plugin.searchIndex.search(query, 8);
    const suggestions: ActionSuggestion[] = matches.map((result) => ({
      kind: "existing" as const,
      path: result.path,
      title: result.title,
      subtitle: result.path,
    }));
    suggestions.push({ kind: "new", title: query });
    this.actionSuggestions = suggestions;

    if (previous) {
      if (previous.kind === "existing") {
        const index = suggestions.findIndex(
          (item) => item.kind === "existing" && item.path === previous.path
        );
        if (index >= 0) {
          this.actionHighlight = index;
          this.actionChoice = suggestions[index];
          return;
        }
      } else {
        const index = suggestions.length - 1;
        this.actionHighlight = index;
        this.actionChoice = suggestions[index];
        return;
      }
    }
    const lower = query.toLowerCase();
    let preferred = suggestions.length - 1;
    for (let i = 0; i < suggestions.length - 1; i += 1) {
      const item = suggestions[i];
      if (item.kind !== "existing") continue;
      const node = this.plugin.graph.get(item.path);
      if (!node) continue;
      if (
        node.title.toLowerCase() === lower ||
        node.aliases.some((alias) => alias.toLowerCase() === lower)
      ) {
        preferred = i;
        break;
      }
    }
    this.actionHighlight = preferred;
    this.actionChoice = suggestions[preferred];
  }

  private actionDisabledReason(action: RelationAction): string | null {
    const center = this.plugin.data.ui.centerPath;
    const graph = this.plugin.graph;
    if (!center || !graph.has(center)) return "先设一个中心（搜索或双击节点）";
    if (action === "parent" && center === graph.getRootPath()) return "根笔记不能有父节点";
    if (action === "sibling" && graph.getPrimaryParent(center) === null) {
      return "当前中心没有主父，无法创建或复用同级";
    }
    return null;
  }

  private renderActionState(): void {
    const query = this.actionQuery.trim();
    const hasInput = query.length > 0;
    for (const button of this.actionButtons) {
      const action = button.dataset.action as RelationAction;
      button.classList.toggle("is-active", action === this.actionType);
      const reason = this.actionDisabledReason(action);
      button.disabled = reason !== null || !hasInput;
      button.title = reason ?? `对当前中心执行：${ACTION_LABEL[action]}`;
    }

    if (!this.plugin.data.ui.centerPath) {
      this.actionHintEl.textContent = "先设一个中心（搜索或双击节点）";
    } else if (!hasInput) {
      this.actionHintEl.textContent = `输入标题，Enter 执行${ACTION_LABEL[this.actionType]}`;
    } else {
      const choice = this.actionChoice ?? { kind: "new" as const, title: query };
      const targetText =
        choice.kind === "existing"
          ? `复用「${choice.title}」`
          : `新建「${sanitizeNoteTitle(query)}」`;
      let hint = `Enter：${ACTION_LABEL[this.actionType]} · ${targetText}`;
      if (this.actionType === "parent" && this.plugin.data.ui.centerPath === this.plugin.graph.getRootPath()) {
        hint += "（根笔记不能有父节点）";
      } else if (
        this.actionType === "sibling" &&
        this.plugin.graph.getPrimaryParent(this.plugin.data.ui.centerPath) === null
      ) {
        hint += "（当前中心没有主父）";
      }
      this.actionHintEl.textContent = hint;
    }

    const container = this.actionSuggestionsEl;
    container.replaceChildren();
    if (!hasInput || this.actionSuggestions.length === 0) {
      container.hidden = true;
      return;
    }
    container.hidden = false;
    this.actionSuggestions.forEach((item, index) => {
      const row = el("button", "kmb-suggestion");
      row.type = "button";
      row.classList.toggle("is-selected", index === this.actionHighlight);
      if (item.kind === "existing") {
        row.append(el("span", "kmb-result-title", item.title));
        row.append(el("span", "kmb-result-path", item.subtitle));
        row.append(el("span", "kmb-suggestion-tag", "复用"));
      } else {
        row.append(el("span", "kmb-result-title", `＋ 新建「${sanitizeNoteTitle(item.title)}」`));
        row.append(el("span", "kmb-suggestion-tag", "新建"));
      }
      row.addEventListener("mousedown", (event) => {
        event.preventDefault();
        this.actionHighlight = index;
        this.actionChoice = item;
        this.actionInput.focus();
        this.renderActionState();
      });
      container.append(row);
    });
    if (this.actionHighlight < 0 || this.actionHighlight >= this.actionSuggestions.length) {
      this.actionHighlight = 0;
    }
  }

  private onActionInputKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (this.actionSuggestions.length === 0) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      this.actionHighlight =
        (this.actionHighlight + delta + this.actionSuggestions.length) % this.actionSuggestions.length;
      this.actionChoice = this.actionSuggestions[this.actionHighlight];
      this.renderActionState();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (this.actionQuery.trim().length > 0) void this.performAction(this.actionType);
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (this.actionQuery.length > 0) {
        this.actionQuery = "";
        this.actionInput.value = "";
        this.actionChoice = null;
        this.actionSuggestions = [];
        this.renderActionState();
      } else {
        this.actionInput.blur();
        this.closeCreatePanel();
        this.rootEl.focus();
      }
    }
  }

  private async performAction(action: RelationAction): Promise<void> {
    const query = this.actionQuery.trim();
    const center = this.plugin.data.ui.centerPath;
    const graph = this.plugin.graph;
    if (!center || !graph.has(center) || query.length === 0) {
      // 让 applyRelationAction 统一给出可读提示
      await this.plugin.applyRelationAction(center ?? "", action, query, null);
      return;
    }
    let existingPath: string | null = null;
    if (this.actionChoice && this.actionChoice.kind === "existing") {
      if (graph.has(this.actionChoice.path)) existingPath = this.actionChoice.path;
    }
    const ok = await this.plugin.applyRelationAction(center, action, query, existingPath);
    if (ok) {
      this.actionQuery = "";
      this.actionInput.value = "";
      this.actionChoice = null;
      this.actionSuggestions = [];
      this.actionHighlight = 0;
      this.renderActionState();
      this.closeCreatePanel();
      this.rootEl.focus();
    }
  }

  // ── 视图主体 ──────────────────────────────────────────────────────────────

  private applyScroll(scroll: { top: number; left: number }): void {
    const scrollEl = this.bodyEl.querySelector<HTMLElement>(".kmb-global-scroll, .kmb-focus-scroll");
    if (!scrollEl) return;
    scrollEl.scrollTop = scroll.top;
    scrollEl.scrollLeft = scroll.left;
  }

  private renderBody(centerPath: string): void {
    const mode = this.plugin.data.ui.mode;
    this.disposeFocusEdges();
    this.disposeGlobalResize();
    this.bodyEl.replaceChildren();
    this.lastLayout = null;
    if (mode === "focus") {
      this.renderFocus(centerPath);
    } else {
      this.renderGlobal(centerPath);
    }
    // 等待浏览器完成新布局后再居中，否则 scrollLeft 会被钳制为 0。
    // 折叠 / 展开 / 深度 / 缩放都会改变节点布局；每次都把当前中心保持在可视区中心。
    window.requestAnimationFrame(() => {
      if (!this.rootEl || !this.rootEl.isConnected) return;
      if (mode === "global") {
        this.scrollToCenter();
      } else {
        this.scrollFocusToCenter();
      }
    });
  }

  private scrollFocusToCenter(): void {
    const scrollEl = this.bodyEl.querySelector<HTMLElement>(".kmb-focus-scroll");
    if (!scrollEl) return;
    const centerEl = scrollEl.querySelector<HTMLElement>(".kmb-center-wrap > .kmb-node");
    if (!centerEl) {
      this.applyScroll({ top: 0, left: 0 });
      return;
    }
    const scrollRect = scrollEl.getBoundingClientRect();
    const centerRect = centerEl.getBoundingClientRect();
    const delta = centerRect.top + centerRect.height / 2 - (scrollRect.top + scrollRect.height / 2);
    const maxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    scrollEl.scrollTop = Math.max(0, Math.min(scrollEl.scrollTop + delta, maxTop));
    scrollEl.scrollLeft = 0;
  }

  private buildEmptyState(title: string, text: string): HTMLElement {
    const box = el("div", "kmb-empty");
    box.append(el("div", "kmb-empty-title", title));
    box.append(el("div", "kmb-empty-text", text));
    return box;
  }

  private renderFocus(centerPath: string): void {
    const scrollEl = el("div", "kmb-focus-scroll");
    this.bodyEl.append(scrollEl);
    const graph = this.plugin.graph;
    const model = centerPath ? buildFocusModel(graph, centerPath) : null;
    if (!model) {
      scrollEl.append(
        this.buildEmptyState(
          "还没有中心",
          "从顶部搜索一篇笔记并回车，或双击任意节点；知识区就绪后也可以创建根笔记。"
        )
      );
      return;
    }
    const limit = this.plugin.data.settings.areaLimit;
    const grid = el("div", "kmb-focus");

    const noStructure =
      model.parents.length === 0 &&
      model.children.length === 0 &&
      model.related.length === 0 &&
      model.siblings.length === 0;
    if (noStructure) {
      const uncat = graph.getUncategorized().filter((item) => item.path !== centerPath).length;
      const hint = el("div", "kmb-focus-hint");
      hint.append(el("span", "kmb-hint-text", "还没有结构连接"));
      if (uncat > 0) {
        hint.append(el("span", "kmb-hint-sep", "·"));
        hint.append(el("span", "kmb-hint-text", `全局视图有 ${uncat} 篇未归类`));
      }
      hint.append(el("span", "kmb-hint-sep", "·"));
      const goGlobal = el("button", "kmb-hint-link", "去全局整理");
      goGlobal.type = "button";
      goGlobal.addEventListener("click", () => this.plugin.switchMode("global"));
      hint.append(goGlobal);
      scrollEl.append(hint);
    }

    const left = el("section", "kmb-zone kmb-zone-left");
    left.dataset.zone = "related";
    const top = el("section", "kmb-zone kmb-zone-top");
    top.dataset.zone = "parents";
    const right = el("section", "kmb-zone kmb-zone-right");
    right.dataset.zone = "siblings";
    const bottom = el("section", "kmb-zone kmb-zone-bottom");
    bottom.dataset.zone = "children";

    // 父
    this.appendZone(
      top,
      "父",
      "parents",
      centerPath,
      model.parents.map((edge) => ({
        path: edge.path,
        badge: edge.via === "primary" ? undefined : "复用",
        tooltip: edge.via === "primary" ? "主父" : "复用父",
      })),
      limit
    );
    // 子
    this.appendZone(
      bottom,
      "子",
      "children",
      centerPath,
      model.children.map((edge) => ({
        path: edge.path,
        badge: edge.via === "reuse" ? "复用" : undefined,
        tooltip: edge.via === "reuse" ? "复用子（主父在别处）" : "子节点",
      })),
      limit
    );
    // 兄弟
    this.appendZone(
      right,
      "兄弟",
      "siblings",
      centerPath,
      model.siblings.map((edge) => ({
        path: edge.path,
        badge: edge.via === "reuse" ? "复用" : undefined,
        tooltip: edge.via === "reuse" ? "主父的复用子" : "同级",
      })),
      limit
    );
    // 相关
    this.appendZone(
      left,
      "相关",
      "related",
      centerPath,
      model.related.map((path) => {
        const sources = this.plugin.getRelatedSources(centerPath, path);
        const includesCenter = sources.includes(centerPath);
        const includesNeighbor = sources.includes(path);
        let badge: string | undefined;
        if (includesCenter && includesNeighbor) badge = "双方";
        else if (!includesCenter && includesNeighbor) badge = "对方";
        const sourceText = sources.map((source) => this.plugin.titleOfPath(source)).join("、");
        return {
          path,
          badge,
          tooltip: `相关来源：${sourceText || "未知"}`,
        };
      }),
      limit
    );
    this.appendObsidianLinksGroup(left, centerPath, limit);

    // 中心
    const centerWrap = el("div", "kmb-center-wrap");
    centerWrap.append(this.createNodeButton(centerPath, { isCenter: true, draggable: centerPath !== graph.getRootPath() }));

    grid.append(left, top, centerWrap, right, bottom);
    scrollEl.append(grid);

    this.focusStageEl = grid;
    this.focusCenterPath = centerPath;
    this.focusSvgEl = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.focusSvgEl.classList.add("kmb-focus-links");
    this.focusSvgEl.setAttribute("aria-hidden", "true");
    this.focusSvgEl.setAttribute("width", "0");
    this.focusSvgEl.setAttribute("height", "0");
    grid.prepend(this.focusSvgEl);
    if (typeof ResizeObserver !== "undefined") {
      this.focusResizeObserver = new ResizeObserver(() => {
        this.scheduleFocusEdges();
        this.scrollFocusToCenter();
      });
      this.focusResizeObserver.observe(grid);
    }
    this.scheduleFocusEdges();
  }

  private appendZone(
    zone: HTMLElement,
    title: string,
    areaKey: string,
    centerPath: string,
    items: ZoneItem[],
    limit: number
  ): boolean {
    zone.replaceChildren();
    zone.hidden = items.length === 0;
    if (items.length === 0) return false;
    const label = el("div", "kmb-zone-label");
    label.append(el("span", "kmb-zone-title", title));
    zone.append(label);
    const list = el("div", "kmb-zone-list");
    if (areaKey === "children" && items.length > 1) list.classList.add("is-kmb-two-col");
    const expandKey = `${centerPath}|${areaKey}`;
    const expanded = this.expandedAreas.has(expandKey);
    const shown = expanded ? items : items.slice(0, limit);
    for (const item of shown) {
      if (item.unresolved) {
        const chip = el("span", "kmb-node is-unresolved", `[[${item.raw ?? ""}]]`);
        chip.title = "未解析的正文链接";
        list.append(chip);
      } else {
        list.append(
          this.createNodeButton(item.path, {
            badge: item.badge,
            tooltip: item.tooltip,
            external: item.external,
            native: item.native,
            draggable: this.plugin.graph.has(item.path) && item.path !== this.plugin.graph.getRootPath(),
          })
        );
      }
    }
    if (items.length > limit) {
      const more = el("button", "kmb-more-btn", expanded ? "收起" : `+${items.length - limit}`);
      more.type = "button";
      more.title = expanded ? "收起" : "展开全部";
      more.addEventListener("click", () => {
        if (this.expandedAreas.has(expandKey)) this.expandedAreas.delete(expandKey);
        else this.expandedAreas.add(expandKey);
        this.requestRender();
      });
      list.append(more);
    }
    zone.append(list);
    return true;
  }

  private appendObsidianLinksGroup(zone: HTMLElement, centerPath: string, limit: number): void {
    if (!this.plugin.nativeLinksReady) return;
    const graph = this.plugin.graph;
    const relatedSet = new Set(graph.getRelated(centerPath));
    const outgoingItems: ZoneItem[] = [];
    const seen = new Set<string>();
    for (const link of this.plugin.getNativeOutgoing(centerPath)) {
      if (link.target) {
        if (link.target === centerPath || relatedSet.has(link.target) || seen.has(link.target)) continue;
        seen.add(link.target);
        outgoingItems.push({
          path: link.target,
          native: true,
          external: !graph.has(link.target),
          tooltip: "正文出链",
        });
      } else {
        outgoingItems.push({ path: "", unresolved: true, raw: link.raw });
      }
    }
    const incomingItems: ZoneItem[] = [];
    for (const source of this.plugin.getNativeIncoming(centerPath)) {
      if (source === centerPath || relatedSet.has(source) || seen.has(source)) continue;
      seen.add(source);
      incomingItems.push({
        path: source,
        native: true,
        external: !graph.has(source),
        tooltip: "正文反链",
      });
    }
    if (outgoingItems.length === 0 && incomingItems.length === 0) return;

    // 有正文链接时才显示辅助块；相关区为空也由它撑开左区
    zone.hidden = false;
    const group = el("div", "kmb-obsidian-links");
    const header = el("div", "kmb-obsidian-header");
    header.append(el("span", "kmb-obsidian-title", "Obsidian 链接"));
    const toggle = el(
      "button",
      "kmb-link-toggle",
      this.plugin.data.settings.showObsidianLinks ? "显示中" : "已隐藏"
    );
    toggle.type = "button";
    toggle.title = "切换正文出链 / 反链辅助层（不改结构）";
    toggle.classList.toggle("is-on", this.plugin.data.settings.showObsidianLinks);
    toggle.addEventListener("click", () => this.plugin.toggleObsidianLinks());
    header.append(toggle);
    group.append(header);
    zone.append(group);
    if (!this.plugin.data.settings.showObsidianLinks) return;

    const renderSub = (title: string, key: string, items: ZoneItem[]): void => {
      group.append(el("div", "kmb-obsidian-subtitle", title));
      if (items.length === 0) {
        group.append(el("div", "kmb-zone-empty", "—"));
        return;
      }
      const expandKey = `${centerPath}|${key}`;
      const expanded = this.expandedAreas.has(expandKey);
      const shown = expanded ? items : items.slice(0, limit);
      const list = el("div", "kmb-zone-list kmb-native-list");
      for (const item of shown) {
        if (item.unresolved) {
          const chip = el("span", "kmb-node is-unresolved", `[[${item.raw ?? ""}]]`);
          chip.title = "未解析的正文链接";
          list.append(chip);
        } else {
          list.append(
            this.createNodeButton(item.path, {
              native: true,
              external: item.external,
              tooltip: item.tooltip,
              draggable: false,
            })
          );
        }
      }
      if (items.length > limit) {
        const more = el("button", "kmb-more-btn", expanded ? "收起" : `+${items.length - limit}`);
        more.type = "button";
        more.addEventListener("click", () => {
          if (this.expandedAreas.has(expandKey)) this.expandedAreas.delete(expandKey);
          else this.expandedAreas.add(expandKey);
          this.requestRender();
        });
        list.append(more);
      }
      group.append(list);
    };
    renderSub("出链", "obsidian-out", outgoingItems);
    renderSub("反链", "obsidian-in", incomingItems);
  }

  private disposeFocusEdges(): void {
    if (this.focusEdgesFrame !== null) {
      window.cancelAnimationFrame(this.focusEdgesFrame);
      this.focusEdgesFrame = null;
    }
    if (this.focusResizeObserver) {
      this.focusResizeObserver.disconnect();
      this.focusResizeObserver = null;
    }
    this.focusStageEl = null;
    this.focusSvgEl = null;
    this.focusCenterPath = "";
  }

  private scheduleFocusEdges(): void {
    if (this.focusEdgesFrame !== null) return;
    this.focusEdgesFrame = window.requestAnimationFrame(() => {
      this.focusEdgesFrame = null;
      this.drawFocusEdges();
    });
  }

  /** 依据实际 DOM 位置重画聚焦地图的连线；节点位置由 CSS 网格决定。 */
  private drawFocusEdges(): void {
    const stage = this.focusStageEl;
    const svg = this.focusSvgEl;
    const centerPath = this.focusCenterPath;
    if (!stage || !svg || !stage.isConnected || !centerPath) return;
    const graph = this.plugin.graph;
    const centerEl = stage.querySelector<HTMLElement>(".kmb-center-wrap > .kmb-node");
    if (!centerEl) {
      svg.replaceChildren();
      return;
    }
    // 先归零，避免 SVG 初始/上次的尺寸反过来撑大 stage.scrollWidth
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    const stageRect = stage.getBoundingClientRect();
    const width = Math.max(1, Math.ceil(stage.scrollWidth));
    const height = Math.max(1, Math.ceil(stage.scrollHeight));
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.replaceChildren();

    type Box = { x: number; y: number; w: number; h: number };
    const boxOf = (node: Element): Box => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left - stageRect.left, y: rect.top - stageRect.top, w: rect.width, h: rect.height };
    };
    const center = boxOf(centerEl);
    const parents = Array.from(
      stage.querySelectorAll<HTMLElement>('.kmb-zone[data-zone="parents"] > .kmb-zone-list > .kmb-node[data-path]')
    );
    const children = Array.from(
      stage.querySelectorAll<HTMLElement>('.kmb-zone[data-zone="children"] > .kmb-zone-list > .kmb-node[data-path]')
    );
    const related = Array.from(
      stage.querySelectorAll<HTMLElement>('.kmb-zone[data-zone="related"] > .kmb-zone-list > .kmb-node[data-path]')
    );
    const siblings = Array.from(
      stage.querySelectorAll<HTMLElement>('.kmb-zone[data-zone="siblings"] > .kmb-zone-list > .kmb-node[data-path]')
    );

    const edge = (d: string, extraClass?: string): void => {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      path.setAttribute("class", extraClass ? `kmb-focus-edge ${extraClass}` : "kmb-focus-edge");
      svg.append(path);
    };
    const curve = (x1: number, y1: number, x2: number, y2: number): string => {
      const dx = x2 - x1;
      const dy = y2 - y1;
      if (Math.abs(dy) >= Math.abs(dx)) {
        const midY = y1 + dy / 2;
        return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
      }
      const midX = x1 + dx / 2;
      return `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
    };
    const spread = (start: number, length: number, index: number, count: number): number =>
      start + (length * (index + 1)) / (count + 1);
    const primaryParent = graph.getPrimaryParent(centerPath);
    const primaryParentEl = primaryParent
      ? parents.find((node) => node.dataset.path === primaryParent) ?? null
      : null;

    // 父 → 中心
    parents.forEach((node, index) => {
      const rect = boxOf(node);
      const targetX = spread(center.x, center.w, index, parents.length);
      const isReuse = graph.getPrimaryParent(centerPath) !== node.dataset.path;
      edge(curve(rect.x + rect.w / 2, rect.y + rect.h, targetX, center.y), isReuse ? "is-reuse" : undefined);
    });
    // 中心 → 子
    children.forEach((node, index) => {
      const rect = boxOf(node);
      const startX = spread(center.x, center.w, index, children.length);
      const isReuse = graph.getPrimaryParent(node.dataset.path ?? "") !== centerPath;
      edge(curve(startX, center.y + center.h, rect.x + rect.w / 2, rect.y), isReuse ? "is-reuse" : undefined);
    });
    // 中心 → 相关
    related.forEach((node, index) => {
      const rect = boxOf(node);
      const startY = spread(center.y, center.h, index, related.length);
      edge(curve(center.x, startY, rect.x + rect.w, rect.y + rect.h / 2), "is-related");
    });
    // 主父 → 兄弟（共享主父）
    if (primaryParentEl) {
      const source = boxOf(primaryParentEl);
      siblings.forEach((node, index) => {
        const rect = boxOf(node);
        const startY = spread(source.y, source.h, index, siblings.length);
        const isReuse = graph.getPrimaryParent(node.dataset.path ?? "") !== primaryParent;
        edge(
          curve(source.x + source.w, startY, rect.x, rect.y + rect.h / 2),
          isReuse ? "is-sibling is-reuse" : "is-sibling"
        );
      });
    }
  }

  private renderGlobal(centerPath: string): void {
    const data = this.plugin.data;
    const toolbar = el("div", "kmb-global-toolbar");
    const depthGroup = el("div", "kmb-seg");
    for (const [value, label] of [
      [2, "2 层"],
      [3, "3 层"],
      [-1, "全部"],
    ] as const) {
      const button = el("button", "kmb-tool-btn", label);
      button.type = "button";
      button.classList.toggle("is-active", data.ui.globalDepth === value);
      button.addEventListener("click", () => this.plugin.setGlobalDepth(value));
      depthGroup.append(button);
    }
    const zoomGroup = el("div", "kmb-seg");
    const zoomOut = el("button", "kmb-tool-btn", "−");
    zoomOut.type = "button";
    zoomOut.title = "缩小";
    zoomOut.addEventListener("click", () => this.plugin.setZoom(data.ui.zoom - 0.1));
    const zoomReset = el("button", "kmb-tool-btn", `${Math.round(data.ui.zoom * 100)}%`);
    zoomReset.type = "button";
    zoomReset.title = "重置缩放";
    zoomReset.addEventListener("click", () => this.plugin.setZoom(1));
    const zoomIn = el("button", "kmb-tool-btn", "+");
    zoomIn.type = "button";
    zoomIn.title = "放大";
    zoomIn.addEventListener("click", () => this.plugin.setZoom(data.ui.zoom + 0.1));
    zoomGroup.append(zoomOut, zoomReset, zoomIn);
    toolbar.append(depthGroup, zoomGroup);
    this.bodyEl.append(toolbar);

    if (!centerPath) {
      const empty = this.buildEmptyState(
        "还没有中心",
        "搜索一篇笔记并回车，或双击节点设为中心；全局视图会从这里向四周展开两层。"
      );
      this.bodyEl.append(empty);
      return;
    }

    const tree = buildGlobalTree(this.plugin.graph, centerPath, {
      depthLimit: data.ui.globalDepth,
      collapsed: new Set(data.ui.collapsed),
      locallyExpanded: new Set(data.ui.locallyExpanded),
    });
    const layout = layoutGlobalTree(tree);
    this.lastLayout = layout;
    toolbar.append(el("span", "kmb-global-count", `${layout.nodes.length} 个节点`));
    if (layout.nodes.length > 800) {
      toolbar.append(
        el("span", "kmb-warning-text", "当前可见节点较多，交互可能变慢；建议减少层数或折叠分支。")
      );
    }
    if (tree.truncated) {
      toolbar.append(
        el("span", "kmb-warning-text", "节点过多，只显示了一部分；请折叠分支或减少层数。")
      );
    }

    const scrollEl = el("div", "kmb-global-scroll");
    const zoom = this.plugin.data.ui.zoom;
    const zoomWrap = el("div", "kmb-global-zoom-wrap");
    zoomWrap.style.width = `${Math.max(1, layout.width * zoom)}px`;
    zoomWrap.style.height = `${Math.max(1, layout.height * zoom)}px`;
    const world = el("div", "kmb-global-world");
    world.style.width = `${layout.width}px`;
    world.style.height = `${layout.height}px`;
    world.style.transform = `scale(${zoom})`;
    zoomWrap.append(world);
    scrollEl.append(zoomWrap);

    // 边
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "kmb-edges");
    svg.setAttribute("width", String(layout.width));
    svg.setAttribute("height", String(layout.height));
    svg.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);
    const nodeByKey = new Map<string, GlobalLayoutNode>();
    for (const node of layout.nodes) nodeByKey.set(node.key, node);
    const rootNode = layout.nodes.find((node) => node.key === layout.rootKey);
    const rootX = rootNode?.x ?? layout.width / 2;
    const rootY = rootNode?.y ?? layout.height / 2;
    for (const edge of layout.edges) {
      const parent = nodeByKey.get(edge.fromKey);
      const child = nodeByKey.get(edge.toKey);
      if (!parent || !child) continue;
      const parentRadius = Math.hypot(parent.x - rootX, parent.y - rootY);
      const childRadius = Math.hypot(child.x - rootX, child.y - rootY);
      const childAngle =
        child.angle ?? Math.atan2(child.y - rootY, child.x - rootX);
      const parentAngle =
        parentRadius > 1 ? Math.atan2(parent.y - rootY, parent.x - rootX) : childAngle;
      const deltaRadius = childRadius - parentRadius;
      let d: string;
      if (deltaRadius > 1) {
        // 离开父节点时沿父节点的放射方向，接近子节点时转到子节点的放射方向。
        const control1Radius = parentRadius + deltaRadius * 0.34;
        const control2Radius = parentRadius + deltaRadius * 0.72;
        const c1x = rootX + Math.cos(parentAngle) * control1Radius;
        const c1y = rootY + Math.sin(parentAngle) * control1Radius;
        const c2x = rootX + Math.cos(childAngle) * control2Radius;
        const c2y = rootY + Math.sin(childAngle) * control2Radius;
        d = `M ${parent.x} ${parent.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${child.x} ${child.y}`;
      } else {
        d = `M ${parent.x} ${parent.y} L ${child.x} ${child.y}`;
      }
      const path = document.createElementNS(svgNS, "path");
      path.setAttribute("d", d);
      path.setAttribute("class", child.via === "reuse" ? "kmb-edge is-reuse" : "kmb-edge");
      svg.append(path);
    }
    world.append(svg);

    // 节点
    for (const node of layout.nodes) {
      const wrapper = el("div", "kmb-global-node");
      wrapper.style.left = `${node.x - node.width / 2}px`;
      wrapper.style.top = `${node.y - node.height / 2}px`;
      wrapper.style.width = `${node.width}px`;
      wrapper.style.height = `${node.height}px`;
      wrapper.dataset.side = node.side;
      const button = this.createNodeButton(node.path, {
        badge: node.via === "reuse" ? "复用" : undefined,
        tooltip: node.via === "reuse" ? "复用（作为额外父的子节点出现）" : undefined,
        isCenter: node.via === "root",
        draggable: node.path !== this.plugin.graph.getRootPath(),
      });
      wrapper.append(button);
      if (node.marker) {
        const marker = el("button", "kmb-node-marker", node.marker === "collapse" ? "−" : node.marker === "expand" ? "+" : "…");
        marker.type = "button";
        marker.dataset.marker = node.marker;
        marker.classList.add(`is-${node.marker}`);
        marker.title =
          node.marker === "collapse"
            ? "折叠子节点"
            : node.marker === "expand"
              ? "展开子节点"
              : "还有下一层（点击展开这一支）";
        marker.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (node.marker === "limit") this.plugin.expandLocally(node.path);
          else this.plugin.toggleCollapsed(node.path);
        });
        marker.addEventListener("mousedown", (event) => event.stopPropagation());
        wrapper.append(marker);
      }
      world.append(wrapper);
    }

    scrollEl.addEventListener(
      "wheel",
      (event) => {
        if (!event.ctrlKey) return;
        event.preventDefault();
        const step = event.deltaY < 0 ? 0.1 : -0.1;
        this.plugin.setZoom(this.plugin.data.ui.zoom + step);
      },
      { passive: false }
    );
    this.bodyEl.append(scrollEl);
    if (typeof ResizeObserver !== "undefined") {
      this.globalResizeObserver = new ResizeObserver(() => this.scheduleGlobalCenter());
      this.globalResizeObserver.observe(scrollEl);
    }
  }

  private disposeGlobalResize(): void {
    if (this.globalScrollFrame !== null) {
      window.cancelAnimationFrame(this.globalScrollFrame);
      this.globalScrollFrame = null;
    }
    if (this.globalResizeObserver) {
      this.globalResizeObserver.disconnect();
      this.globalResizeObserver = null;
    }
  }

  private scheduleGlobalCenter(): void {
    if (this.globalScrollFrame !== null) return;
    this.globalScrollFrame = window.requestAnimationFrame(() => {
      this.globalScrollFrame = null;
      this.scrollToCenter();
    });
  }

  private scrollToCenter(): void {
    if (!this.lastLayout) return;
    const scrollEl = this.bodyEl.querySelector<HTMLElement>(".kmb-global-scroll");
    if (!scrollEl) return;
    const rootKey = this.lastLayout.rootKey;
    const root = this.lastLayout.nodes.find((node) => node.key === rootKey);
    if (!root) return;
    const zoom = this.plugin.data.ui.zoom;
    const viewportWidth = scrollEl.clientWidth || 600;
    const viewportHeight = scrollEl.clientHeight || 400;
    scrollEl.scrollLeft = Math.max(0, (root.x - root.width / 2) * zoom - (viewportWidth - root.width * zoom) / 2);
    scrollEl.scrollTop = Math.max(0, (root.y - root.height / 2) * zoom - (viewportHeight - root.height * zoom) / 2);
  }

  private renderTray(centerPath: string): void {
    const tray = this.trayEl;
    tray.replaceChildren();
    const items = this.plugin.graph.getUncategorized();
    if (this.plugin.data.ui.mode !== "global" || items.length === 0) {
      // 没有未归类内容时不留空托盘，避免占用画布与出现空提示。
      tray.hidden = true;
      return;
    }
    tray.hidden = false;
    const collapsed = this.plugin.data.ui.trayCollapsed;
    const header = el("button", "kmb-tray-header");
    header.type = "button";
    header.append(el("span", "kmb-tray-title", `${collapsed ? "▸" : "▾"} 未归类 ${items.length}`));
    header.addEventListener("click", () => this.plugin.setTrayCollapsed(!collapsed));
    tray.append(header);
    if (collapsed) return;
    const list = el("div", "kmb-tray-list");
    const shown = items.slice(0, this.trayDisplayLimit);
    for (const item of shown) {
      const wrap = el("div", "kmb-tray-item");
      wrap.append(
        this.createNodeButton(item.path, {
          draggable: item.path !== this.plugin.graph.getRootPath(),
        })
      );
      if (item.descendants > 0) {
        wrap.append(el("span", "kmb-tray-count", `${item.descendants} 个后代`));
      }
      list.append(wrap);
    }
    tray.append(list);
    if (items.length > shown.length) {
      const more = el("button", "kmb-more-btn", `显示更多（还有 ${items.length - shown.length}）`);
      more.type = "button";
      more.addEventListener("click", () => {
        this.trayDisplayLimit += 200;
        this.requestRender();
      });
      tray.append(more);
    }
    void centerPath;
  }

  // ── 节点按钮 / 右键菜单 / 拖拽 ───────────────────────────────────────────

  private toneClassFor(path: string): string {
    const graph = this.plugin.graph;
    if (path === graph.getRootPath()) return "kmb-tone-root";
    return `kmb-tone-${branchToneIndex(graph, path)}`;
  }

  private createNodeButton(path: string, options: NodeButtonOptions = {}): HTMLButtonElement {
    const graph = this.plugin.graph;
    const title = options.title ?? this.plugin.titleOfPath(path);
    const button = el("button", "kmb-node");
    button.type = "button";
    button.dataset.path = path;
    if (!options.external && !options.native && graph.get(path)) {
      button.classList.add(this.toneClassFor(path));
    }
    if (options.isCenter) button.classList.add("is-center");
    if (options.external) button.classList.add("is-external");
    if (options.native) button.classList.add("is-native");
    if (path === graph.getRootPath()) button.classList.add("is-root");
    if (this.plugin.selectedPath === path) button.classList.add("is-selected");
    if (graph.getIssueCount(path) > 0) button.classList.add("has-issues");
    if (options.isCenter || path === this.plugin.data.ui.centerPath) button.classList.add("is-current-center");
    button.title = options.tooltip ? `${options.tooltip} · ${title}\n${path}` : `${title}\n${path}`;

    const titleSpan = el("span", "kmb-node-title", title);
    button.append(titleSpan);
    if (options.badge) button.append(el("span", "kmb-badge", options.badge));
    if (graph.getIssueCount(path) > 0) {
      const dot = el("span", "kmb-issue-dot", "!");
      dot.title = `${graph.getIssueCount(path)} 项问题`;
      button.append(dot);
    }

    const isExternal = options.external === true || !graph.has(path);
    if (isExternal) {
      button.classList.add("is-external");
      button.draggable = false;
      button.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault();
          button.classList.toggle("is-selected");
          return;
        }
        void this.plugin.openNode(path);
      });
      return button;
    }

    const draggable = options.draggable !== false && path !== graph.getRootPath();
    button.draggable = draggable;
    button.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        this.plugin.setSelectedPath(path);
        return;
      }
      void this.plugin.openNode(path);
    });
    button.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.plugin.setCenter(path);
    });
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.plugin.setSelectedPath(path);
      this.openNodeMenu(path, event);
    });

    if (draggable) {
      button.addEventListener("dragstart", (event) => {
        if (path === this.plugin.getRootPath()) {
          event.preventDefault();
          return;
        }
        this.draggingPath = path;
        event.dataTransfer?.setData("application/x-kmb-node", path);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
        button.classList.add("is-dragging");
      });
      button.addEventListener("dragend", () => {
        this.draggingPath = null;
        button.classList.remove("is-dragging");
        this.clearDropHighlights();
      });
    }
    button.addEventListener("dragover", (event) => {
      const dragged = this.draggingPath;
      if (!dragged || dragged === path || !graph.has(path)) return;
      if (graph.wouldCreateCycle(path, dragged)) {
        if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = event.altKey ? "copy" : "move";
      button.classList.add("is-drop-target");
    });
    button.addEventListener("dragleave", () => button.classList.remove("is-drop-target"));
    button.addEventListener("drop", (event) => {
      event.preventDefault();
      button.classList.remove("is-drop-target");
      const dragged =
        this.draggingPath ?? event.dataTransfer?.getData("application/x-kmb-node") ?? null;
      this.draggingPath = null;
      this.clearDropHighlights();
      if (!dragged || dragged === path) return;
      const ctx = this.plugin.operationContext();
      const plan = event.altKey
        ? planAddReuseParent(graph, dragged, path, ctx)
        : planSetPrimaryParent(graph, dragged, path, ctx);
      void this.plugin.applyPlan(plan).then((ok) => {
        if (ok) this.plugin.autoExpandNode(path);
      });
    });
    return button;
  }

  private clearDropHighlights(): void {
    for (const node of Array.from(this.rootEl.querySelectorAll<HTMLElement>(".is-drop-target"))) {
      node.classList.remove("is-drop-target");
    }
  }

  private openNodeMenu(path: string, event: MouseEvent): void {
    const graph = this.plugin.graph;
    const node = graph.get(path);
    if (!node) return;
    const plugin = this.plugin;
    const ctx = plugin.operationContext();
    const center = plugin.data.ui.centerPath;
    const menu = new Menu();

    menu.addItem((item) =>
      item
        .setTitle("打开笔记")
        .setIcon("file-text")
        .onClick(() => {
          void plugin.openNode(path);
        })
    );
    menu.addItem((item) =>
      item
        .setTitle("设为中心")
        .setIcon("crosshair")
        .onClick(() => {
          plugin.setCenter(path);
        })
    );
    if (path !== center && center && graph.has(center)) {
      menu.addItem((item) =>
        item.setTitle("设为当前中心的主父").onClick(() => {
          void plugin.applyPlan(planSetPrimaryParent(graph, center, path, ctx));
        })
      );
      menu.addItem((item) =>
        item.setTitle("设为当前中心的复用父").onClick(() => {
          void plugin.applyPlan(planAddReuseParent(graph, center, path, ctx));
        })
      );
    }
    menu.addSeparator();
    if (path !== graph.getRootPath()) {
      menu.addItem((item) =>
        item
          .setTitle("设为主父…（改主父）")
          .setIcon("arrow-up")
          .onClick(() => this.openParentPicker(path, "primary"))
      );
      menu.addItem((item) =>
        item
          .setTitle("加为复用父…")
          .setIcon("link")
          .onClick(() => this.openParentPicker(path, "reuse"))
      );
    }
    const primary = graph.getPrimaryParent(path);
    if (primary) {
      menu.addItem((item) =>
        item.setTitle(`断开主父：${plugin.titleOfPath(primary)}`).onClick(() => {
          void plugin.applyPlan(planDisconnectPrimaryParent(graph, path, ctx));
        })
      );
    }
    for (const parent of graph.getReuseParents(path)) {
      menu.addItem((item) =>
        item.setTitle(`断开复用父：${plugin.titleOfPath(parent)}`).onClick(() => {
          void plugin.applyPlan(planDisconnectReuseParent(graph, path, parent));
        })
      );
    }
    for (const related of graph.getRelated(path)) {
      menu.addItem((item) =>
        item.setTitle(`断开相关：${plugin.titleOfPath(related)}`).onClick(() => {
          void plugin.applyPlan(planDisconnectRelated(graph, path, related));
        })
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("重命名")
        .setIcon("pencil")
        .onClick(() => {
          void plugin.renameNode(path);
        })
    );
    if (path !== graph.getRootPath()) {
      menu.addItem((item) =>
        item
          .setTitle("删除笔记…")
          .setIcon("trash")
          .onClick(() => {
            void plugin.deleteNode(path);
          })
      );
    }
    menu.addItem((item) =>
      item
        .setTitle("复制链接")
        .setIcon("copy")
        .onClick(() => {
          void plugin.copyNodeLink(path);
        })
    );
    menu.showAtMouseEvent(event);
  }

  private openParentPicker(path: string, kind: "primary" | "reuse"): void {
    const plugin = this.plugin;
    const title = plugin.titleOfPath(path);
    const candidates = plugin.graph
      .nodeList()
      .filter((node) => node.path !== path)
      .map((node) => ({ path: node.path, title: node.title, subtitle: node.path }));
    this.openTargetPicker({
      title:
        kind === "primary"
          ? `把「${title}」的主父设为…`
          : `为「${title}」添加复用父…`,
      candidates,
      onPick: (target) => {
        const ctx = plugin.operationContext();
        const plan =
          kind === "primary"
            ? planSetPrimaryParent(plugin.graph, path, target, ctx)
            : planAddReuseParent(plugin.graph, path, target, ctx);
        void plugin.applyPlan(plan);
      },
    });
  }

  // ── 目标选择浮层 ──────────────────────────────────────────────────────────

  openTargetPicker(options: TargetPickerOptions): void {
    this.picker = { options, query: "", highlight: 0, filtered: [] };
    this.pickerTitleEl.textContent = options.title;
    this.pickerInputEl.value = "";
    this.filterPicker();
    this.renderPickerList();
    this.pickerEl.hidden = false;
    window.setTimeout(() => this.pickerInputEl.focus(), 0);
  }

  private closePicker(): void {
    this.picker = null;
    this.pickerEl.hidden = true;
    this.rootEl.focus();
  }

  private refreshPickerCandidates(): void {
    if (!this.picker) return;
    this.filterPicker();
    this.renderPickerList();
  }

  private filterPicker(): void {
    if (!this.picker) return;
    const query = this.picker.query.trim().toLowerCase();
    const graph = this.plugin.graph;
    const candidates = this.picker.options.candidates.filter((candidate) => graph.has(candidate.path));
    if (!query) {
      this.picker.filtered = candidates;
      this.picker.highlight = 0;
      return;
    }
    const scored: { candidate: TargetPickerOptions["candidates"][number]; score: number; order: number }[] = [];
    candidates.forEach((candidate, order) => {
      const title = candidate.title.toLowerCase();
      let score = 0;
      if (title === query) score = 1000;
      else if (title.startsWith(query)) score = 900;
      else if (title.includes(query)) score = 800;
      else if (`${candidate.subtitle ?? ""} ${candidate.path}`.toLowerCase().includes(query)) score = 300;
      if (score > 0) scored.push({ candidate, score, order });
    });
    scored.sort((a, b) => b.score - a.score || a.order - b.order);
    const filtered = scored.map((entry) => entry.candidate);
    this.picker.filtered = filtered;
    if (this.picker.highlight >= filtered.length) this.picker.highlight = 0;
  }

  private renderPickerList(): void {
    const picker = this.picker;
    if (!picker) return;
    this.pickerListEl.replaceChildren();
    if (picker.filtered.length === 0) {
      this.pickerListEl.append(el("div", "kmb-zone-empty", "没有匹配的节点"));
      return;
    }
    const shown = picker.filtered.slice(0, 60);
    shown.forEach((candidate, index) => {
      const row = el("button", "kmb-suggestion");
      row.type = "button";
      row.classList.toggle("is-selected", index === picker.highlight);
      row.append(el("span", "kmb-result-title", candidate.title));
      row.append(el("span", "kmb-result-path", candidate.subtitle ?? candidate.path));
      row.addEventListener("mousedown", (event) => {
        event.preventDefault();
        this.pickTarget(candidate.path);
      });
      this.pickerListEl.append(row);
    });
  }

  private pickTarget(path: string): void {
    const picker = this.picker;
    if (!picker) return;
    const handler = picker.options.onPick;
    this.closePicker();
    handler(path);
  }

  private onPickerKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    const picker = this.picker;
    if (!picker) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (picker.filtered.length === 0) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      picker.highlight = (picker.highlight + delta + picker.filtered.length) % picker.filtered.length;
      this.renderPickerList();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = picker.filtered[picker.highlight];
      if (target) this.pickTarget(target.path);
    } else if (event.key === "Escape") {
      event.preventDefault();
      this.closePicker();
    }
  }

  // ── 键盘 ──────────────────────────────────────────────────────────────────

  private visibleNodeItems(): DirectionalItem[] {
    const items: DirectionalItem[] = [];
    const seenPositions = new Set<string>();
    for (const node of Array.from(this.rootEl.querySelectorAll<HTMLElement>(".kmb-node[data-path]"))) {
      if (node.getClientRects().length === 0) continue;
      const path = node.dataset.path;
      if (!path) continue;
      const rect = node.getBoundingClientRect();
      const positionKey = `${path}@${rect.left.toFixed(0)},${rect.top.toFixed(0)}`;
      if (seenPositions.has(positionKey)) continue;
      seenPositions.add(positionKey);
      items.push({
        id: path,
        cx: rect.left + rect.width / 2,
        cy: rect.top + rect.height / 2,
        width: rect.width,
        height: rect.height,
      });
    }
    return items;
  }

  private moveSelection(direction: Direction): void {
    const items = this.visibleNodeItems();
    if (items.length === 0) return;
    const selected = this.plugin.selectedPath;
    if (!selected || !items.some((item) => item.id === selected)) {
      const center = this.plugin.data.ui.centerPath;
      const fallback = items.find((item) => item.id === center) ?? items[0];
      this.plugin.setSelectedPath(fallback.id);
      this.scrollSelectedIntoView();
      return;
    }
    const next = pickNearestInDirection(items, selected, direction);
    if (next) {
      this.plugin.setSelectedPath(next);
      this.scrollSelectedIntoView();
    }
  }

  private scrollSelectedIntoView(): void {
    const node = this.rootEl.querySelector<HTMLElement>(".kmb-node.is-selected");
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private onWindowKeydown(event: KeyboardEvent): void {
    if (event.key !== "F1" || event.isComposing || event.keyCode === 229) return;
    if (!this.rootEl || !this.rootEl.isConnected) return;
    // 浮层（如 Obsidian 的重命名 / 确认框、插件选择器）正在使用时不要抢 F1
    if (document.querySelector(".modal-container") || (event.target as Element | null)?.closest?.(".kmb-picker")) {
      return;
    }
    // 视图所在叶子可见时才接管；侧栏被折叠/切到其它标签时 F1 仍归 Obsidian
    if (this.rootEl.getClientRects().length === 0) return;
    event.preventDefault();
    this.openCreatePanel();
  }

  private onKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "F1") {
      event.preventDefault();
      this.openCreatePanel();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable ||
        target.classList.contains("kmb-picker-input"))
    ) {
      return;
    }
    if (this.picker) {
      if (event.key === "Escape") {
        event.preventDefault();
        this.closePicker();
      }
      return;
    }
    if (this.createPanelOpen && event.key === "Escape") {
      event.preventDefault();
      this.closeCreatePanel();
      this.rootEl.focus();
      return;
    }
    if (event.key === "/") {
      event.preventDefault();
      this.focusSearch();
      return;
    }
    if (event.key === "?") {
      event.preventDefault();
      this.plugin.showHelp();
      return;
    }
    if (event.key === "Escape") {
      if (this.searchQuery.length > 0) {
        event.preventDefault();
        this.searchQuery = "";
        this.searchInput.value = "";
        this.searchResults = [];
        this.searchResultsEl.hidden = true;
      } else {
        event.preventDefault();
        this.plugin.setSelectedPath(null);
      }
      return;
    }
    const selected = this.plugin.selectedPath;
    if (!this.plugin.data.ui.centerPath && !selected) return;
    const arrowMap: Record<string, Direction> = {
      ArrowUp: "up",
      ArrowDown: "down",
      ArrowLeft: "left",
      ArrowRight: "right",
    };
    const direction = arrowMap[event.key];
    if (direction) {
      event.preventDefault();
      this.moveSelection(direction);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (selected) void this.plugin.openNode(selected);
      return;
    }
    if (event.key === "f" || event.key === "F") {
      event.preventDefault();
      if (selected) this.plugin.setCenter(selected);
      return;
    }
    if (event.key === "F2") {
      event.preventDefault();
      if (selected) void this.plugin.renameNode(selected);
      return;
    }
    if (event.key === "Delete") {
      event.preventDefault();
      if (selected) void this.plugin.deleteNode(selected);
      return;
    }
    if (event.key === " ") {
      event.preventDefault();
      if (selected && this.plugin.data.ui.mode === "global") this.plugin.toggleCollapsed(selected);
    }
  }
}
