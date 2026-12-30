import {
  ItemView,
  Menu,
  Notice,
  TFile,
  TFolder,
  setIcon,
  type WorkspaceLeaf,
} from "obsidian";

import { KMB_ICON, KMB_VIEW_TYPE } from "../constants";
import { hexToRgba, textColorForBackground } from "../core/color";
import { buildFocusModel, type FocusModel } from "../core/focus";
import {
  buildGlobalLayout,
  estimateGlobalVisibleCount,
  GLOBAL_ALL_SAFE_LIMIT,
  type GlobalLayoutEdge,
  type GlobalLayoutNode,
} from "../core/global";
import type { GraphIssue, KnowledgeGraph } from "../core/graph";
import {
  estimateTextWidth,
  inlineNodeWidth,
  nodeMetrics,
  nodeSizeFromTextWidth,
  type NodeSize,
} from "../core/node-style";
import { pickNodeInDirection, type NavDirection } from "../core/spatial-nav";
import { isInFolder } from "../core/paths";
import { planNodeDetach, planParentChange } from "../core/relation";
import { planSiblingMove } from "../core/order";
import {
  searchKnowledgeNodes,
  type KnowledgeSearchHit,
} from "../core/search";
import {
  NATIVE_LINK_DIRECTION_GLYPH,
  NATIVE_LINK_DIRECTION_LABEL,
  type NativeLinkDirection,
  type NativeLinkEntry,
} from "../core/native-links";
import {
  resolveNodeClickAction,
  resolveNoteOpenMode,
  type NoteOpenMode,
} from "../core/note-open";
import { filterExternalMarkdownPaths } from "../core/external-import";
import type KMindBrainPlugin from "../main";

const SVG_NS = "http://www.w3.org/2000/svg";
const ZOOM_MIN = 0.2;
const ZOOM_MAX = 2;
const ZOOM_STEP = 0.1;

type NodeKind = "center" | "parent" | "child" | "sibling" | "link" | "global";
type ViewMode = "focus" | "global";
type GlobalLevel = 2 | 3 | "all";

const OPEN_MENU_ITEMS: { mode: NoteOpenMode; title: string }[] = [
  { mode: "reuse", title: "打开笔记" },
  { mode: "new-tab", title: "在新标签页打开" },
  { mode: "split-right", title: "在右侧分屏打开" },
  { mode: "split-down", title: "在下方分屏打开" },
];

const NODE_OPEN_HINT =
  "单击打开 · Shift+单击 多选\n" +
  "Ctrl/Cmd+单击 新标签页 · Ctrl/Cmd+Alt/Option+单击 右侧分屏 · 右键更多";

interface NodeRefs {
  parent: HTMLElement | null;
  center: HTMLElement | null;
  children: HTMLElement[];
  siblings: HTMLElement[];
  links: HTMLElement[];
}

interface ScrollSnapshot {
  key: string | null;
  left: number;
  top: number;
}

interface CanvasBuild {
  mapEl: HTMLElement;
  svgEl: SVGSVGElement;
  notice?: string;
}

interface ObsidianDragManagerLike {
  draggable?: unknown;
  getDraggable?: (event: DragEvent) => unknown;
}

interface ExternalFileDragPayload {
  type?: unknown;
  file?: unknown;
  files?: unknown;
}

interface InlineEditState {
  path: string;
  isNew: boolean;
  value: string;
  originalTitle: string;
}

interface ReorderDropIntent {
  parentPath: string;
  orderedPaths: string[];
  before: boolean;
  orientation: "vertical" | "horizontal";
}

interface CenterViewSnapshot {
  centerPath: string;
  mode: ViewMode;
  level: GlobalLevel;
  zoom: number;
  trayCollapsed: boolean;
  expandedZones: Set<string>;
  collapsedNodes: Set<string>;
}

function createDiv(cls: string, text?: string): HTMLDivElement {
  const el = document.createElement("div");
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

function createButton(cls: string, text: string): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = cls;
  el.textContent = text;
  return el;
}

export class KmbFocusView extends ItemView {
  private static readonly UNCLASSIFIED_DRAG_TYPE = "application/x-kmb-unclassified";
  private static readonly NODE_DRAG_TYPE = "application/x-kmb-node";
  private readonly plugin: KMindBrainPlugin;
  private selectedPaths = new Set<string>();
  private selectionAnchorPath: string | null = null;
  private inlineEdit: InlineEditState | null = null;
  private inlineCreateQueue: Promise<void> = Promise.resolve();
  private suppressInlineBlur = false;
  private globalEffectiveMaxDepth = Number.POSITIVE_INFINITY;
  private draggingUnclassifiedPath: string | null = null;
  private draggingNodePath: string | null = null;
  private draggingSubtreePaths = new Set<string>();
  private dragGhostEl: HTMLElement | null = null;
  private dragPreviewOverlayEl: SVGSVGElement | null = null;
  private dragPreviewLineEl: SVGPathElement | null = null;
  private measureCtx: CanvasRenderingContext2D | null = null;
  private measureFontFamily: string | null = null;
  private trayCollapsed = false;
  private trayEl: HTMLElement | null = null;
  private readonly subViewStack: CenterViewSnapshot[] = [];
  private readonly expandedZones = new Set<string>();
  private readonly collapsedNodes = new Set<string>();

  private searchQuery = "";
  private searchExpanded = false;
  private searchActiveIndex = 0;
  private searchResults: KnowledgeSearchHit[] = [];
  private searchTotal = 0;
  private searchComposing = false;
  private searchInputEl: HTMLInputElement | null = null;
  private searchResultsEl: HTMLElement | null = null;

  private mode: ViewMode = "focus";
  private level: GlobalLevel = 2;
  private zoom = 1;

  private resizeObserver: ResizeObserver | null = null;
  private observedScrollEl: HTMLElement | null = null;
  private connectorFrame: number | null = null;
  private renderToken = 0;
  private centeredKey: string | null = null;
  private currentKey: string | null = null;
  private currentCenterPath: string | null = null;
  private pendingAnchor: { path: string; clientX: number; clientY: number } | null = null;

  private mapEl: HTMLElement | null = null;
  private scrollEl: HTMLElement | null = null;
  private sizerEl: HTMLElement | null = null;
  private zoomBoxEl: HTMLElement | null = null;
  private connectorEl: SVGSVGElement | null = null;

  private nodeRefs: NodeRefs = {
    parent: null,
    center: null,
    children: [],
    siblings: [],
    links: [],
  };
  private globalRefs = new Map<string, HTMLElement>();
  private globalEdges: GlobalLayoutEdge[] = [];

  private zoomLabelEl: HTMLElement | null = null;
  private zoomOutBtn: HTMLButtonElement | null = null;
  private zoomInBtn: HTMLButtonElement | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: KMindBrainPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return KMB_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "K-Mind-Brain";
  }

  override getIcon(): string {
    return KMB_ICON;
  }

  override async onOpen(): Promise<void> {
    this.contentEl.addClass("kmb-view");
    this.contentEl.setAttribute("tabindex", "-1");
    this.addAction("settings", "打开 K-Mind-Brain 设置", () => this.plugin.openSettings());
    this.registerDomEvent(this.contentEl, "click", (event) => this.onContentClick(event as MouseEvent));
    this.registerDomEvent(this.contentEl, "dragover", (event) =>
      this.onContentDragOver(event as DragEvent)
    );
    this.registerDomEvent(this.contentEl, "dragleave", (event) =>
      this.onContentDragLeave(event as DragEvent)
    );
    this.registerDomEvent(this.contentEl, "drop", (event) => this.onContentDrop(event as DragEvent));
    this.registerDomEvent(this.contentEl, "keydown", (event) =>
      this.onViewKeydown(event as KeyboardEvent)
    );
    this.registerDomEvent(
      this.contentEl.ownerDocument,
      "pointerdown",
      (event) => this.onDocumentPointerDown(event as PointerEvent)
    );
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.mapEl) return;
        this.syncCanvasGeometry();
        this.scheduleConnectors();
        this.ensureViewportAligned();
      });
      this.resizeObserver.observe(this.contentEl);
    }
    this.refresh();
  }

  private onContentClick(event: MouseEvent): void {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (!target) return;
    if (!target.closest(".kmb-node, .kmb-tray-item, button, input, .kmb-issues-panel")) {
      if (this.selectedPaths.size > 0) {
        this.selectedPaths.clear();
        this.selectionAnchorPath = null;
        this.updateSelection();
      }
      this.contentEl.focus({ preventScroll: true });
    }
  }

  /** 文件列表拖入知识区外笔记：空白处不落数据，但吞掉默认拖放并显示空托盘。 */
  private onContentDragOver(event: DragEvent): void {
    if (this.readExternalDropPaths(event).length === 0) return;
    this.setTrayDragVisible(true);
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    this.clearDropTargets();
    this.clearDragPreview();
  }

  private onContentDragLeave(event: DragEvent): void {
    const related = event.relatedTarget;
    if (related instanceof Node && this.contentEl.contains(related)) return;
    if (this.draggingNodePath || this.draggingUnclassifiedPath) return;
    this.clearDropTargets();
    this.clearDragPreview();
    this.setTrayDragVisible(false);
  }

  private onContentDrop(event: DragEvent): void {
    if (event.defaultPrevented) return;
    if (this.readExternalDropPaths(event).length === 0) return;
    event.preventDefault();
    this.endDragVisuals();
  }

  /** 点击视图外部收起搜索结果，但保留输入内容，再次聚焦可重新展开。 */
  private onDocumentPointerDown(event: PointerEvent): void {
    if (!this.searchExpanded) return;
    const target = event.target instanceof Node ? event.target : null;
    const searchEl = this.searchEl();
    if (searchEl && target && searchEl.contains(target)) return;
    this.searchExpanded = false;
    this.renderSearchResults();
  }

  private searchEl(): HTMLElement | null {
    return this.searchInputEl?.closest<HTMLElement>(".kmb-search") ?? null;
  }

  /** 视图内按 / 聚焦顶部搜索（输入法 / 修饰键 / 模态框不抢键）。 */
  private onViewKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest("input, textarea, [contenteditable='true'], select")) return;
    if (this.contentEl.ownerDocument.querySelector(".modal-container")) return;

    const inOverlayControls = !!target?.closest(".kmb-top, .kmb-tray");
    const plainKey = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    if (!inOverlayControls && plainKey) {
      const direction: NavDirection | null =
        event.key === "ArrowUp"
          ? "up"
          : event.key === "ArrowDown"
            ? "down"
            : event.key === "ArrowLeft"
              ? "left"
              : event.key === "ArrowRight"
                ? "right"
                : null;
      if (direction) {
        event.preventDefault();
        event.stopPropagation();
        this.moveSelectionByDirection(direction);
        return;
      }
    }

    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      return;
    }
    if (!this.searchInputEl) return;
    event.preventDefault();
    event.stopPropagation();
    this.searchInputEl.focus();
    this.searchInputEl.select();
    if (this.searchQuery.trim().length > 0) {
      this.searchExpanded = true;
      this.renderSearchResults();
    }
  }

  override async onClose(): Promise<void> {
    this.renderToken += 1;
    this.endDragVisuals();
    this.searchInputEl = null;
    this.searchResultsEl = null;
    this.trayEl = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.observedScrollEl = null;
    this.currentKey = null;
    this.currentCenterPath = null;
    this.centeredKey = null;
    this.pendingAnchor = null;
    if (this.connectorFrame !== null) {
      window.cancelAnimationFrame(this.connectorFrame);
      this.connectorFrame = null;
    }
  }

  refresh(): void {
    this.render();
  }

  selectPath(path: string | null): void {
    this.selectedPaths = path && this.plugin.graph.has(path) ? new Set([path]) : new Set();
    this.selectionAnchorPath = path && this.selectedPaths.has(path) ? path : null;
    this.updateSelection();
    if (!path) return;
    if (this.contentEl.querySelector(".kmb-node.is-selected")) return;
    this.revealSelected(path);
  }

  // ── 节点内联命名 / F1 连续新建 / F2 重命名 / 方向键选择 ───────────────

  private currentSelectionAnchor(): string | null {
    const path = this.selectionAnchorPath;
    if (!path) return null;
    if (!this.selectedPaths.has(path) || !this.plugin.graph.has(path)) return null;
    return path;
  }

  private nodeElement(path: string): HTMLElement | null {
    return (
      Array.from(this.contentEl.querySelectorAll<HTMLElement>(".kmb-node")).find(
        (el) => el.dataset.path === path
      ) ?? null
    );
  }

  /** 判断当前视图里能否在 path 下新建子节点；层级上限造成的“最外层”直接阻止。 */
  private canAddChildFromCurrentView(
    path: string
  ): { ok: boolean; message?: string } {
    const graph = this.plugin.graph;
    const center = this.plugin.getCenterPath();
    if (!graph.has(path)) return { ok: false, message: "父节点已不在知识区" };
    if (!center || !graph.has(center)) {
      return { ok: false, message: "还没有可用的当前中心节点" };
    }
    if (this.mode === "focus") {
      const model = buildFocusModel(graph, center);
      if (!model) return { ok: false, message: "当前中心节点不存在" };
      if (path === center || path === model.parent) return { ok: true };
      return {
        ok: false,
        message: "该节点在当前视图的最外层，先把它设为中心后再新建子节点",
      };
    }
    const lineage = graph.getLineage(path);
    const centerIndex = lineage.indexOf(center);
    if (centerIndex < 0) {
      return { ok: false, message: "该节点不是当前中心的子节点，先把它设为中心后再新建" };
    }
    const depth = lineage.length - 1 - centerIndex;
    if (depth >= this.globalEffectiveMaxDepth) {
      return {
        ok: false,
        message: "该节点在当前最外层，先把它设为中心（或提高层级）后再新建子节点",
      };
    }
    return { ok: true };
  }

  /** F1：立即在选中节点（无选中则当前中心）下创建子节点，并在节点内等待命名。 */
  beginInlineCreateFromF1(): void {
    const anchor = this.currentSelectionAnchor() ?? this.plugin.getCenterPath();
    if (!anchor || !this.plugin.graph.has(anchor)) {
      new Notice("K-Mind-Brain：还没有可用的父节点", 3000);
      return;
    }
    const gate = this.canAddChildFromCurrentView(anchor);
    if (!gate.ok) {
      new Notice(`K-Mind-Brain：${gate.message}`, 3400);
      return;
    }
    this.inlineCreateQueue = this.inlineCreateQueue
      .then(() => this.runInlineCreate(anchor))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        new Notice(`K-Mind-Brain：新建节点失败（${message}）`, 4000);
      });
  }

  private async runInlineCreate(anchorPath: string): Promise<void> {
    let parentPath = anchorPath;
    if (this.inlineEdit) {
      const previous = this.inlineEdit;
      const committed = await this.commitInlineEdit(false);
      if (
        !previous.isNew &&
        committed &&
        previous.path === anchorPath &&
        this.plugin.graph.has(committed)
      ) {
        parentPath = committed;
      }
    }
    if (!this.plugin.graph.has(parentPath)) {
      new Notice("K-Mind-Brain：父节点已不在知识区", 3400);
      return;
    }
    const gate = this.canAddChildFromCurrentView(parentPath);
    if (!gate.ok) {
      new Notice(`K-Mind-Brain：${gate.message}`, 3400);
      return;
    }
    if (this.mode === "global") this.collapsedNodes.delete(parentPath);

    const result = await this.plugin.createInlineChild(parentPath);
    if (!result.ok || !result.path) {
      new Notice(`K-Mind-Brain：${result.message ?? "新建节点失败"}`, 4000);
      return;
    }
    if (this.mode === "focus") {
      const center = this.plugin.getCenterPath();
      const model = center ? buildFocusModel(this.plugin.graph, center) : null;
      if (center && model) {
        if (model.children.includes(result.path)) this.expandedZones.add(`${center}:children`);
        else if (model.siblings.includes(result.path)) this.expandedZones.add(`${center}:siblings`);
      }
    }
    this.inlineEdit = {
      path: result.path,
      isNew: true,
      value: "",
      originalTitle: this.plugin.graph.get(result.path)?.title ?? "未命名",
    };
    this.render();
    this.focusInlineInput(false);
  }

  private beginInlineRenameSelected(): void {
    if (this.inlineEdit) return;
    const path = this.currentSelectionAnchor() ?? this.plugin.getCenterPath();
    if (!path || !this.plugin.graph.has(path)) return;
    const title = this.plugin.graph.get(path)?.title ?? path;
    this.selectedPaths = new Set([path]);
    this.selectionAnchorPath = path;
    this.updateSelection();
    this.inlineEdit = {
      path,
      isNew: false,
      value: title,
      originalTitle: title,
    };
    this.render();
    this.focusInlineInput(true);
  }

  /** Obsidian 的 F2（workspace:edit-file-title）被转发到视图内时进入节点内联重命名。 */
  beginInlineRenameFromF2(): void {
    const active = this.contentEl.ownerDocument.activeElement;
    if (!(active instanceof HTMLElement) || !this.contentEl.contains(active)) return;
    if (
      active.closest(
        "input, textarea, [contenteditable='true'], select, .kmb-top, .kmb-tray"
      )
    ) {
      return;
    }
    this.beginInlineRenameSelected();
  }

  private focusInlineInput(selectAll: boolean): void {
    const request = (): void => {
      if (!this.inlineEdit) return;
      const input = this.contentEl.querySelector<HTMLInputElement>(".kmb-node-input");
      if (!input) return;
      input.focus({ preventScroll: true });
      if (selectAll) input.select();
      input
        .closest<HTMLElement>(".kmb-node")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    window.requestAnimationFrame(() => window.requestAnimationFrame(request));
  }

  private async commitInlineEdit(restoreFocus: boolean): Promise<string | null> {
    const edit = this.inlineEdit;
    if (!edit) return null;
    const wasSelected = this.selectedPaths.has(edit.path);
    const wasAnchor = this.selectionAnchorPath === edit.path;
    const otherSelected = new Set(
      [...this.selectedPaths].filter((path) => path !== edit.path)
    );
    this.inlineEdit = null;
    const value = edit.value.trim();
    let finalPath = edit.path;
    if (value.length > 0 && value !== edit.originalTitle) {
      const result = await this.plugin.renameInlineNode(edit.path, value);
      if (result.ok && result.path) {
        finalPath = result.path;
      } else if (result.message) {
        new Notice(`K-Mind-Brain：${result.message}`, 4000);
      }
    }
    if (!edit.isNew) {
      // rename 期间插件刷新可能先按旧路径清理选择；只要用户没有另行改选，就把选择迁移到新路径。
      const selectionUnchanged =
        this.selectedPaths.size === otherSelected.size &&
        [...this.selectedPaths].every((path) => otherSelected.has(path));
      if (selectionUnchanged) {
        if (wasSelected) this.selectedPaths.add(finalPath);
        if (wasAnchor) this.selectionAnchorPath = finalPath;
      }
    }
    this.render();
    if (restoreFocus && !this.inlineEdit) this.contentEl.focus({ preventScroll: true });
    return finalPath;
  }

  private cancelInlineEdit(): void {
    if (!this.inlineEdit) return;
    this.inlineEdit = null;
    this.render();
    this.contentEl.focus({ preventScroll: true });
  }

  private moveSelectionByDirection(direction: NavDirection): void {
    const hadSelection = this.currentSelectionAnchor() !== null;
    let anchorPath = this.currentSelectionAnchor();
    let anchorEl = anchorPath ? this.nodeElement(anchorPath) : null;
    if (!anchorEl) {
      anchorPath = this.plugin.getCenterPath();
      anchorEl = anchorPath ? this.nodeElement(anchorPath) : null;
    }
    if (!anchorEl) return;
    const anchorRect = anchorEl.getBoundingClientRect();
    if (anchorRect.width <= 0 || anchorRect.height <= 0) return;
    const candidates = Array.from(this.contentEl.querySelectorAll<HTMLElement>(".kmb-node"))
      .filter((el) => {
        const path = el.dataset.path;
        if (!path || el === anchorEl || !this.plugin.graph.has(path)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          path: el.dataset.path as string,
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        };
      });
    const next = pickNodeInDirection(
      {
        x: anchorRect.left + anchorRect.width / 2,
        y: anchorRect.top + anchorRect.height / 2,
      },
      candidates,
      direction
    );
    if (!next) {
      if (!hadSelection && anchorPath) this.selectNodeForNavigation(anchorPath);
      return;
    }
    this.selectNodeForNavigation(next.path);
  }

  private selectNodeForNavigation(path: string): void {
    this.selectedPaths = new Set([path]);
    this.selectionAnchorPath = path;
    this.updateSelection();
    this.nodeElement(path)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  isVisible(): boolean {
    return (
      this.contentEl.isConnected &&
      this.contentEl.getClientRects().length > 0 &&
      this.contentEl.clientWidth > 0 &&
      this.contentEl.clientHeight > 0
    );
  }

  private viewKey(centerPath: string): string {
    return `${this.mode}|${centerPath}${this.mode === "global" ? `|${this.level}` : ""}`;
  }

  private captureScrollState(): ScrollSnapshot | null {
    if (!this.scrollEl) return null;
    return {
      key: this.centeredKey,
      left: this.scrollEl.scrollLeft,
      top: this.scrollEl.scrollTop,
    };
  }

  private resetCanvasRefs(): void {
    if (this.resizeObserver && this.observedScrollEl) {
      this.resizeObserver.unobserve(this.observedScrollEl);
      this.observedScrollEl = null;
    }
    this.mapEl = null;
    this.scrollEl = null;
    this.sizerEl = null;
    this.zoomBoxEl = null;
    this.connectorEl = null;
    this.nodeRefs = { parent: null, center: null, children: [], siblings: [], links: [] };
    this.globalRefs = new Map();
    this.globalEdges = [];
    this.trayEl = null;
    this.searchInputEl = null;
    this.searchResultsEl = null;
    this.zoomLabelEl = null;
    this.zoomOutBtn = null;
    this.zoomInBtn = null;
    this.currentKey = null;
    this.currentCenterPath = null;
  }

  private render(): void {
    const previous = this.captureScrollState();
    this.renderToken += 1;
    const token = this.renderToken;

    const content = this.contentEl;
    this.suppressInlineBlur = true;
    content.empty();
    this.suppressInlineBlur = false;
    content.addClass("kmb-view");
    this.resetCanvasRefs();
    const rootEl = createDiv("kmb-root");
    content.append(rootEl);

    if (!this.plugin.isGraphReady()) {
      rootEl.append(
        this.buildSetupState("正在读取知识区…", "K-Mind-Brain 正在建立结构索引，请稍候。", [])
      );
      return;
    }

    const folder = this.plugin.getKnowledgeFolder();
    const folderEntry = this.app.vault.getAbstractFileByPath(folder);
    if (!(folderEntry instanceof TFolder)) {
      rootEl.append(
        this.buildSetupState(
          "找不到知识区文件夹",
          `设置中的知识区文件夹是「${folder}」，但 Vault 里没有这个文件夹。请先在 Obsidian 里创建它，或在设置中改到已有文件夹。`,
          [{ label: "打开设置", onClick: () => this.plugin.openSettings(), primary: true }]
        )
      );
      return;
    }

    const rootPath = this.plugin.getRootPath();
    if (!this.plugin.graph.has(rootPath)) {
      const rootInsideFolder = isInFolder(rootPath, folder);
      rootEl.append(
        rootInsideFolder
          ? this.buildSetupState(
              "找不到根笔记",
              `根笔记应为「${rootPath}」。可以创建它，或在设置中改用别的笔记作为根。`,
              [
                {
                  label: "创建根笔记",
                  onClick: () => void this.plugin.createRootNote(),
                  primary: true,
                },
                { label: "打开设置", onClick: () => this.plugin.openSettings() },
              ]
            )
          : this.buildSetupState(
              "根笔记不在知识区内",
              `根笔记「${rootPath}」不在知识区文件夹「${folder}」内。请在设置中改到知识区内的笔记，或清空使用默认根笔记。`,
              [{ label: "打开设置", onClick: () => this.plugin.openSettings(), primary: true }]
            )
      );
      return;
    }

    const centerPath = this.plugin.getCenterPath();
    if (!centerPath) {
      rootEl.append(
        this.buildSetupState("还没有中心节点", "先选择一个知识区笔记作为中心。", [
          { label: "打开设置", onClick: () => this.plugin.openSettings() },
        ])
      );
      return;
    }

    const graph = this.plugin.graph;
    const model = buildFocusModel(graph, centerPath);
    if (!model) {
      rootEl.append(
        this.buildSetupState("中心节点不存在", "它可能已被移动或删除。", [
          { label: "打开设置", onClick: () => this.plugin.openSettings() },
        ])
      );
      return;
    }
    for (const path of [...this.selectedPaths]) {
      if (!graph.has(path)) this.selectedPaths.delete(path);
    }
    if (this.selectionAnchorPath && !this.selectedPaths.has(this.selectionAnchorPath)) {
      this.selectionAnchorPath =
        this.selectedPaths.size > 0
          ? [...this.selectedPaths][this.selectedPaths.size - 1]
          : null;
    }
    if (this.inlineEdit && !graph.has(this.inlineEdit.path)) {
      this.inlineEdit = null;
    }
    const linkItems = this.mode === "focus" ? this.plugin.getLinkZoneItems(model.center) : [];

    rootEl.append(this.buildTopBar(graph, model));

    const body = createDiv("kmb-body");
    rootEl.append(body);

    if (this.mode === "focus") {
      const hasContent =
        model.parent !== null ||
        model.children.length > 0 ||
        model.siblings.length > 0 ||
        linkItems.length > 0;
      if (!hasContent) {
        body.append(
          createDiv(
            "kmb-focus-hint",
            "还没有父 / 子 / 兄弟结构连接，也没有知识区内的 Obsidian 出链 / 入链。"
          )
        );
      }
    } else if (graph.getChildren(model.center).length === 0) {
      body.append(createDiv("kmb-focus-hint", "当前中心没有下级节点；全局视图只显示当前中心及其下级。"));
    }

    const built =
      this.mode === "focus"
        ? this.buildFocusCanvas(model, linkItems)
        : this.buildGlobalCanvas(model.center);

    if (built.notice) {
      body.append(createDiv("kmb-global-limit-hint", built.notice));
    }
    const scrollEl = createDiv("kmb-focus-scroll");
    const sizerEl = createDiv("kmb-canvas-sizer");
    const zoomBoxEl = createDiv("kmb-canvas-zoom");
    zoomBoxEl.append(built.mapEl);
    sizerEl.append(zoomBoxEl);
    scrollEl.append(sizerEl);
    body.append(scrollEl);

    const tray = this.buildUnclassifiedTray(graph);
    body.append(tray);

    this.scrollEl = scrollEl;
    this.sizerEl = sizerEl;
    this.zoomBoxEl = zoomBoxEl;
    this.mapEl = built.mapEl;
    this.connectorEl = built.svgEl;
    this.currentKey = this.viewKey(model.center);
    this.currentCenterPath = model.center;
    if (this.resizeObserver) {
      this.resizeObserver.observe(scrollEl);
      this.observedScrollEl = scrollEl;
    }

    this.syncCanvasGeometry();
    this.updateZoomControls();
    this.scheduleConnectors();

    const key = this.currentKey;
    window.requestAnimationFrame(() => {
      if (this.renderToken !== token) return;
      const scroll = this.scrollEl;
      if (!scroll) return;
      const hasSize = scroll.clientWidth > 0 && scroll.clientHeight > 0;
      const anchor = this.pendingAnchor;
      this.pendingAnchor = null;
      if (!hasSize) {
        // 视图隐藏 / 侧栏折叠时不记录“已对准”，等 ResizeObserver 看到尺寸后补做。
        this.centeredKey = null;
        return;
      }
      let aligned = false;
      if (anchor) {
        const el = this.globalRefs.get(anchor.path);
        if (el) {
          const rect = el.getBoundingClientRect();
          scroll.scrollLeft += rect.left + rect.width / 2 - anchor.clientX;
          scroll.scrollTop += rect.top + rect.height / 2 - anchor.clientY;
          aligned = true;
        }
      }
      if (!aligned && previous && previous.key === key) {
        scroll.scrollLeft = previous.left;
        scroll.scrollTop = previous.top;
        aligned = true;
      }
      if (!aligned) {
        this.centerViewportOn(model.center);
      }
      // 只有滚动位置真正应用后才更新 key；否则在 rAF 之前再次 render 时，
      // 会把尚未对齐的 scroll（通常是 0,0）误当成“上次已对齐的滚动位置”而恢复。
      this.centeredKey = key;
    });
    if (this.inlineEdit) this.focusInlineInput(false);
  }

  /** 视图从隐藏 / 零尺寸恢复可见，或首次拿到尺寸时，补做一次预期的视口对准。 */
  private ensureViewportAligned(): void {
    const scroll = this.scrollEl;
    const centerPath = this.currentCenterPath;
    const key = this.currentKey;
    if (!scroll || !centerPath || !key) return;
    if (scroll.clientWidth <= 0 || scroll.clientHeight <= 0) return;
    if (this.centeredKey === key) return;
    this.centerViewportOn(centerPath);
    this.centeredKey = key;
  }

  // ── 固定画布 / 缩放 / 顶栏 ──────────────────────────────────────────────
  private syncCanvasGeometry(): void {
    const map = this.mapEl;
    const sizer = this.sizerEl;
    const zoomBox = this.zoomBoxEl;
    const scroll = this.scrollEl;
    if (!map || !sizer || !zoomBox || !scroll) return;
    const baseWidth = map.offsetWidth;
    const baseHeight = map.offsetHeight;
    if (baseWidth <= 0 || baseHeight <= 0) return;

    const scaledWidth = baseWidth * this.zoom;
    const scaledHeight = baseHeight * this.zoom;
    map.style.transform = `scale(${this.zoom})`;
    zoomBox.style.width = `${scaledWidth}px`;
    zoomBox.style.height = `${scaledHeight}px`;
    sizer.style.width = `${Math.max(scaledWidth, scroll.clientWidth)}px`;
    sizer.style.height = `${Math.max(scaledHeight, scroll.clientHeight)}px`;
  }

  private changeZoom(delta: number): void {
    const next = Math.round(
      Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, this.zoom + delta)) * 100
    ) / 100;
    if (Math.abs(next - this.zoom) < 0.001) return;

    const scroll = this.scrollEl;
    const map = this.mapEl;
    if (!scroll || !map) {
      this.zoom = next;
      this.syncCanvasGeometry();
      this.updateZoomControls();
      return;
    }

    const oldZoom = this.zoom;
    const oldMapRect = map.getBoundingClientRect();
    const oldScrollRect = scroll.getBoundingClientRect();
    const baseCenterX =
      (oldScrollRect.left + scroll.clientWidth / 2 - oldMapRect.left) / oldZoom;
    const baseCenterY =
      (oldScrollRect.top + scroll.clientHeight / 2 - oldMapRect.top) / oldZoom;

    this.zoom = next;
    this.syncCanvasGeometry();
    const newMapRect = map.getBoundingClientRect();
    const newScrollRect = scroll.getBoundingClientRect();
    const deltaX =
      newMapRect.left + baseCenterX * this.zoom - (newScrollRect.left + scroll.clientWidth / 2);
    const deltaY =
      newMapRect.top + baseCenterY * this.zoom - (newScrollRect.top + scroll.clientHeight / 2);
    scroll.scrollLeft += deltaX;
    scroll.scrollTop += deltaY;
    this.updateZoomControls();
  }

  private updateZoomControls(): void {
    if (this.zoomLabelEl) {
      this.zoomLabelEl.textContent = `缩放 ${Math.round(this.zoom * 100)}%`;
    }
    if (this.zoomOutBtn) this.zoomOutBtn.disabled = this.zoom <= ZOOM_MIN + 0.001;
    if (this.zoomInBtn) this.zoomInBtn.disabled = this.zoom >= ZOOM_MAX - 0.001;
  }

  private buildTopBar(graph: KnowledgeGraph, model: FocusModel): HTMLElement {
    const top = createDiv("kmb-top");
    const left = createDiv("kmb-top-left");
    left.append(this.buildBreadcrumb(model));
    left.append(this.buildSearch());

    const rail = createDiv("kmb-side-rail");
    const centerNav = this.buildCenterNav();
    if (centerNav) rail.append(centerNav);
    rail.append(this.buildModeSwitch());

    if (graph.issues.length > 0) {
      const issuesButton = createButton("kmb-rail-btn kmb-issues-btn", "");
      issuesButton.title = `查看结构问题（${graph.issues.length}）`;
      issuesButton.setAttribute("aria-label", `查看结构问题（${graph.issues.length}）`);
      setIcon(issuesButton, "alert-triangle");
      issuesButton.append(createDiv("kmb-rail-badge", String(graph.issues.length)));
      const issuesPanel = this.buildIssuesPanel(graph.issues);
      issuesPanel.hidden = true;
      issuesButton.addEventListener("click", () => {
        issuesPanel.hidden = !issuesPanel.hidden;
      });
      rail.append(issuesButton);
      left.append(issuesPanel);
    }
    rail.append(this.buildShortcutHelp());
    rail.append(this.buildMoreControls());
    top.append(left, rail);
    return top;
  }

  private buildSearch(): HTMLElement {
    const wrap = createDiv("kmb-search");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "kmb-search-input";
    input.placeholder = "搜索标题 / 别名（/）";
    input.title = "搜索知识区内全部笔记的标题与别名（含未归类）";
    input.setAttribute("aria-label", "搜索知识区内笔记标题或别名");
    input.autocomplete = "off";
    input.value = this.searchQuery;
    const results = createDiv("kmb-search-results");
    results.setAttribute("role", "listbox");
    results.hidden = true;
    wrap.append(input, results);
    this.searchInputEl = input;
    this.searchResultsEl = results;

    input.addEventListener("input", () => {
      this.searchQuery = input.value;
      this.searchActiveIndex = 0;
      if (this.searchComposing) return;
      this.searchExpanded = this.searchQuery.trim().length > 0;
      this.renderSearchResults();
    });
    input.addEventListener("compositionstart", () => {
      this.searchComposing = true;
    });
    input.addEventListener("compositionend", () => {
      this.searchComposing = false;
      this.searchQuery = input.value;
      this.searchActiveIndex = 0;
      this.searchExpanded = this.searchQuery.trim().length > 0;
      this.renderSearchResults();
    });
    input.addEventListener("focus", () => {
      if (this.searchQuery.trim().length > 0) {
        this.searchExpanded = true;
        this.renderSearchResults();
      }
    });
    input.addEventListener("keydown", (event) => {
      this.onSearchKeydown(event);
    });
    this.renderSearchResults();
    return wrap;
  }

  private onSearchKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!this.searchExpanded || this.searchResults.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const count = this.searchResults.length;
      this.searchActiveIndex = (this.searchActiveIndex + delta + count) % count;
      this.updateSearchActive();
      return;
    }
    if (event.key === "Enter") {
      if (!this.searchExpanded || this.searchResults.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const hit =
        this.searchResults[this.searchActiveIndex] ?? this.searchResults[0];
      if (hit) void this.chooseSearchHit(hit.path, resolveNoteOpenMode(event));
      return;
    }
    if (event.key === "Escape") {
      const input = this.searchInputEl;
      if (this.searchExpanded) {
        event.preventDefault();
        event.stopPropagation();
        this.searchExpanded = false;
        this.renderSearchResults();
      } else if (input && input.value.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        this.searchQuery = "";
        input.value = "";
        this.searchActiveIndex = 0;
        this.renderSearchResults();
      }
    }
  }

  private renderSearchResults(): void {
    const container = this.searchResultsEl;
    if (!container) return;
    const q = this.searchQuery.trim();
    if (!this.searchExpanded || q.length === 0) {
      container.hidden = true;
      container.empty();
      this.searchResults = [];
      this.searchTotal = 0;
      return;
    }
    const result = searchKnowledgeNodes(this.plugin.graph, q, 50);
    this.searchResults = result.hits;
    this.searchTotal = result.totalMatches;
    container.empty();
    container.hidden = false;
    if (result.hits.length === 0) {
      this.searchActiveIndex = -1;
      container.append(createDiv("kmb-search-empty", "没有匹配的标题或别名"));
      return;
    }
    this.searchActiveIndex = Math.min(
      Math.max(this.searchActiveIndex, 0),
      result.hits.length - 1
    );
    result.hits.forEach((hit, index) => {
      const row = createButton(
        `kmb-search-result${index === this.searchActiveIndex ? " is-active" : ""}`,
        ""
      );
      row.dataset.path = hit.path;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(index === this.searchActiveIndex));
      const titleRow = createDiv("kmb-search-result-title", hit.title);
      if (hit.unclassified) {
        titleRow.append(createDiv("kmb-search-badge", "未归类"));
      }
      const pathRow = createDiv(
        "kmb-search-result-path",
        hit.path.replace(/\.md$/i, "")
      );
      row.append(titleRow, pathRow);
      row.addEventListener("click", (event) => {
        if (event.detail > 1) return;
        void this.chooseSearchHit(hit.path, resolveNoteOpenMode(event));
      });
      row.addEventListener("auxclick", (event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        void this.chooseSearchHit(hit.path, "new-tab");
      });
      container.append(row);
    });
    if (result.totalMatches > result.hits.length) {
      container.append(
        createDiv(
          "kmb-search-more",
          `共 ${result.totalMatches} 条，显示前 ${result.hits.length} 条`
        )
      );
    }
    this.scrollSearchActiveIntoView();
  }

  private updateSearchActive(): void {
    const container = this.searchResultsEl;
    if (!container) return;
    const rows = Array.from(
      container.querySelectorAll<HTMLElement>(".kmb-search-result")
    );
    rows.forEach((row, index) => {
      const active = index === this.searchActiveIndex;
      row.toggleClass("is-active", active);
      row.setAttribute("aria-selected", String(active));
    });
    this.scrollSearchActiveIntoView();
  }

  private scrollSearchActiveIntoView(): void {
    const container = this.searchResultsEl;
    if (!container) return;
    const row = container.querySelectorAll<HTMLElement>(".kmb-search-result")[
      this.searchActiveIndex
    ];
    row?.scrollIntoView({ block: "nearest" });
  }

  private async chooseSearchHit(
    path: string,
    openMode: NoteOpenMode = "reuse"
  ): Promise<void> {
    if (!this.plugin.graph.has(path)) return;
    const enterAsSubView = !this.plugin.graph.isConnectedToRoot(path);
    this.searchExpanded = false;
    this.searchQuery = "";
    this.searchActiveIndex = 0;
    this.searchResults = [];
    this.searchTotal = 0;
    if (this.searchInputEl) this.searchInputEl.value = "";
    this.renderSearchResults();
    if (enterAsSubView) {
      this.enterTrayView(path);
    } else {
      await this.plugin.setCenter(path);
    }
    await this.plugin.openNode(path, openMode);
  }

  private buildModeSwitch(): HTMLElement {
    const group = createDiv("kmb-rail-group kmb-mode-switch");
    const options: { mode: ViewMode; label: string; icon: string; title: string }[] = [
      {
        mode: "focus",
        label: "聚焦",
        icon: "target",
        title: "聚焦视图：父 / 子 / 兄弟 / Obsidian 链接四区",
      },
      {
        mode: "global",
        label: "全局",
        icon: "network",
        title: "全局视图：以当前中心为根的左右展开树",
      },
    ];
    for (const option of options) {
      const button = createButton(
        `kmb-rail-btn${this.mode === option.mode ? " is-active" : ""}`,
        ""
      );
      button.title = option.title;
      button.setAttribute("aria-label", option.label);
      button.setAttribute("aria-pressed", String(this.mode === option.mode));
      setIcon(button, option.icon);
      button.addEventListener("click", () => {
        if (this.mode === option.mode) return;
        this.mode = option.mode;
        this.render();
      });
      group.append(button);
    }
    return group;
  }

  private buildLevelSwitch(): HTMLElement {
    const group = createDiv("kmb-more-section kmb-level-switch");
    group.append(createDiv("kmb-more-title", "层级"));
    const options: { level: GlobalLevel; label: string; title: string }[] = [
      { level: 2, label: "2 层", title: "显示中心 + 向下 2 层" },
      { level: 3, label: "3 层", title: "显示中心 + 向下 3 层" },
      { level: "all", label: "全部", title: "显示全部下级（数量大时可能较慢）" },
    ];
    for (const option of options) {
      const button = createButton(
        `kmb-more-item${this.level === option.level ? " is-active" : ""}`,
        option.label
      );
      button.title = option.title;
      button.setAttribute("aria-pressed", String(this.level === option.level));
      button.addEventListener("click", () => {
        if (this.level === option.level) return;
        this.level = option.level;
        this.render();
      });
      group.append(button);
    }
    return group;
  }

  private buildZoomControls(): HTMLElement {
    const group = createDiv("kmb-more-section kmb-zoom-controls");
    const label = createDiv("kmb-more-title", `缩放 ${Math.round(this.zoom * 100)}%`);
    const zoomIn = createButton("kmb-more-item", "＋ 放大");
    zoomIn.title = "放大";
    zoomIn.setAttribute("aria-label", "放大");
    zoomIn.addEventListener("click", () => this.changeZoom(ZOOM_STEP));
    const out = createButton("kmb-more-item", "－ 缩小");
    out.title = "缩小";
    out.setAttribute("aria-label", "缩小");
    out.addEventListener("click", () => this.changeZoom(-ZOOM_STEP));
    group.append(label, zoomIn, out);
    this.zoomOutBtn = out;
    this.zoomLabelEl = label;
    this.zoomInBtn = zoomIn;
    return group;
  }

  /** 右侧「…」按钮：鼠标移入 / 键盘聚焦时展开缩放与层级。 */
  private buildMoreControls(): HTMLElement {
    const panel = createDiv("kmb-more-panel");
    panel.append(this.buildZoomControls());
    if (this.mode === "global") panel.append(this.buildLevelSwitch());
    return this.buildHoverPopover("more-horizontal", "缩放与层级", panel);
  }

  private buildShortcutHelp(): HTMLElement {
    const panel = createDiv("kmb-more-panel kmb-shortcut-panel");
    const list = createDiv("kmb-shortcut-list");
    const shortcuts: { keys: string; desc: string }[] = [
      { keys: "F1", desc: "新建子节点（连续按继续新建）" },
      { keys: "F2", desc: "重命名选中节点" },
      { keys: "Enter", desc: "提交节点名称" },
      { keys: "Esc", desc: "取消命名 / 收起" },
      { keys: "↑ ↓ ← →", desc: "移动选中节点" },
      { keys: "/", desc: "搜索标题 / 别名" },
      { keys: "Shift + 单击", desc: "多选节点" },
      { keys: "Ctrl/Cmd + 单击", desc: "新标签页打开" },
      { keys: "Ctrl/Cmd + Alt/Option + 单击", desc: "右侧分屏打开" },
      { keys: "双击", desc: "设为中心" },
    ];
    for (const shortcut of shortcuts) {
      const row = createDiv("kmb-shortcut-row");
      const keys = document.createElement("kbd");
      keys.className = "kmb-shortcut-keys";
      keys.textContent = shortcut.keys;
      row.append(keys, createDiv("kmb-shortcut-desc", shortcut.desc));
      list.append(row);
    }
    panel.append(list);
    return this.buildHoverPopover("keyboard", "快捷键", panel);
  }

  private buildHoverPopover(icon: string, label: string, panel: HTMLElement): HTMLElement {
    const wrap = createDiv("kmb-more");
    const trigger = createButton("kmb-rail-btn kmb-more-btn", "");
    trigger.title = label;
    trigger.setAttribute("aria-label", label);
    trigger.setAttribute("aria-haspopup", "true");
    trigger.setAttribute("aria-expanded", "false");
    setIcon(trigger, icon);
    wrap.append(trigger, panel);

    const setExpanded = (expanded: boolean): void => {
      trigger.setAttribute("aria-expanded", String(expanded));
    };
    wrap.addEventListener("mouseenter", () => setExpanded(true));
    wrap.addEventListener("mouseleave", () => setExpanded(false));
    wrap.addEventListener("focusin", () => setExpanded(true));
    wrap.addEventListener("focusout", (event) => {
      const next = event.relatedTarget;
      if (!(next instanceof Node) || !wrap.contains(next)) setExpanded(false);
    });
    wrap.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      const active = this.contentEl.ownerDocument.activeElement;
      if (active instanceof HTMLElement && wrap.contains(active)) active.blur();
    });
    return wrap;
  }

  private buildCenterNav(): HTMLElement | null {
    const center = this.plugin.getCenterPath();
    const root = this.plugin.getRootPath();
    if (!center) return null;
    const canGoBack = this.subViewStack.length > 0;
    const atRoot = center === root;
    if (!canGoBack && atRoot) return null;
    const group = createDiv("kmb-rail-group kmb-center-nav");
    if (canGoBack) {
      const back = createButton("kmb-rail-btn kmb-nav-btn kmb-rail-primary", "");
      back.title = "返回进入前的主视图";
      back.setAttribute("aria-label", "返回进入前的主视图");
      setIcon(back, "arrow-left");
      back.addEventListener("click", () => void this.returnFromSubView());
      group.append(back);
    }
    if (!atRoot) {
      const rootButton = createButton("kmb-rail-btn kmb-nav-btn", "");
      rootButton.title = "以根笔记为中心";
      rootButton.setAttribute("aria-label", "以根笔记为中心");
      setIcon(rootButton, "house");
      rootButton.addEventListener("click", () => void this.goToRootView());
      group.append(rootButton);
    }
    return group;
  }

  /** 从未归类托盘进入的视图是次级视图：先保存进入前的主视图状态。 */
  private enterTrayView(path: string): void {
    const center = this.plugin.getCenterPath();
    if (!center || center === path) {
      void this.plugin.setCenter(path);
      return;
    }
    this.subViewStack.push({
      centerPath: center,
      mode: this.mode,
      level: this.level,
      zoom: this.zoom,
      trayCollapsed: this.trayCollapsed,
      expandedZones: new Set(this.expandedZones),
      collapsedNodes: new Set(this.collapsedNodes),
    });
    void this.plugin.setCenter(path);
  }

  /** 次级视图“返回”：恢复进入托盘节点前的中心、模式、层数、缩放与折叠状态。 */
  private async returnFromSubView(): Promise<void> {
    const snapshot = this.subViewStack.pop();
    if (!snapshot) return;
    this.mode = snapshot.mode;
    this.level = snapshot.level;
    this.zoom = snapshot.zoom;
    this.trayCollapsed = snapshot.trayCollapsed;
    this.expandedZones.clear();
    for (const key of snapshot.expandedZones) this.expandedZones.add(key);
    this.collapsedNodes.clear();
    for (const node of snapshot.collapsedNodes) this.collapsedNodes.add(node);
    const target = this.plugin.graph.has(snapshot.centerPath)
      ? snapshot.centerPath
      : this.plugin.getRootPath();
    if (this.plugin.getCenterPath() === target) {
      this.render();
      return;
    }
    await this.plugin.setCenter(target);
  }

  /** “回到根”结束次级视图，直接回到主视图的根笔记。 */
  private async goToRootView(): Promise<void> {
    this.subViewStack.length = 0;
    const root = this.plugin.getRootPath();
    if (this.plugin.getCenterPath() === root) {
      this.render();
      return;
    }
    await this.plugin.setCenter(root);
  }

  private centerViewportOn(centerPath: string): void {
    const scroll = this.scrollEl;
    if (!scroll) return;
    const nodeEl =
      this.mode === "focus" ? this.nodeRefs.center : this.globalRefs.get(centerPath) ?? null;
    if (!nodeEl) return;
    const scrollRect = scroll.getBoundingClientRect();
    const nodeRect = nodeEl.getBoundingClientRect();
    const targetLeft =
      scroll.scrollLeft +
      nodeRect.left +
      nodeRect.width / 2 -
      (scrollRect.left + scroll.clientWidth / 2);
    const targetTop =
      scroll.scrollTop +
      nodeRect.top +
      nodeRect.height / 2 -
      (scrollRect.top + scroll.clientHeight / 2);
    scroll.scrollLeft = Math.max(0, targetLeft);
    scroll.scrollTop = Math.max(0, targetTop);
  }

  // ── 画布构建 ────────────────────────────────────────────────────────────
  private createEdgeSvg(): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.classList.add("kmb-focus-edges");
    svg.setAttribute("aria-hidden", "true");
    return svg;
  }

  /** 用与节点相同的字体测量标题宽度；没有 canvas 时退回保守估算。 */
  private measureTextWidth(title: string, isRoot: boolean): number {
    const metrics = nodeMetrics(isRoot);
    if (!this.measureCtx) {
      const doc = this.contentEl.ownerDocument;
      const canvas = doc.createElement("canvas");
      this.measureCtx = canvas.getContext("2d");
      this.measureFontFamily =
        getComputedStyle(this.contentEl).fontFamily || getComputedStyle(doc.body).fontFamily;
    }
    if (!this.measureCtx) return estimateTextWidth(title, metrics.fontSize);
    this.measureCtx.font = `${metrics.fontWeight} ${metrics.fontSize}px ${this.measureFontFamily}`;
    return this.measureCtx.measureText(title).width;
  }

  private nodeSizeFor(title: string, isRoot: boolean, path?: string): NodeSize {
    const size = nodeSizeFromTextWidth(this.measureTextWidth(title, isRoot), isRoot);
    if (path && this.inlineEdit?.path === path) {
      return { width: inlineNodeWidth(isRoot), height: size.height };
    }
    return size;
  }

  private buildFocusCanvas(model: FocusModel, linkItems: NativeLinkEntry[]): CanvasBuild {
    const graph = this.plugin.graph;
    const nodeWidth = (path: string, isRoot = false, extra = 0): number =>
      this.nodeSizeFor(graph.get(path)?.title ?? path, isRoot, path).width + extra;
    const centerWidth = nodeWidth(model.center, true);
    const parentWidth = model.parent ? nodeWidth(model.parent) : 0;
    const widestSibling = model.siblings.reduce(
      (max, path) => Math.max(max, nodeWidth(path)),
      0
    );
    const widestLink = linkItems.reduce((max, item) => Math.max(max, nodeWidth(item.path, false, 18)), 0);
    const widestChild = model.children.reduce((max, path) => Math.max(max, nodeWidth(path)), 0);
    const childColumns = Math.min(2, model.children.length);
    // 与 styles.css 中聚焦画布的列表间距 / 网格列间距 / 左右内边距保持一致。
    const childGap = 4;
    const gridGapX = 8;
    const mapPaddingX = 8;
    const childrenMinWidth = 300;
    const childrenListWidth =
      model.children.length > 0
        ? Math.max(childrenMinWidth, widestChild * childColumns + (childColumns - 1) * childGap)
        : 0;
    const canvasWidth = Math.ceil(
      Math.max(
        760,
        2 * Math.max(widestSibling, widestLink) +
          Math.max(centerWidth, parentWidth) +
          2 * gridGapX +
          2 * mapPaddingX +
          4,
        childrenListWidth + 2 * mapPaddingX + 4
      )
    );
    const mapEl = createDiv("kmb-focus-map kmb-canvas");
    mapEl.style.width = `${canvasWidth}px`;
    const svg = this.createEdgeSvg();
    mapEl.append(svg);
    this.nodeRefs = { parent: null, center: null, children: [], siblings: [], links: [] };

    if (model.parent) {
      const zone = createDiv("kmb-zone kmb-zone-parent");
      zone.append(createDiv("kmb-zone-label", "父"));
      const parentEl = this.createNode(model.parent, "parent");
      zone.append(parentEl);
      mapEl.append(zone);
      this.nodeRefs.parent = parentEl;
    }

    if (linkItems.length > 0) {
      const zone = createDiv("kmb-zone kmb-zone-links");
      const label = createDiv("kmb-zone-label", "链接");
      label.title = "→ 出链 · ← 入链 · ↔ 双向";
      zone.append(label);
      for (const el of this.appendLinkNodes(zone, model, linkItems)) {
        this.nodeRefs.links.push(el);
      }
      mapEl.append(zone);
    }

    if (model.siblings.length > 0) {
      const zone = createDiv("kmb-zone kmb-zone-siblings");
      zone.append(createDiv("kmb-zone-label", "兄弟"));
      for (const el of this.appendZoneNodes(zone, model, model.siblings, "siblings", "sibling")) {
        this.nodeRefs.siblings.push(el);
      }
      mapEl.append(zone);
    }

    const centerWrap = createDiv("kmb-center-wrap");
    const centerEl = this.createNode(model.center, "center");
    centerWrap.append(centerEl);
    mapEl.append(centerWrap);
    this.nodeRefs.center = centerEl;

    if (model.children.length > 0) {
      const zone = createDiv("kmb-zone kmb-zone-children");
      zone.append(createDiv("kmb-zone-label", "子"));
      for (const el of this.appendZoneNodes(zone, model, model.children, "children", "child")) {
        this.nodeRefs.children.push(el);
      }
      mapEl.append(zone);
      const childList = mapEl.querySelector<HTMLElement>(".kmb-zone-children .kmb-node-list");
      if (childList) {
        childList.style.maxWidth = `${Math.min(canvasWidth - 20, childrenListWidth)}px`;
      }
    }

    return { mapEl, svgEl: svg };
  }

  private buildGlobalCanvas(centerPath: string): CanvasBuild {
    const graph = this.plugin.graph;
    let effectiveLevel = this.level;
    let notice: string | undefined;
    if (this.level === "all") {
      const requestedCount = estimateGlobalVisibleCount(
        graph,
        centerPath,
        Number.POSITIVE_INFINITY,
        this.collapsedNodes
      );
      if (requestedCount > GLOBAL_ALL_SAFE_LIMIT) {
        const threeCount = estimateGlobalVisibleCount(graph, centerPath, 3, this.collapsedNodes);
        effectiveLevel = threeCount <= GLOBAL_ALL_SAFE_LIMIT ? 3 : 2;
        notice = `「全部」层节点过多（${requestedCount} 篇），已暂按 ${effectiveLevel} 层显示以保持流畅；可切到 2 层 / 3 层或双击节点切换中心。`;
      }
    }
    const maxDepth = effectiveLevel === "all" ? Number.POSITIVE_INFINITY : effectiveLevel;
    this.globalEffectiveMaxDepth = maxDepth;
    // 根 / 中心不可折叠：它至少会显示直接子节点（含根共 2 层）。
    this.collapsedNodes.delete(centerPath);
    const layout = buildGlobalLayout(graph, centerPath, {
      maxDepth,
      collapsed: this.collapsedNodes,
      measureNodeSize: (title, depth, path) => this.nodeSizeFor(title, depth === 0, path),
    });
    const mapEl = createDiv("kmb-global-map kmb-canvas");
    mapEl.style.width = `${layout.width}px`;
    mapEl.style.height = `${layout.height}px`;
    const svg = this.createEdgeSvg();
    mapEl.append(svg);
    this.globalRefs = new Map();
    this.globalEdges = layout.edges;

    for (const node of layout.nodes) {
      mapEl.append(this.buildGlobalNode(node));
    }
    return { mapEl, svgEl: svg, notice };
  }

  private buildGlobalNode(node: GlobalLayoutNode): HTMLElement {
    const wrapper = createDiv("kmb-global-node");
    wrapper.classList.add(`kmb-global-side-${node.side}`);
    wrapper.style.left = `${node.x - node.width / 2}px`;
    wrapper.style.top = `${node.y - node.height / 2}px`;
    wrapper.style.width = `${node.width}px`;
    wrapper.style.height = `${node.height}px`;
    wrapper.dataset.path = node.path;

    const button = this.createNode(
      node.path,
      "global",
      undefined,
      node.depth > 0 && this.canDragSubtree(node.path)
    );
    if (node.depth === 0) button.addClass("kmb-node-root");
    wrapper.append(button);
    this.globalRefs.set(node.path, button);

    if (node.depth > 0) wrapper.append(this.buildGlobalDot(node));

    return wrapper;
  }

  /** cBrain 风格圆点：内层实心 +/− 可切换；末端空心=无后代、实心=有后代但受层数上限限制。 */
  private buildGlobalDot(node: GlobalLayoutNode): HTMLElement {
    if (!node.hasChildren) {
      const dot = document.createElement("span");
      dot.className = "kmb-global-dot is-hollow";
      dot.title = "没有后代";
      dot.setAttribute("aria-hidden", "true");
      return dot;
    }
    if (!node.childrenEligible) {
      const dot = document.createElement("span");
      dot.className = "kmb-global-dot is-solid is-passive";
      dot.title = "还有后代；双击节点设为中心查看";
      dot.setAttribute("aria-hidden", "true");
      return dot;
    }
    const dot = createButton(
      `kmb-global-dot is-solid is-toggle${node.collapsed ? " is-collapsed" : ""}`,
      node.collapsed ? "+" : "−"
    );
    dot.title = node.collapsed ? "展开下级" : "折叠下级";
    dot.setAttribute("aria-label", dot.title);
    dot.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const button = this.globalRefs.get(node.path);
      if (button) {
        const rect = button.getBoundingClientRect();
        this.pendingAnchor = {
          path: node.path,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        };
      }
      if (this.collapsedNodes.has(node.path)) this.collapsedNodes.delete(node.path);
      else this.collapsedNodes.add(node.path);
      this.render();
    });
    return dot;
  }

  // ── 聚焦区 ──────────────────────────────────────────────────────────────
  private appendZoneNodes(
    zone: HTMLElement,
    model: FocusModel,
    paths: string[],
    zoneKey: "children" | "siblings",
    kind: NodeKind
  ): HTMLElement[] {
    const key = `${model.center}:${zoneKey}`;
    const limit = this.plugin.data.settings.areaLimit;
    const expanded = this.expandedZones.has(key);
    const visible = expanded ? paths : paths.slice(0, limit);
    const elements: HTMLElement[] = [];

    const list = createDiv(`kmb-node-list kmb-node-list-${zoneKey}`);
    for (const path of visible) {
      const el = this.createNode(path, kind);
      elements.push(el);
      list.append(el);
    }
    zone.append(list);
    this.appendMoreControl(zone, key, paths.length, limit, expanded);
    return elements;
  }

  private appendLinkNodes(
    zone: HTMLElement,
    model: FocusModel,
    items: NativeLinkEntry[]
  ): HTMLElement[] {
    const key = `${model.center}:links`;
    const limit = this.plugin.data.settings.areaLimit;
    const expanded = this.expandedZones.has(key);
    const visible = expanded ? items : items.slice(0, limit);
    const elements: HTMLElement[] = [];

    const list = createDiv("kmb-node-list kmb-node-list-links");
    for (const item of visible) {
      const el = this.createNode(item.path, "link", item.direction);
      elements.push(el);
      list.append(el);
    }
    zone.append(list);
    this.appendMoreControl(zone, key, items.length, limit, expanded);
    return elements;
  }

  private appendMoreControl(
    container: HTMLElement,
    key: string,
    total: number,
    limit: number,
    expanded: boolean
  ): void {
    if (total <= limit) return;
    if (!expanded) {
      const more = createButton("kmb-more-btn", `+${total - limit}`);
      more.title = "展开全部";
      more.addEventListener("click", () => {
        this.expandedZones.add(key);
        this.render();
      });
      container.append(more);
      return;
    }
    const less = createButton("kmb-more-btn", "收起");
    less.title = "收起到默认数量";
    less.addEventListener("click", () => {
      this.expandedZones.delete(key);
      this.render();
    });
    container.append(less);
  }

  private createNode(
    path: string,
    kind: NodeKind,
    direction?: NativeLinkDirection,
    draggableOverride?: boolean
  ): HTMLButtonElement {
    const node = this.plugin.graph.get(path);
    const button = createButton(`kmb-node kmb-node-${kind}`, "");
    button.dataset.path = path;
    if (node?.color) {
      button.dataset.color = node.color;
      button.style.setProperty("--kmb-node-bg", node.color);
      button.style.setProperty("--kmb-node-bg-center", node.color);
      button.style.setProperty("--kmb-node-fg", textColorForBackground(node.color));
      button.style.setProperty("--kmb-node-glow", hexToRgba(node.color, 0.28));
    }
    if (kind === "link" && direction) {
      button.addClass(`kmb-link-${direction}`);
      const badge = document.createElement("span");
      badge.className = "kmb-direction";
      badge.textContent = NATIVE_LINK_DIRECTION_GLYPH[direction];
      badge.title = NATIVE_LINK_DIRECTION_LABEL[direction];
      badge.setAttribute("aria-hidden", "true");
      button.append(badge);
    }
    const editingState = this.inlineEdit?.path === path ? this.inlineEdit : null;
    let editingInput: HTMLInputElement | null = null;
    if (editingState) {
      button.addClass("is-inline-editing");
      const input = document.createElement("input");
      input.type = "text";
      input.className = "kmb-node-input";
      input.value = editingState.value;
      input.placeholder = editingState.originalTitle;
      input.spellcheck = false;
      input.autocomplete = "off";
      input.setAttribute("aria-label", "节点名称");
      input.addEventListener("input", () => {
        if (this.inlineEdit === editingState) editingState.value = input.value;
      });
      input.addEventListener("keydown", (event) => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          void this.commitInlineEdit(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          this.cancelInlineEdit();
        }
      });
      input.addEventListener("click", (event) => event.stopPropagation());
      input.addEventListener("dblclick", (event) => event.stopPropagation());
      input.addEventListener("blur", () => {
        if (this.suppressInlineBlur) return;
        if (this.inlineEdit !== editingState || !input.isConnected) return;
        void this.commitInlineEdit(false);
      });
      button.append(input);
      editingInput = input;
    } else {
      const label = document.createElement("span");
      label.className = "kmb-node-label";
      label.textContent = node?.title ?? path;
      button.append(label);
    }
    const directionText =
      kind === "link" && direction ? `\n${NATIVE_LINK_DIRECTION_LABEL[direction]}` : "";
    if (this.selectedPaths.has(path)) button.addClass("is-selected");
    if (kind !== "global") {
      const hasChildren = this.plugin.graph.getChildren(path).length > 0;
      const dot = document.createElement("span");
      dot.className = `kmb-focus-dot ${hasChildren ? "is-solid" : "is-hollow"}`;
      dot.title = hasChildren ? "有下级笔记；双击节点设为中心查看" : "没有下级笔记";
      dot.setAttribute("aria-hidden", "true");
      button.append(dot);
    }
    // 链接区节点只用于跳转；当前中心、根及它的祖先不可拖（会把中心卷走）；其余结构节点可拖整棵子树。
    const draggable =
      !editingState && kind !== "link" && (draggableOverride ?? this.canDragSubtree(path));
    button.draggable = draggable;
    if (draggable) button.addClass("is-draggable");

    const issues = this.plugin.graph.getIssuesFor(path);
    if (issues.length > 0) button.addClass("has-issue");
    const issueText =
      issues.length > 0
        ? `\n${issues.map((issue) => `· ${issue.message}`).join("\n")}`
        : "";
    button.title = `${path}${directionText}${issueText}\n${NODE_OPEN_HINT}`;

    button.addEventListener("click", (event) => {
      if (editingInput) {
        event.preventDefault();
        event.stopPropagation();
        editingInput.focus();
        return;
      }
      if (event.detail > 1) return;
      const action = resolveNodeClickAction(event);
      if (action === "select") {
        event.preventDefault();
        this.toggleSelectedPath(path);
        return;
      }
      if (action !== "reuse") event.preventDefault();
      this.selectedPaths = new Set([path]);
      this.selectionAnchorPath = path;
      this.updateSelection();
      void this.plugin.openNode(path, action);
    });
    button.addEventListener("dblclick", (event) => {
      if (editingInput) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      this.selectedPaths = new Set([path]);
      this.selectionAnchorPath = path;
      void this.plugin.setCenter(path);
    });
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openNodeMenu(event, path);
    });
    button.addEventListener("auxclick", (event) => {
      if (editingInput) return;
      if (event.button !== 1) return;
      event.preventDefault();
      void this.plugin.openNode(path, "new-tab");
    });
    if (draggable) {
      button.addEventListener("dragstart", (event) => {
        if (!this.beginDrag(event, path, "node", button)) return;
        button.addClass("is-dragging");
      });
      button.addEventListener("dragend", () => {
        this.endDragVisuals();
      });
    }
    button.addEventListener("dragover", (event) => {
      if (this.hasNodeDrag(event)) {
        const dragged = this.readDraggedNode(event);
        if (!dragged) return;
        const reorder = this.resolveReorderIntent(event, dragged, path, button, kind);
        if (reorder) {
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          this.showInsertionPreview(button, reorder.before, reorder.orientation);
          return;
        }
        if (!this.canAcceptParentDrop(dragged, path)) {
          if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
          this.clearDropTargets();
          this.clearDragPreview();
          return;
        }
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        this.showParentDropPreview(event, button, path);
        return;
      }
      const external = this.readExternalDropPaths(event);
      if (external.length === 0) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      this.setTrayDragVisible(true);
      this.showParentDropPreview(event, button, path);
    });
    button.addEventListener("dragleave", (event) => {
      const related = event.relatedTarget;
      if (related instanceof Node && button.contains(related)) return;
      button.removeClass("is-drop-target");
      this.clearDragPreview();
    });
    button.addEventListener("drop", (event) => {
      if (this.hasNodeDrag(event)) {
        const dragged = this.readDraggedNode(event);
        if (!dragged) return;
        const reorder = this.resolveReorderIntent(event, dragged, path, button, kind);
        if (reorder) {
          event.preventDefault();
          this.endDragVisuals();
          void this.plugin.reorderSiblings(reorder.parentPath, reorder.orderedPaths);
          return;
        }
        if (!this.canAcceptParentDrop(dragged, path)) {
          this.clearDropTargets();
          this.clearDragPreview();
          return;
        }
        event.preventDefault();
        this.endDragVisuals();
        void this.plugin.moveNodeToParent(dragged, path).then((ok) => {
          if (ok) this.revealSelected(dragged);
        });
        return;
      }
      const external = this.readExternalDropPaths(event);
      if (external.length === 0) return;
      event.preventDefault();
      this.endDragVisuals();
      void this.plugin.importExternalNotes(external, path);
    });
    return button;
  }

  private updateSelection(): void {
    for (const el of Array.from(this.contentEl.querySelectorAll<HTMLElement>(".kmb-node"))) {
      el.toggleClass("is-selected", !!el.dataset.path && this.selectedPaths.has(el.dataset.path));
    }
  }

  private toggleSelectedPath(path: string): void {
    if (this.selectedPaths.has(path)) {
      this.selectedPaths.delete(path);
      if (this.selectionAnchorPath === path) {
        this.selectionAnchorPath =
          this.selectedPaths.size > 0
            ? [...this.selectedPaths][this.selectedPaths.size - 1]
            : null;
      }
    } else {
      this.selectedPaths.add(path);
      this.selectionAnchorPath = path;
    }
    this.updateSelection();
  }

  /** F04 成功后，若目标节点因 +N / 折叠 / 层数上限没有渲染，尽量展开到可见。 */
  private revealSelected(path: string): void {
    const centerPath = this.plugin.getCenterPath();
    if (!path || !centerPath) return;
    const graph = this.plugin.graph;
    if (this.mode === "focus") {
      const model = buildFocusModel(graph, centerPath);
      if (!model) return;
      let zone: "children" | "siblings" | "links" | null = null;
      if (model.children.includes(path)) zone = "children";
      else if (model.siblings.includes(path)) zone = "siblings";
      else if (this.plugin.getLinkZoneItems(centerPath).some((item) => item.path === path)) {
        zone = "links";
      }
      if (!zone) return;
      const key = `${centerPath}:${zone}`;
      if (!this.expandedZones.has(key)) {
        this.expandedZones.add(key);
        this.render();
      }
      return;
    }
    // 全局：展开路径上被折叠的祖先；目标超出当前层数时不静默改层数。
    const lineage = graph.getLineage(path);
    const centerIndex = lineage.indexOf(centerPath);
    if (centerIndex < 0) return;
    const relativeDepth = lineage.length - 1 - centerIndex;
    const maxDepth = this.level === "all" ? Number.POSITIVE_INFINITY : this.level;
    if (relativeDepth > maxDepth) return;
    let changed = false;
    for (let index = centerIndex; index < lineage.length - 1; index += 1) {
      if (this.collapsedNodes.delete(lineage[index])) changed = true;
    }
    if (changed) this.render();
  }

  private openNodeMenu(event: MouseEvent, path: string, fromTray = false): void {
    if (!this.selectedPaths.has(path)) {
      this.selectedPaths = new Set([path]);
      this.selectionAnchorPath = fromTray ? null : path;
      this.updateSelection();
    }
    const targets = [...this.selectedPaths];
    const single = targets.length === 1;
    const includesRoot = targets.includes(this.plugin.getRootPath());
    const menu = new Menu();
    if (single) {
      for (const entry of OPEN_MENU_ITEMS) {
        menu.addItem((item) =>
          item
            .setTitle(entry.title)
            .onClick(() => void this.plugin.openNode(path, entry.mode))
        );
      }
      menu.addItem((item) =>
        item.setTitle("设为中心").onClick(() => {
          if (fromTray) this.enterTrayView(path);
          else void this.plugin.setCenter(path);
        })
      );
      menu.addItem((item) =>
        item.setTitle("复制 Obsidian 链接").onClick(() => void this.plugin.copyObsidianLink(path))
      );
      menu.addItem((item) =>
        item
          .setTitle("节点颜色…")
          .onClick(() =>
            this.plugin.openNodeColorPicker(path, { x: event.clientX, y: event.clientY })
          )
      );
      menu.addSeparator();
    } else {
      menu.addItem((item) => item.setTitle(`已选 ${targets.length} 个节点`).setDisabled(true));
      menu.addSeparator();
    }
    menu.addItem((item) => {
      item.setWarning(true);
      if (includesRoot) {
        item
          .setTitle(single ? "根笔记不能删除" : "所选包含根笔记，不能删除")
          .setDisabled(true);
      } else {
        item
          .setTitle(single ? "删除笔记" : `删除所选 ${targets.length} 篇笔记`)
          .onClick(() => void this.plugin.deleteNotes(targets));
      }
    });
    menu.showAtMouseEvent(event);
  }

  /** 读取 Obsidian 文件列表拖拽的外部 Markdown 笔记（知识区内与非 Markdown 均忽略）。 */
  private readExternalDropPaths(event: DragEvent): string[] {
    if (this.draggingNodePath || this.draggingUnclassifiedPath) return [];
    const manager = (this.app as unknown as { dragManager?: ObsidianDragManagerLike })
      .dragManager;
    if (!manager) return [];
    let payload: unknown = null;
    try {
      payload = manager.getDraggable?.(event) ?? manager.draggable ?? null;
    } catch {
      payload = manager.draggable ?? null;
    }
    if (!payload || typeof payload !== "object") return [];
    const record = payload as ExternalFileDragPayload;
    if (record.type !== "file" && record.type !== "files") return [];
    const items = Array.isArray(record.files)
      ? record.files
      : record.file !== undefined
        ? [record.file]
        : [];
    const paths = items.flatMap((item) => (item instanceof TFile ? [item.path] : []));
    return filterExternalMarkdownPaths(paths, this.plugin.getKnowledgeFolder());
  }

  private hasNodeDrag(event: DragEvent): boolean {
    if (this.draggingUnclassifiedPath || this.draggingNodePath) return true;
    const types = event.dataTransfer?.types;
    if (!types) return false;
    const list = Array.from(types);
    return (
      list.includes(KmbFocusView.NODE_DRAG_TYPE) ||
      list.includes(KmbFocusView.UNCLASSIFIED_DRAG_TYPE)
    );
  }

  private readDraggedNode(event: DragEvent): string | null {
    return (
      event.dataTransfer?.getData(KmbFocusView.UNCLASSIFIED_DRAG_TYPE) ||
      event.dataTransfer?.getData(KmbFocusView.NODE_DRAG_TYPE) ||
      this.draggingUnclassifiedPath ||
      this.draggingNodePath
    );
  }

  private hasGraphNodeDrag(event: DragEvent): boolean {
    if (this.draggingNodePath) return true;
    const types = event.dataTransfer?.types;
    return !!types && Array.from(types).includes(KmbFocusView.NODE_DRAG_TYPE);
  }

  private readDraggedGraphNode(event: DragEvent): string | null {
    return (
      event.dataTransfer?.getData(KmbFocusView.NODE_DRAG_TYPE) ||
      this.draggingNodePath
    );
  }

  private subtreePaths(path: string): Set<string> {
    const graph = this.plugin.graph;
    const result = new Set<string>();
    if (!graph.has(path)) return result;
    const seen = new Set<string>();
    const stack = [path];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      result.add(current);
      for (const child of graph.getChildren(current)) {
        if (!seen.has(child)) stack.push(child);
      }
    }
    return result;
  }

  /** 当前中心、根或它们的祖先不可拖：整棵子树拖动时会把中心一起拖走。 */
  private canDragSubtree(path: string): boolean {
    const center = this.plugin.getCenterPath();
    if (!center || !this.plugin.graph.has(path)) return false;
    return !this.plugin.graph.getLineage(center).includes(path);
  }

  private canAcceptParentDrop(dragged: string, target: string): boolean {
    const graph = this.plugin.graph;
    if (!graph.has(dragged) || !graph.has(target)) return false;
    const subtree =
      this.draggingSubtreePaths.size > 0
        ? this.draggingSubtreePaths
        : this.subtreePaths(dragged);
    if (subtree.has(target)) return false;
    return planParentChange(graph, dragged, target).kind === "plan";
  }

  private beginDrag(
    event: DragEvent,
    path: string,
    source: "node" | "tray",
    sourceEl: HTMLElement
  ): boolean {
    if (!event.dataTransfer) return false;
    const subtree = this.subtreePaths(path);
    this.draggingSubtreePaths = subtree;
    if (source === "node") this.draggingNodePath = path;
    else this.draggingUnclassifiedPath = path;
    this.searchExpanded = false;
    this.renderSearchResults();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      source === "node"
        ? KmbFocusView.NODE_DRAG_TYPE
        : KmbFocusView.UNCLASSIFIED_DRAG_TYPE,
      path
    );
    event.dataTransfer.setData("text/plain", path);
    for (const el of Array.from(
      this.contentEl.querySelectorAll<HTMLElement>(".kmb-node, .kmb-tray-item")
    )) {
      if (el.dataset.path && subtree.has(el.dataset.path)) {
        el.addClass("is-subtree-dragging");
      }
    }
    sourceEl.addClass("is-dragging");
    const ghost = this.buildDragGhost(path, subtree);
    this.dragGhostEl = ghost;
    try {
      event.dataTransfer.setDragImage(ghost, 16, 12);
    } catch {
      // 不支持自定义拖拽图像的环境仍保留普通拖拽。
    }
    this.setTrayDragVisible(true);
    return true;
  }

  private buildDragGhost(rootPath: string, subtree: Set<string>): HTMLElement {
    const graph = this.plugin.graph;
    const ghost = createDiv("kmb-drag-ghost");
    ghost.style.position = "fixed";
    ghost.style.left = "-10000px";
    ghost.style.top = "0";
    ghost.append(
      createDiv("kmb-drag-ghost-root", graph.get(rootPath)?.title ?? rootPath)
    );
    const descendantCount = Math.max(0, subtree.size - 1);
    if (descendantCount > 0) {
      const list = createDiv("kmb-drag-ghost-list");
      const maxRows = 12;
      const lines: { path: string; depth: number }[] = [];
      const walk = (path: string, depth: number): void => {
        if (lines.length >= maxRows) return;
        for (const child of graph.getChildren(path)) {
          if (lines.length >= maxRows) return;
          lines.push({ path: child, depth: depth + 1 });
          walk(child, depth + 1);
        }
      };
      walk(rootPath, 0);
      for (const line of lines) {
        const row = createDiv(
          "kmb-drag-ghost-row",
          graph.get(line.path)?.title ?? line.path
        );
        row.style.paddingLeft = `${Math.min(line.depth, 6) * 10 + 6}px`;
        list.append(row);
      }
      if (descendantCount > lines.length) {
        list.append(
          createDiv("kmb-drag-ghost-more", `… 共 ${descendantCount} 个后代`)
        );
      }
      ghost.append(list);
    }
    ghost.setAttribute("aria-hidden", "true");
    this.contentEl.ownerDocument.body.append(ghost);
    return ghost;
  }

  private endDragVisuals(): void {
    this.draggingNodePath = null;
    this.draggingUnclassifiedPath = null;
    this.draggingSubtreePaths = new Set<string>();
    for (const el of Array.from(
      this.contentEl.querySelectorAll<HTMLElement>(
        ".is-subtree-dragging, .is-dragging"
      )
    )) {
      el.classList.remove("is-subtree-dragging", "is-dragging");
    }
    this.clearDropTargets();
    this.removeDragPreview();
    if (this.dragGhostEl) {
      this.dragGhostEl.remove();
      this.dragGhostEl = null;
    }
    this.setTrayDragVisible(false);
  }

  private ensureDragPreviewOverlay(): void {
    if (this.dragPreviewOverlayEl) return;
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.classList.add("kmb-drag-preview-svg");
    svg.setAttribute("aria-hidden", "true");
    const line = document.createElementNS(SVG_NS, "path");
    line.classList.add("kmb-drag-preview-line");
    svg.append(line);
    this.contentEl.append(svg);
    this.dragPreviewOverlayEl = svg;
    this.dragPreviewLineEl = line;
  }

  private clearDragPreview(): void {
    this.dragPreviewLineEl?.setAttribute("d", "");
  }

  private removeDragPreview(): void {
    this.dragPreviewOverlayEl?.remove();
    this.dragPreviewOverlayEl = null;
    this.dragPreviewLineEl = null;
  }

  /** 只在目标边缘画一截短落点线（用于设父 / 移入未归类），不连向鼠标、不显示文字。 */
  private showDragPreview(
    targetEl: HTMLElement,
    direction: "left" | "right" | "up" | "down" = "down"
  ): void {
    this.ensureDragPreviewOverlay();
    const line = this.dragPreviewLineEl;
    if (!line) return;
    const contentRect = this.contentEl.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const targetLeft = targetRect.left - contentRect.left;
    const targetRight = targetRect.right - contentRect.left;
    const targetTop = targetRect.top - contentRect.top;
    const targetBottom = targetRect.bottom - contentRect.top;
    const cx = targetLeft + targetRect.width / 2;
    const cy = targetTop + targetRect.height / 2;
    const stub = 32;
    let sx = cx;
    let sy = cy;
    let ex = cx;
    let ey = cy;
    if (direction === "left") {
      sx = targetLeft;
      ex = sx - stub;
    } else if (direction === "right") {
      sx = targetRight;
      ex = sx + stub;
    } else if (direction === "up") {
      sy = targetTop;
      ey = sy - stub;
    } else {
      sy = targetBottom;
      ey = sy + stub;
    }
    // 只在目标边缘画一小截落点提示线，不连向鼠标。
    line.setAttribute(
      "d",
      `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${ex.toFixed(1)} ${ey.toFixed(1)}`
    );
  }

  /** 同父兄弟节点边缘：显示插入线（横排用竖线、竖排用横线）。 */
  private showInsertionPreview(
    targetEl: HTMLElement,
    before: boolean,
    orientation: "vertical" | "horizontal"
  ): void {
    this.ensureDragPreviewOverlay();
    this.clearDropTargets();
    const line = this.dragPreviewLineEl;
    if (!line) return;
    const contentRect = this.contentEl.getBoundingClientRect();
    const rect = targetEl.getBoundingClientRect();
    if (orientation === "horizontal") {
      const x = (before ? rect.left : rect.right) - contentRect.left;
      const y1 = rect.top - contentRect.top - 6;
      const y2 = rect.bottom - contentRect.top + 6;
      line.setAttribute(
        "d",
        `M ${x.toFixed(1)} ${y1.toFixed(1)} L ${x.toFixed(1)} ${y2.toFixed(1)}`
      );
    } else {
      const y = (before ? rect.top : rect.bottom) - contentRect.top;
      const x1 = rect.left - contentRect.left - 8;
      const x2 = rect.right - contentRect.left + 8;
      line.setAttribute(
        "d",
        `M ${x1.toFixed(1)} ${y.toFixed(1)} L ${x2.toFixed(1)} ${y.toFixed(1)}`
      );
    }
  }

  /** 判断当前指针是否在某个同父兄弟节点的边缘插入区。 */
  private resolveReorderIntent(
    event: DragEvent,
    dragged: string,
    targetPath: string,
    targetEl: HTMLElement,
    kind: NodeKind
  ): ReorderDropIntent | null {
    if (kind !== "child" && kind !== "sibling" && kind !== "global") return null;
    if (dragged === targetPath) return null;
    const graph = this.plugin.graph;
    const parentPath = graph.getParent(targetPath);
    if (!parentPath || graph.getParent(dragged) !== parentPath) return null;
    const rect = targetEl.getBoundingClientRect();
    const orientation: "vertical" | "horizontal" = kind === "child" ? "horizontal" : "vertical";
    let before = false;
    if (orientation === "horizontal") {
      const ratio = (event.clientX - rect.left) / Math.max(1, rect.width);
      if (ratio > 0.28 && ratio < 0.72) return null;
      before = ratio <= 0.28;
    } else {
      const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
      if (ratio > 0.28 && ratio < 0.72) return null;
      before = ratio <= 0.28;
    }
    const moved = planSiblingMove(graph.getChildren(parentPath), dragged, targetPath, before);
    if (!moved) return null;
    return {
      parentPath,
      orderedPaths: moved.orderedPaths,
      before,
      orientation,
    };
  }

  private showParentDropPreview(
    event: DragEvent,
    targetEl: HTMLElement,
    targetPath: string
  ): void {
    this.clearDropTargets();
    targetEl.addClass("is-drop-target");
    let direction: "left" | "right" | "up" | "down" = "down";
    if (this.mode === "focus") {
      const center = this.plugin.getCenterPath();
      if (targetPath === center) {
        direction = "down";
      }
      else if (center && this.plugin.graph.getParent(center) === targetPath) {
        direction = "right";
      }
    } else {
      const wrapper = targetEl.closest<HTMLElement>(".kmb-global-node");
      if (wrapper?.classList.contains("kmb-global-side-left")) {
        direction = "left";
      } else if (wrapper?.classList.contains("kmb-global-side-right")) {
        direction = "right";
      } else {
        const rect = targetEl.getBoundingClientRect();
        direction = event.clientX < rect.left + rect.width / 2 ? "left" : "right";
      }
    }
    this.showDragPreview(targetEl, direction);
  }

  private showTrayDropPreview(): void {
    const tray = this.trayEl;
    if (!tray) return;
    this.clearDropTargets();
    tray.addClass("is-drop-target");
    this.showDragPreview(tray, "up");
  }

  private clearDropTargets(): void {
    for (const el of Array.from(this.contentEl.querySelectorAll(".is-drop-target"))) {
      el.classList.remove("is-drop-target");
    }
  }

  /** 未归类为空时托盘平时隐藏；拖拽结构节点期间短暂显示为"移入未归类"放置区。 */
  private setTrayDragVisible(visible: boolean): void {
    const tray = this.trayEl;
    if (!tray || !tray.classList.contains("is-hidden")) return;
    tray.toggleClass("is-drag-shown", visible);
  }

  private buildUnclassifiedTray(graph: KnowledgeGraph): HTMLElement {
    const roots = graph.getUnclassifiedRoots();
    const tray = createDiv("kmb-tray");
    if (roots.length === 0) tray.addClass("is-hidden");
    this.trayEl = tray;
    const header = createDiv("kmb-tray-header");
    const toggle = createButton("kmb-tray-toggle", this.trayCollapsed ? "▸" : "▾");
    toggle.title = this.trayCollapsed ? "展开未归类" : "收起未归类";
    toggle.setAttribute("aria-expanded", String(!this.trayCollapsed));
    toggle.addEventListener("click", () => {
      this.trayCollapsed = !this.trayCollapsed;
      this.render();
    });
    header.append(toggle, createDiv("kmb-tray-title", `未归类 ${roots.length}`));
    header.append(
      createDiv(
        "kmb-tray-hint",
        roots.length === 0 ? "拖到这里移入未归类" : "拖到节点设父 · 拖入移出"
      )
    );
    tray.append(header);

    tray.addEventListener("dragover", (event) => {
      if (this.hasGraphNodeDrag(event)) {
        const dragged = this.readDraggedGraphNode(event);
        if (!dragged) return;
        const plan = planNodeDetach(this.plugin.graph, dragged);
        if (plan.kind !== "plan") {
          this.clearDropTargets();
          this.clearDragPreview();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
          return;
        }
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        this.showTrayDropPreview();
        return;
      }
      const external = this.readExternalDropPaths(event);
      if (external.length === 0) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      this.showTrayDropPreview();
    });
    tray.addEventListener("dragleave", (event) => {
      const related = event.relatedTarget;
      if (related instanceof Node && tray.contains(related)) return;
      tray.removeClass("is-drop-target");
      this.clearDragPreview();
    });
    tray.addEventListener("drop", (event) => {
      if (this.hasGraphNodeDrag(event)) {
        const dragged = this.readDraggedGraphNode(event);
        if (!dragged || planNodeDetach(this.plugin.graph, dragged).kind !== "plan") {
          this.endDragVisuals();
          return;
        }
        event.preventDefault();
        this.endDragVisuals();
        void this.plugin.detachNodeToTray(dragged).then((ok) => {
          if (ok) this.revealSelected(dragged);
        });
        return;
      }
      const external = this.readExternalDropPaths(event);
      if (external.length === 0) return;
      event.preventDefault();
      this.endDragVisuals();
      void this.plugin.importExternalNotes(external, null);
    });

    if (!this.trayCollapsed) {
      const list = createDiv("kmb-tray-list");
      for (const path of roots) {
        const node = graph.get(path);
        const descendants = graph.getDescendantCount(path);
        const item = createButton("kmb-tray-item", "");
        item.dataset.path = path;
        const draggable = this.canDragSubtree(path);
        item.title = `${path}${descendants > 0 ? `\n后代 ${descendants} 篇` : ""}${
          draggable ? "" : "\n包含当前中心，不能拖动"
        }`;
        item.draggable = draggable;
        if (draggable) item.addClass("is-draggable");
        const label = document.createElement("span");
        label.className = "kmb-tray-item-title";
        label.textContent = node?.title ?? path;
        item.append(label);
        if (descendants > 0) {
          const count = document.createElement("span");
          count.className = "kmb-tray-count";
          count.textContent = String(descendants);
          count.title = `${descendants} 篇后代`;
          item.append(count);
        }
        item.addEventListener("click", (event) => {
          if (event.detail > 1) return;
          void this.plugin.openNode(path, resolveNoteOpenMode(event));
        });
        item.addEventListener("auxclick", (event) => {
          if (event.button !== 1) return;
          event.preventDefault();
          void this.plugin.openNode(path, "new-tab");
        });
        item.addEventListener("dblclick", (event) => {
          event.preventDefault();
          this.enterTrayView(path);
        });
        item.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.selectedPaths = new Set([path]);
          this.selectionAnchorPath = null;
          this.updateSelection();
          this.openNodeMenu(event, path, true);
        });
        if (draggable) {
          item.addEventListener("dragstart", (event) => {
            if (!this.beginDrag(event, path, "tray", item)) return;
            item.addClass("is-dragging");
          });
          item.addEventListener("dragend", () => {
            this.endDragVisuals();
          });
        }
        list.append(item);
      }
      tray.append(list);
    }
    return tray;
  }

  private buildBreadcrumb(model: FocusModel): HTMLElement {
    const breadcrumb = createDiv("kmb-breadcrumb");
    if (!model.connectedToRoot) {
      breadcrumb.append(createDiv("kmb-unclassified-badge", "未归类"));
    }
    const lineage = model.lineage;
    type CrumbEntry = { kind: "path"; path: string } | { kind: "omitted"; paths: string[] };
    const entries: CrumbEntry[] = [];
    if (lineage.length > 6) {
      entries.push({ kind: "path", path: lineage[0] });
      entries.push({ kind: "path", path: lineage[1] });
      entries.push({ kind: "omitted", paths: lineage.slice(2, lineage.length - 2) });
      entries.push({ kind: "path", path: lineage[lineage.length - 2] });
      entries.push({ kind: "path", path: lineage[lineage.length - 1] });
    } else {
      for (const path of lineage) entries.push({ kind: "path", path });
    }
    entries.forEach((entry, index) => {
      if (index > 0) breadcrumb.append(createDiv("kmb-crumb-sep", "›"));
      if (entry.kind === "omitted") {
        const omittedTitles = entry.paths.map((path) => this.plugin.graph.get(path)?.title ?? path);
        const ellipsis = createDiv("kmb-crumb-ellipsis", "…");
        ellipsis.title = `省略 ${entry.paths.length} 个祖先：${omittedTitles.join(" › ")}`;
        breadcrumb.append(ellipsis);
        return;
      }
      const path = entry.path;
      const node = this.plugin.graph.get(path);
      const title = node?.title ?? path;
      const isLast = path === lineage[lineage.length - 1];
      if (isLast) {
        const current = document.createElement("span");
        current.className = "kmb-crumb-current";
        current.textContent = title;
        current.title = path;
        breadcrumb.append(current);
      } else {
        const button = createButton("kmb-crumb", title);
        button.title = `设为当前中心：${path}`;
        button.addEventListener("click", () => {
          void this.plugin.setCenter(path);
        });
        breadcrumb.append(button);
      }
    });
    return breadcrumb;
  }

  private buildIssuesPanel(issues: GraphIssue[]): HTMLElement {
    const panel = createDiv("kmb-issues-panel");
    const maxRows = 50;
    for (const issue of issues.slice(0, maxRows)) {
      const node = this.plugin.graph.get(issue.path);
      const row = createDiv("kmb-issue-row");
      const body = createDiv("kmb-issue-body");
      body.append(createDiv("kmb-issue-path", node?.title ?? issue.path));
      body.append(createDiv("kmb-issue-message", issue.message));
      row.append(body);
      const repair = createButton(
        "kmb-issue-repair",
        issue.kind === "multiple-parent-values" ? "只保留第一个父链接" : "移除父链接"
      );
      repair.title =
        issue.kind === "multiple-parent-values"
          ? "修复：只保留 kmb_parent 的第一个值"
          : "修复：移除该节点的 kmb_parent（节点进入未归类）";
      repair.addEventListener("click", (event) => {
        event.stopPropagation();
        void this.plugin.repairIssue(issue);
      });
      row.append(repair);
      panel.append(row);
    }
    if (issues.length > maxRows) {
      panel.append(createDiv("kmb-issue-more", `还有 ${issues.length - maxRows} 条问题；修复后可继续查看`));
    }
    return panel;
  }

  private buildSetupState(
    title: string,
    text: string,
    actions: { label: string; onClick: () => void; primary?: boolean }[]
  ): HTMLElement {
    const box = createDiv("kmb-empty");
    const heading = document.createElement("h3");
    heading.textContent = title;
    box.append(heading);
    box.append(createDiv("kmb-empty-text", text));
    if (actions.length > 0) {
      const row = createDiv("kmb-empty-actions");
      for (const action of actions) {
        const button = createButton(
          action.primary ? "kmb-empty-button is-primary" : "kmb-empty-button",
          action.label
        );
        button.addEventListener("click", action.onClick);
        row.append(button);
      }
      box.append(row);
    }
    return box;
  }

  // ── 连线 ────────────────────────────────────────────────────────────────
  private scheduleConnectors(): void {
    if (this.connectorFrame !== null) window.cancelAnimationFrame(this.connectorFrame);
    this.connectorFrame = window.requestAnimationFrame(() => {
      this.connectorFrame = null;
      this.drawConnectors();
    });
  }

  private drawConnectors(): void {
    const map = this.mapEl;
    const svg = this.connectorEl;
    if (!map || !svg) return;

    const mapRect = map.getBoundingClientRect();
    const baseWidth = map.offsetWidth;
    const baseHeight = map.offsetHeight;
    if (baseWidth <= 0 || baseHeight <= 0 || mapRect.width <= 0) return;
    const scale = mapRect.width / baseWidth;
    svg.setAttribute("viewBox", `0 0 ${baseWidth} ${baseHeight}`);
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    const rectOf = (el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      const left = (rect.left - mapRect.left) / scale;
      const top = (rect.top - mapRect.top) / scale;
      const width = rect.width / scale;
      const height = rect.height / scale;
      return {
        left,
        right: left + width,
        top,
        bottom: top + height,
        cx: left + width / 2,
        cy: top + height / 2,
      };
    };
    const addPath = (d: string): void => {
      const path = document.createElementNS(SVG_NS, "path");
      path.classList.add("kmb-edge");
      path.setAttribute("d", d);
      svg.append(path);
    };

    if (this.mode === "global") {
      for (const edge of this.globalEdges) {
        const parentEl = this.globalRefs.get(edge.from);
        const childEl = this.globalRefs.get(edge.to);
        if (!parentEl || !childEl) continue;
        const p = rectOf(parentEl);
        const c = rectOf(childEl);
        if (edge.side === "left") {
          addPath(
            `M ${p.left} ${p.cy} C ${p.left - 34} ${p.cy}, ${c.right + 34} ${c.cy}, ${c.right} ${c.cy}`
          );
        } else {
          addPath(
            `M ${p.right} ${p.cy} C ${p.right + 34} ${p.cy}, ${c.left - 34} ${c.cy}, ${c.left} ${c.cy}`
          );
        }
      }
      return;
    }

    const center = this.nodeRefs.center;
    if (!center) return;
    const c = rectOf(center);
    if (this.nodeRefs.parent) {
      const p = rectOf(this.nodeRefs.parent);
      addPath(
        `M ${c.cx} ${c.top} C ${c.cx} ${c.top - 24}, ${p.cx} ${p.bottom + 24}, ${p.cx} ${p.bottom}`
      );
    }
    for (const child of this.nodeRefs.children) {
      const ch = rectOf(child);
      addPath(
        `M ${c.cx} ${c.bottom} C ${c.cx} ${c.bottom + 24}, ${ch.cx} ${ch.top - 24}, ${ch.cx} ${ch.top}`
      );
    }
    for (const link of this.nodeRefs.links) {
      const l = rectOf(link);
      addPath(
        `M ${c.left} ${c.cy} C ${c.left - 24} ${c.cy}, ${l.right + 24} ${l.cy}, ${l.right} ${l.cy}`
      );
    }
    if (this.nodeRefs.parent) {
      const p = rectOf(this.nodeRefs.parent);
      for (const sibling of this.nodeRefs.siblings) {
        const s = rectOf(sibling);
        addPath(
          `M ${p.cx} ${p.bottom} C ${p.cx} ${p.bottom + 36}, ${s.left - 36} ${s.cy}, ${s.left} ${s.cy}`
        );
      }
    }
  }
}
