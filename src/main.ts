import {
  FileView,
  Notice,
  Plugin,
  TAbstractFile,
  TFile,
  TFolder,
  WorkspaceLeaf,
} from "obsidian";

import { KMB_ICON, KMB_PLUGIN_ID, KMB_VIEW_TYPE } from "./constants";
import { KnowledgeGraph, type GraphIssue, type RawNodeInput } from "./core/graph";
import { rawMetaFromFrontmatter } from "./core/meta";
import { normalizeHexColor } from "./core/color";
import { normalizeOrder, orderValueForIndex } from "./core/order";
import {
  resolveNoteOpenTarget,
  type MainLeafKind,
  type NoteOpenMode,
} from "./core/note-open";
import {
  planExternalNoteImports,
  type ExternalNoteImportPlan,
} from "./core/external-import";
import {
  buildLinkZoneItems,
  buildNativeLinkIndex,
  NativeLinkIndex,
  type NativeLinkEntry,
} from "./core/native-links";
import {
  caseInsensitivePathExists,
  flattenStrings,
  linkTextForPath,
  normalizeLinkText,
  sanitizeNoteTitle,
  toWikilink,
  uniqueNotePath,
} from "./core/links";
import {
  dirname,
  isInFolder,
} from "./core/paths";
import {
  planNodeDetach,
  planParentChange,
  type RelationStep,
} from "./core/relation";
import { KmbSettingTab } from "./settings-tab";
import { effectiveRootPath, normalizeKmbData } from "./settings";
import type { KmbData, KmbSettings } from "./types";
import { KmbFocusView } from "./view/focus-view";
import { confirmDialog } from "./view/confirm-modal";
import { openNodeColorPopover, type PopoverAnchor } from "./view/color-popover";

type SettingsOpener = {
  open?: () => void;
  openTabById?: (id: string) => void;
};

interface ParentWriteSnapshot {
  path: string;
  created: boolean;
  previousParent: unknown;
}

interface ObsidianCommandLike {
  callback?: (...args: unknown[]) => unknown;
  checkCallback?: (checking: boolean) => boolean | void;
}

interface ObsidianCommandsRegistry {
  commands?: Record<string, ObsidianCommandLike>;
}

function cloneFrontmatterValue(value: unknown): unknown {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value)) as unknown;
}

export default class KMindBrainPlugin extends Plugin {
  data!: KmbData;
  graph!: KnowledgeGraph;
  linkIndex: NativeLinkIndex = new NativeLinkIndex();

  private rebuildTimer: number | null = null;
  private restoreHelpCallback: (() => void) | null = null;
  private restoreF2Callback: (() => void) | null = null;
  private graphReady = false;

  override async onload(): Promise<void> {
    this.data = normalizeKmbData(await this.loadData());
    this.graph = new KnowledgeGraph(this.getRootPath(), [], () => ({
      status: "missing",
      path: null,
    }));

    this.registerView(KMB_VIEW_TYPE, (leaf: WorkspaceLeaf) => new KmbFocusView(leaf, this));
    this.addRibbonIcon(KMB_ICON, "K-Mind-Brain：打开知识区视图", () => {
      void this.activateView();
    });
    this.addCommand({
      id: "open-view",
      name: "打开知识区聚焦视图（右侧栏）",
      callback: () => {
        void this.activateView();
      },
    });
    this.addSettingTab(new KmbSettingTab(this.app, this));
    this.registerEvents();
    this.installF1HelpGuard();

    this.app.workspace.onLayoutReady(() => {
      this.rebuildGraph();
    });
  }

  override onunload(): void {
    this.restoreHelpCallback?.();
    this.restoreHelpCallback = null;
    this.restoreF2Callback?.();
    this.restoreF2Callback = null;
    if (this.rebuildTimer !== null) {
      window.clearTimeout(this.rebuildTimer);
      this.rebuildTimer = null;
    }
    this.app.workspace.detachLeavesOfType(KMB_VIEW_TYPE);
  }

  // ── 设置与路径 ────────────────────────────────────────────────────────────

  getKnowledgeFolder(): string {
    return this.data.settings.knowledgeFolder;
  }

  getRootPath(): string {
    return effectiveRootPath(this.data);
  }

  isGraphReady(): boolean {
    return this.graphReady;
  }

  async activateView(): Promise<KmbFocusView | null> {
    const existing = this.app.workspace.getLeavesOfType(KMB_VIEW_TYPE);
    let leaf: WorkspaceLeaf | null = existing[0] ?? null;
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getRightLeaf(true);
    }
    if (!leaf) {
      new Notice("K-Mind-Brain：无法打开右侧栏视图");
      return null;
    }
    await leaf.setViewState({ type: KMB_VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
    return leaf.view instanceof KmbFocusView ? leaf.view : null;
  }

  refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(KMB_VIEW_TYPE)) {
      if (leaf.view instanceof KmbFocusView) leaf.view.refresh();
    }
  }

  async updateSettings(patch: Partial<KmbSettings>): Promise<void> {
    const previousFolder = this.getKnowledgeFolder();
    const previousRoot = this.getRootPath();
    const next = normalizeKmbData({
      ...this.data,
      settings: { ...this.data.settings, ...patch },
      ui: this.data.ui,
    });
    if (previousFolder !== next.settings.knowledgeFolder || previousRoot !== effectiveRootPath(next)) {
      next.ui.centerPath = "";
    }
    this.data = next;
    await this.persist();
    this.rebuildGraph();
  }

  openSettings(): void {
    const setting = (this.app as unknown as { setting?: SettingsOpener }).setting;
    setting?.open?.();
    setting?.openTabById?.(KMB_PLUGIN_ID);
  }

  async createRootNote(): Promise<void> {
    const rootPath = this.getRootPath();
    if (!rootPath) {
      new Notice("K-Mind-Brain：请先在设置中填写知识区文件夹");
      return;
    }
    const folder = this.getKnowledgeFolder();
    if (!isInFolder(rootPath, folder)) {
      new Notice("K-Mind-Brain：根笔记必须位于知识区文件夹内");
      return;
    }
    const existing = this.app.vault.getAbstractFileByPath(rootPath);
    if (existing instanceof TFile) {
      new Notice("K-Mind-Brain：根笔记已存在");
      return;
    }

    if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
      try {
        await this.app.vault.createFolder(folder);
      } catch (error) {
        new Notice(`K-Mind-Brain：无法创建知识区文件夹（${this.errorMessage(error)}）`);
        return;
      }
    }
    try {
      await this.ensureFolderForPath(rootPath);
      await this.app.vault.create(rootPath, "");
      this.rebuildGraph();
      new Notice(`K-Mind-Brain：已创建根笔记 ${rootPath}`);
    } catch (error) {
      new Notice(`K-Mind-Brain：无法创建根笔记（${this.errorMessage(error)}）`);
    }
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  // ── 结构索引 ──────────────────────────────────────────────────────────────

  private registerEvents(): void {
    const isZonePath = (path: string): boolean =>
      isInFolder(path, this.getKnowledgeFolder()) && path.toLowerCase().endsWith(".md");

    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (isZonePath(file.path)) this.scheduleRebuild();
      })
    );
    this.registerEvent(
      this.app.metadataCache.on("resolved", () => {
        this.scheduleRebuild();
      })
    );
    this.registerEvent(
      this.app.vault.on("create", (file: TAbstractFile) => {
        if (isZonePath(file.path)) this.scheduleRebuild();
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (file: TAbstractFile) => {
        const centerPath = this.data.ui.centerPath;
        const centerAffected =
          file instanceof TFolder
            ? centerPath === file.path || centerPath.startsWith(`${file.path}/`)
            : centerPath === file.path;
        if (centerAffected) {
          this.data.ui.centerPath = "";
          void this.persist();
        }
        const affectsZone =
          file instanceof TFolder
            ? this.getKnowledgeFolder() === file.path ||
              this.getKnowledgeFolder().startsWith(`${file.path}/`) ||
              isInFolder(file.path, this.getKnowledgeFolder())
            : isZonePath(file.path);
        if (affectsZone) this.scheduleRebuild();
      })
    );
    this.registerEvent(
      this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
        let dataChanged = false;
        if (this.data.ui.centerPath === oldPath) {
          this.data.ui.centerPath = file.path;
          dataChanged = true;
        }
        if (this.data.settings.rootPath === oldPath) {
          this.data.settings.rootPath = file.path;
          dataChanged = true;
        } else if (this.data.settings.rootPath === "" && this.getRootPath() === oldPath) {
          this.data.settings.rootPath = file.path;
          dataChanged = true;
        }
        const oldInZone = isZonePath(oldPath);
        const newInZone = file instanceof TFile && isZonePath(file.path);
        const childPaths = oldInZone && newInZone ? this.graph.getChildren(oldPath) : [];
        if (dataChanged) void this.persist();
        if (childPaths.length > 0) {
          void this.repairRenamedParentLinks(childPaths, file.path);
        }
        if (oldInZone || newInZone) this.scheduleRebuild();
      })
    );
  }

  /**
   * Obsidian 在“始终更新内部链接”开启时会自动改写 frontmatter 链接（已实测）；
   * 关闭设置但用户选择“不做更新”、或重命名由不触发提示的路径完成时，插件兜底修复子节点的 kmb_parent。
   */
  private async repairRenamedParentLinks(
    childPaths: string[],
    newParentPath: string
  ): Promise<void> {
    if (childPaths.length === 0) return;
    const allPaths = this.app.vault.getMarkdownFiles().map((file) => file.path);
    const desired = toWikilink(linkTextForPath(newParentPath, allPaths));
    let failures = 0;
    for (const childPath of childPaths) {
      const file = this.app.vault.getAbstractFileByPath(childPath);
      if (!(file instanceof TFile)) continue;
      try {
        await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
          const raw = frontmatter.kmb_parent;
          if (Array.isArray(raw)) {
            if (raw[0] === desired) return;
            raw[0] = desired;
            frontmatter.kmb_parent = raw;
          } else if (raw !== desired) {
            frontmatter.kmb_parent = desired;
          }
        });
      } catch (error) {
        failures += 1;
        console.error("[K-Mind-Brain] 重命名后修复父链接失败", childPath, error);
      }
    }
    if (failures > 0) {
      new Notice(`K-Mind-Brain：重命名后 ${failures} 篇子笔记的父链接未能自动修复`);
    }
    this.scheduleRebuild();
  }

  private scheduleRebuild(): void {
    if (this.rebuildTimer !== null) window.clearTimeout(this.rebuildTimer);
    this.rebuildTimer = window.setTimeout(() => {
      this.rebuildTimer = null;
      this.rebuildGraph();
    }, 120);
  }

  rebuildGraph(): void {
    const folder = this.getKnowledgeFolder();
    const files = this.app.vault
      .getMarkdownFiles()
      .filter((file) => isInFolder(file.path, folder));
    const sources = files.map((file) => ({
      path: file.path,
      cache: this.app.metadataCache.getFileCache(file),
    }));
    const inputs: RawNodeInput[] = sources.map((source) => {
      const meta = rawMetaFromFrontmatter(source.path, source.cache?.frontmatter);
      return {
        path: meta.path,
        title: meta.title,
        aliases: meta.aliases,
        parentLinks: meta.parentLinks,
        color: meta.color,
        order: meta.order,
      };
    });

    this.graph = new KnowledgeGraph(this.getRootPath(), inputs, (link, sourcePath) =>
      this.resolveParentLink(link, sourcePath)
    );
    this.linkIndex = buildNativeLinkIndex(sources, (link, sourcePath) =>
      this.resolveNativeLinkTarget(link, sourcePath)
    );
    this.graphReady = true;

    if (this.data.ui.centerPath && !this.graph.has(this.data.ui.centerPath)) {
      this.data.ui.centerPath = "";
      void this.persist();
    }
    this.refreshViews();
  }

  private resolveParentLink(
    link: string,
    sourcePath: string
  ): { status: "ok" | "missing" | "outside" | "self"; path: string | null } {
    const destination = this.app.metadataCache.getFirstLinkpathDest(link, sourcePath);
    if (!destination) return { status: "missing", path: null };
    if (destination.path === sourcePath) return { status: "self", path: destination.path };
    if (destination.extension !== "md" || !isInFolder(destination.path, this.getKnowledgeFolder())) {
      return { status: "outside", path: destination.path };
    }
    return { status: "ok", path: destination.path };
  }

  private resolveNativeLinkTarget(link: string, sourcePath: string): string | null {
    let destination = this.app.metadataCache.getFirstLinkpathDest(link, sourcePath);
    if (!destination && link.includes("#")) {
      destination = this.app.metadataCache.getFirstLinkpathDest(link.split("#")[0], sourcePath);
    }
    if (!destination) return null;
    if (destination.path === sourcePath) return null;
    if (destination.extension !== "md" || !isInFolder(destination.path, this.getKnowledgeFolder())) {
      return null;
    }
    return destination.path;
  }

  getLinkZoneItems(centerPath: string): NativeLinkEntry[] {
    return buildLinkZoneItems(this.graph, this.linkIndex, centerPath);
  }

  // ── 中心与笔记打开 ────────────────────────────────────────────────────────

  getCenterPath(): string | null {
    const stored = this.data.ui.centerPath;
    if (stored && this.graph.has(stored)) return stored;
    const root = this.getRootPath();
    if (root && this.graph.has(root)) return root;
    return null;
  }

  async setCenter(path: string): Promise<void> {
    if (!this.graph.has(path)) return;
    if (this.data.ui.centerPath === path) return;
    this.data.ui.centerPath = path;
    await this.persist();
    this.refreshViews();
  }

  /**
   * F08 拖拽设父 / 改父：托盘项与结构节点统一走这里。
   * 单父、成环、根、自指由核心计划校验；松手即写入，不再弹确认框（用户 2026-12-28 确认）。
   */
  async moveNodeToParent(nodePath: string, parentPath: string): Promise<boolean> {
    const plan = planParentChange(this.graph, nodePath, parentPath);
    if (plan.kind === "reject") {
      new Notice(`K-Mind-Brain：${plan.message}`, 4000);
      return false;
    }
    if (plan.kind === "noop") {
      new Notice(`K-Mind-Brain：${plan.message}`, 2200);
      return false;
    }
    const applied = await this.applyRelationSteps(plan.steps);
    if (!applied.ok) {
      new Notice(`K-Mind-Brain：${applied.message ?? "写入失败"}`, 4000);
      return false;
    }
    this.selectPath(plan.selectedPath);
    new Notice(`K-Mind-Brain：${plan.message}`, 2600);
    return true;
  }

  /** 图中节点拖入未归类托盘：移除父节点（kmb_parent），该节点及其后代成为未归类（松手即生效）。 */
  async detachNodeToTray(nodePath: string): Promise<boolean> {
    const plan = planNodeDetach(this.graph, nodePath);
    if (plan.kind === "reject") {
      new Notice(`K-Mind-Brain：${plan.message}`, 4000);
      return false;
    }
    if (plan.kind === "noop") {
      new Notice(`K-Mind-Brain：${plan.message}`, 2200);
      return false;
    }
    const applied = await this.applyRelationSteps(plan.steps);
    if (!applied.ok) {
      new Notice(`K-Mind-Brain：${applied.message ?? "写入失败"}`, 4000);
      return false;
    }
    this.selectPath(plan.selectedPath);
    new Notice(`K-Mind-Brain：${plan.message}`, 2600);
    return true;
  }

  /**
   * 文件列表拖入知识区外的 Markdown 笔记：原生移动到知识区根目录（不复制），
   * 再设父（parentPath）或移入未归类（null）。移动或写入失败时回滚。
   */
  async importExternalNotes(
    sourcePaths: string[],
    parentPath: string | null
  ): Promise<boolean> {
    if (parentPath !== null && !this.graph.has(parentPath)) {
      new Notice("K-Mind-Brain：目标节点已不在知识区", 4000);
      return false;
    }
    const plans = planExternalNoteImports(
      sourcePaths,
      this.getKnowledgeFolder(),
      this.app.vault.getAllLoadedFiles().map((file) => file.path)
    );
    if (plans.length === 0) {
      new Notice("K-Mind-Brain：没有可移入的外部 Markdown 笔记", 2600);
      return false;
    }

    const moved: { plan: ExternalNoteImportPlan; file: TFile }[] = [];
    const rollbackMoves = async (): Promise<number> => {
      let failures = 0;
      for (const item of [...moved].reverse()) {
        const current = this.app.vault.getAbstractFileByPath(item.plan.targetPath);
        if (!(current instanceof TFile)) {
          failures += 1;
          continue;
        }
        try {
          await this.app.fileManager.renameFile(current, item.plan.sourcePath);
        } catch (error) {
          failures += 1;
          console.error(
            "[K-Mind-Brain] 回滚外部笔记移动失败",
            item.plan.targetPath,
            error
          );
        }
      }
      return failures;
    };
    const rollbackNotice = (failures: number): string =>
      failures > 0
        ? `；有 ${failures} 篇未能移回原路径，请检查`
        : "，已移回原路径";

    try {
      for (const plan of plans) {
        const source = this.app.vault.getAbstractFileByPath(plan.sourcePath);
        if (!(source instanceof TFile)) throw new Error(`找不到笔记：${plan.sourcePath}`);
        await this.ensureFolderForPath(plan.targetPath);
        await this.app.fileManager.renameFile(source, plan.targetPath);
        const movedFile = this.app.vault.getAbstractFileByPath(plan.targetPath);
        if (!(movedFile instanceof TFile)) {
          throw new Error(`移动后找不到笔记：${plan.targetPath}`);
        }
        moved.push({ plan, file: movedFile });
      }
      await this.waitForFileCaches(moved.map((item) => item.file));

      const applied = await this.applyRelationSteps(
        moved.map((item) => ({
          kind: "update" as const,
          path: item.plan.targetPath,
          parentPath,
        }))
      );
      if (!applied.ok) {
        const failures = await rollbackMoves();
        this.rebuildGraph();
        new Notice(
          `K-Mind-Brain：${applied.message ?? "写入失败"}${rollbackNotice(failures)}`,
          5000
        );
        return false;
      }

      this.selectPath(moved[0]?.plan.targetPath ?? null);
      const firstTitle = moved[0]?.file.basename ?? "笔记";
      const single = moved.length === 1;
      const targetTitle =
        parentPath === null ? null : this.graph.get(parentPath)?.title ?? parentPath;
      const message = single
        ? targetTitle === null
          ? `已将「${firstTitle}」移入知识区未归类托盘`
          : `已将「${firstTitle}」移入知识区并挂到「${targetTitle}」下`
        : targetTitle === null
          ? `已将 ${moved.length} 篇笔记移入知识区未归类托盘`
          : `已将 ${moved.length} 篇笔记移入知识区并挂到「${targetTitle}」下`;
      new Notice(`K-Mind-Brain：${message}`, 2800);
      return true;
    } catch (error) {
      const failures = await rollbackMoves();
      this.rebuildGraph();
      new Notice(
        `K-Mind-Brain：移入知识区失败（${this.errorMessage(error)}）${rollbackNotice(
          failures
        )}`,
        5000
      );
      return false;
    }
  }

  /** 移动后先等元数据缓存就绪，保证关系写入失败时能恢复外部笔记原有的 kmb_parent。 */
  private async waitForFileCaches(files: TFile[]): Promise<void> {
    if (files.length === 0) return;
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (files.every((file) => this.app.metadataCache.getFileCache(file) !== null)) return;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  }

  async copyObsidianLink(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const sourcePath = this.getCenterPath() ?? this.getRootPath();
    const link = this.app.fileManager.generateMarkdownLink(file, sourcePath);
    try {
      await navigator.clipboard.writeText(link);
      new Notice(`K-Mind-Brain：已复制 ${link}`);
    } catch (error) {
      new Notice(`K-Mind-Brain：复制链接失败（${this.errorMessage(error)}）`);
    }
  }

  /** F06 节点删除：按用户设置决定是否先确认；根不可删；删除走 Obsidian 自己的 trashFile。 */
  async deleteNotes(paths: string[]): Promise<void> {
    const uniquePaths = [...new Set(paths)].filter((path) => this.graph.has(path));
    if (uniquePaths.length === 0) return;
    if (uniquePaths.includes(this.getRootPath())) {
      new Notice("K-Mind-Brain：根笔记不能删除");
      return;
    }
    const files = uniquePaths
      .map((path) => this.app.vault.getAbstractFileByPath(path))
      .filter((file): file is TFile => file instanceof TFile);
    if (files.length === 0) {
      new Notice("K-Mind-Brain：找不到要删除的笔记");
      return;
    }

    const deleting = new Set(files.map((file) => file.path));
    const affectedChildren = new Set<string>();
    for (const file of files) {
      for (const child of this.graph.getChildren(file.path)) {
        if (!deleting.has(child)) affectedChildren.add(child);
      }
    }
    const mode = this.data.settings.deleteReminder;
    const shouldConfirm = mode === "always" || (mode === "batch" && files.length > 1);
    if (shouldConfirm) {
      const names = files.slice(0, 6).map((file) => this.graph.get(file.path)?.title ?? file.basename);
      const list = files.length > 6 ? `${names.join("、")} 等 ${files.length} 篇` : names.join("、");
      const details: string[] = [];
      if (affectedChildren.size > 0) {
        details.push(
          `另有 ${affectedChildren.size} 个子节点会失去父节点，进入未归类（不会被一起删除）。`
        );
      }
      const confirmed = await confirmDialog(this.app, {
        title: files.length > 1 ? `删除 ${files.length} 篇笔记` : "删除笔记",
        message:
          files.length > 1
            ? `将删除以下 ${files.length} 篇笔记：${list}。`
            : `将删除笔记「${list}」。`,
        details,
        confirmLabel: "删除",
        cancelLabel: "取消",
      });
      if (!confirmed) return;
    }

    let deleted = 0;
    let failed = 0;
    for (const file of files) {
      try {
        const ok = await this.app.fileManager.trashFile(file);
        if (ok) deleted += 1;
        else failed += 1;
      } catch (error) {
        failed += 1;
        console.error("[K-Mind-Brain] 删除笔记失败", file.path, error);
      }
    }
    this.scheduleRebuild();
    if (failed > 0) {
      new Notice(`K-Mind-Brain：已删除 ${deleted} 篇，${failed} 篇未能删除`);
    } else if (deleted > 0) {
      new Notice(`K-Mind-Brain：已删除 ${deleted} 篇笔记`);
    }
  }

  /** F07 问题逐项修复：移除失效父链接 / 根被写父，或只保留多值第一个父链接；不静默批量改。 */
  async repairIssue(issue: GraphIssue): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(issue.path);
    if (!(file instanceof TFile)) {
      new Notice("K-Mind-Brain：找不到要修复的笔记");
      return;
    }
    try {
      await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
        if (issue.kind === "multiple-parent-values") {
          const values = flattenStrings(frontmatter.kmb_parent);
          if (values.length > 0) frontmatter.kmb_parent = values[0];
          else delete frontmatter.kmb_parent;
        } else {
          delete frontmatter.kmb_parent;
        }
      });
      await this.waitForFrontmatter(issue.path, (frontmatter) => {
        if (!frontmatter) return true;
        if (issue.kind === "multiple-parent-values") {
          return flattenStrings(frontmatter.kmb_parent).length <= 1;
        }
        return frontmatter.kmb_parent === undefined || frontmatter.kmb_parent === null;
      });
      this.rebuildGraph();
      new Notice("K-Mind-Brain：已修复结构问题");
    } catch (error) {
      new Notice(`K-Mind-Brain：修复失败（${this.errorMessage(error)}）`);
    }
  }

  private async waitForFrontmatter(
    path: string,
    predicate: (frontmatter: Record<string, unknown> | undefined) => boolean
  ): Promise<void> {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return;
      const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter as
        | Record<string, unknown>
        | undefined;
      if (predicate(frontmatter)) return;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  }

  // ── 新建节点 / 节点内命名 / 关联（F1 / F2）────────────────────────────────

  /**
   * Obsidian 默认用 F1 触发 app:open-help。窗口捕获 listener 虽然能收到 F1，
   * 但帮助命令会在它之前执行并打开帮助窗口；这里仅把“视图可见且无模态框时”的
   * 帮助命令转发为节点内联新建，其余情况保持原帮助行为。卸载时恢复原回调。
   */
  private installF1HelpGuard(): void {
    const registry = (this.app as unknown as { commands?: ObsidianCommandsRegistry }).commands;
    const command = registry?.commands?.["app:open-help"];
    if (!command || typeof command.callback !== "function") return;
    const original = command.callback;
    const wrapped = (...args: unknown[]): unknown => {
      if (!document.hasFocus()) return original.apply(command, args);
      if (document.querySelector(".modal-container")) return original.apply(command, args);
      const view = this.getVisibleRelationView();
      if (view) {
        view.beginInlineCreateFromF1();
        return;
      }
      return original.apply(command, args);
    };
    command.callback = wrapped;
    this.restoreHelpCallback = () => {
      if (command.callback === wrapped) command.callback = original;
    };

    const editCommand = registry?.commands?.["workspace:edit-file-title"];
    if (editCommand && typeof editCommand.checkCallback === "function") {
      const originalCheck = editCommand.checkCallback;
      const wrappedCheck = (checking: boolean): boolean | void => {
        if (document.hasFocus() && !document.querySelector(".modal-container")) {
          const active = document.activeElement;
          const view = this.getVisibleRelationView();
          if (
            view &&
            active instanceof HTMLElement &&
            view.contentEl.contains(active)
          ) {
            if (!checking) view.beginInlineRenameFromF2();
            return true;
          }
        }
        return originalCheck(checking);
      };
      editCommand.checkCallback = wrappedCheck;
      this.restoreF2Callback = () => {
        if (editCommand.checkCallback === wrappedCheck) {
          editCommand.checkCallback = originalCheck;
        }
      };
    }
  }

  private getVisibleRelationView(): KmbFocusView | null {
    for (const leaf of this.app.workspace.getLeavesOfType(KMB_VIEW_TYPE)) {
      if (leaf.view instanceof KmbFocusView && leaf.view.isVisible()) return leaf.view;
    }
    return null;
  }

  openNodeColorPicker(path: string, anchor?: PopoverAnchor): void {
    if (!this.graph.has(path)) {
      new Notice("K-Mind-Brain：找不到要设置颜色的节点");
      return;
    }
    openNodeColorPopover(this, path, anchor);
  }

  /** 手动节点颜色：写入 / 删除笔记属性 kmb_color；不涉及 kq 语义。 */
  async setNodeColor(path: string, color: string | null): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice("K-Mind-Brain：找不到要设置颜色的笔记");
      return false;
    }
    const normalized = color === null ? null : normalizeHexColor(color);
    if (color !== null && normalized === null) {
      new Notice("K-Mind-Brain：颜色格式无效（应为 #RRGGBB）");
      return false;
    }
    if ((this.graph.get(path)?.color ?? null) === normalized) return true;
    try {
      await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
        if (normalized === null) delete frontmatter.kmb_color;
        else frontmatter.kmb_color = normalized;
      });
      await this.waitForFrontmatter(
        path,
        (frontmatter) => normalizeHexColor(frontmatter?.kmb_color) === normalized
      );
      this.rebuildGraph();
      return true;
    } catch (error) {
      new Notice(`K-Mind-Brain：设置节点颜色失败（${this.errorMessage(error)}）`);
      return false;
    }
  }

  /** 同父兄弟拖拽排序：写入 / 更新整组 kmb_order（10、20、30…），失败时回滚。 */
  async reorderSiblings(parentPath: string, orderedPaths: string[]): Promise<boolean> {
    if (!this.graph.has(parentPath)) {
      new Notice("K-Mind-Brain：找不到父节点，无法排序");
      return false;
    }
    const children = this.graph.getChildren(parentPath);
    const currentSet = new Set(children);
    if (
      orderedPaths.length !== children.length ||
      new Set(orderedPaths).size !== orderedPaths.length ||
      orderedPaths.some((path) => !currentSet.has(path))
    ) {
      new Notice("K-Mind-Brain：兄弟顺序已变化，请重试");
      return false;
    }
    const changes = orderedPaths
      .map((path, index) => ({ path, order: orderValueForIndex(index) }))
      .filter((change) => (this.graph.get(change.path)?.order ?? null) !== change.order);
    if (changes.length === 0) return true;

    const snapshots: { path: string; previous: unknown }[] = [];
    try {
      for (const change of changes) {
        const file = this.app.vault.getAbstractFileByPath(change.path);
        if (!(file instanceof TFile)) throw new Error(`找不到笔记：${change.path}`);
        const raw = this.app.metadataCache.getFileCache(file)?.frontmatter?.kmb_order;
        snapshots.push({
          path: change.path,
          previous: raw === undefined ? undefined : cloneFrontmatterValue(raw),
        });
      }
      for (const change of changes) {
        const file = this.app.vault.getAbstractFileByPath(change.path);
        if (!(file instanceof TFile)) throw new Error(`找不到笔记：${change.path}`);
        await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
          frontmatter.kmb_order = change.order;
        });
      }
      for (const change of changes) {
        await this.waitForFrontmatter(
          change.path,
          (frontmatter) => normalizeOrder(frontmatter?.kmb_order) === change.order
        );
      }
      this.rebuildGraph();
      return true;
    } catch (error) {
      for (const snapshot of [...snapshots].reverse()) {
        const file = this.app.vault.getAbstractFileByPath(snapshot.path);
        if (!(file instanceof TFile)) continue;
        try {
          await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
            if (snapshot.previous === undefined || snapshot.previous === null) {
              delete frontmatter.kmb_order;
            } else {
              frontmatter.kmb_order = cloneFrontmatterValue(snapshot.previous);
            }
          });
        } catch (rollbackError) {
          console.error("[K-Mind-Brain] 排序回滚失败", snapshot.path, rollbackError);
        }
      }
      this.rebuildGraph();
      new Notice(`K-Mind-Brain：排序写入失败（${this.errorMessage(error)}）`);
      return false;
    }
  }

  newNotePathForTitle(title: string): string {
    const safe = sanitizeNoteTitle(title);
    const folder = this.getKnowledgeFolder();
    const base = folder.length > 0 ? `${folder}/${safe}` : safe;
    // 大小写不敏感：Windows / macOS 上 "note.md" 与 "Note.md" 不能共存
    return uniqueNotePath(
      base,
      caseInsensitivePathExists(this.app.vault.getAllLoadedFiles().map((file) => file.path))
    );
  }

  selectPath(path: string | null): void {
    for (const leaf of this.app.workspace.getLeavesOfType(KMB_VIEW_TYPE)) {
      if (leaf.view instanceof KmbFocusView) leaf.view.selectPath(path);
    }
  }

  /** F1 内联新建：立即在指定父节点下创建一个「未命名」子节点，不打开中央编辑器。 */
  async createInlineChild(
    parentPath: string
  ): Promise<{ ok: boolean; path?: string; message?: string }> {
    if (!this.graph.has(parentPath)) {
      return { ok: false, message: "父节点已不在知识区" };
    }
    const path = this.newNotePathForTitle("未命名");
    const applied = await this.applyRelationSteps([{ kind: "create", path, parentPath }]);
    if (!applied.ok) return { ok: false, message: applied.message ?? "新建失败" };
    return { ok: true, path };
  }

  /** 节点内联重命名：保留所在文件夹，重名时自动编号；失败时原文件保持不变。 */
  async renameInlineNode(
    path: string,
    title: string
  ): Promise<{ ok: boolean; path?: string; message?: string }> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return { ok: false, message: "找不到要重命名的笔记" };
    const safe = sanitizeNoteTitle(title);
    if (file.basename === safe) return { ok: true, path };
    const folder = dirname(path);
    const base = folder.length > 0 ? `${folder}/${safe}` : safe;
    const taken = this.app.vault
      .getAllLoadedFiles()
      .map((item) => item.path)
      .filter((itemPath) => itemPath !== path);
    const targetPath = uniqueNotePath(base, caseInsensitivePathExists(taken));
    try {
      await this.app.fileManager.renameFile(file, targetPath);
    } catch (error) {
      return { ok: false, message: this.errorMessage(error) };
    }
    await this.waitForGraphPath(targetPath);
    return { ok: true, path: targetPath };
  }

  private async waitForGraphPath(path: string): Promise<void> {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (this.graph.has(path)) return;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    // rename 事件未及时刷新时兜底；路径本身已由 Obsidian 原生重命名完成。
    this.rebuildGraph();
  }

  private async applyRelationSteps(steps: RelationStep[]): Promise<{ ok: boolean; message?: string }> {
    if (steps.length === 0) return { ok: true };
    const allPaths = new Set(this.app.vault.getMarkdownFiles().map((file) => file.path));
    for (const step of steps) {
      if (step.kind === "create") allPaths.add(step.path);
    }
    const linkFor = (targetPath: string): string => linkTextForPath(targetPath, allPaths);

    const snapshots: ParentWriteSnapshot[] = [];
    const expectations: { path: string; parentLink: string | null }[] = [];
    for (const step of steps) {
      expectations.push({
        path: step.path,
        parentLink: step.parentPath === null ? null : linkFor(step.parentPath),
      });
    }

    const setParent = async (file: TFile, parentPath: string | null): Promise<void> => {
      await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
        if (parentPath === null) delete frontmatter.kmb_parent;
        else frontmatter.kmb_parent = toWikilink(linkFor(parentPath));
      });
    };

    try {
      for (const step of steps) {
        if (step.kind === "create") {
          await this.ensureFolderForPath(step.path);
          if (this.app.vault.getAbstractFileByPath(step.path)) {
            throw new Error(`文件已存在：${step.path}`);
          }
          const file = await this.app.vault.create(step.path, "");
          snapshots.push({ path: step.path, created: true, previousParent: undefined });
          if (step.parentPath !== null) await setParent(file, step.parentPath);
          continue;
        }

        const file = this.app.vault.getAbstractFileByPath(step.path);
        if (!(file instanceof TFile)) throw new Error(`找不到笔记：${step.path}`);
        const rawParent = this.app.metadataCache.getFileCache(file)?.frontmatter?.kmb_parent;
        snapshots.push({
          path: step.path,
          created: false,
          previousParent:
            rawParent === undefined ? undefined : cloneFrontmatterValue(rawParent),
        });
        await setParent(file, step.parentPath);
      }
      await this.waitForParentMetadata(expectations);
      this.rebuildGraph();
      return { ok: true };
    } catch (error) {
      const failures = await this.rollbackParentWrites(snapshots);
      this.rebuildGraph();
      const suffix =
        snapshots.length === 0
          ? ""
          : failures > 0
            ? `；有 ${failures} 篇未能自动恢复，请检查`
            : "，已撤销本次写入";
      return { ok: false, message: `写入失败（${this.errorMessage(error)}）${suffix}` };
    }
  }

  private async waitForParentMetadata(
    expectations: { path: string; parentLink: string | null }[]
  ): Promise<void> {
    if (expectations.length === 0) return;
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      let all = true;
      for (const expectation of expectations) {
        const file = this.app.vault.getAbstractFileByPath(expectation.path);
        if (!(file instanceof TFile)) {
          all = false;
          break;
        }
        const rawParent = this.app.metadataCache.getFileCache(file)?.frontmatter?.kmb_parent;
        const links = flattenStrings(rawParent)
          .map((entry) => normalizeLinkText(entry))
          .filter((entry): entry is string => entry !== null);
        if (
          expectation.parentLink === null
            ? links.length > 0
            : links.length === 0 || links[0] !== expectation.parentLink
        ) {
          all = false;
          break;
        }
      }
      if (all) return;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  }

  private async rollbackParentWrites(snapshots: ParentWriteSnapshot[]): Promise<number> {
    let failures = 0;
    for (const snapshot of [...snapshots].reverse()) {
      try {
        const file = this.app.vault.getAbstractFileByPath(snapshot.path);
        if (!(file instanceof TFile)) continue;
        if (snapshot.created) {
          await this.app.vault.delete(file, true);
          continue;
        }
        await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
          if (snapshot.previousParent === undefined || snapshot.previousParent === null) {
            delete frontmatter.kmb_parent;
          } else {
            frontmatter.kmb_parent = cloneFrontmatterValue(snapshot.previousParent);
          }
        });
      } catch (error) {
        failures += 1;
        console.error("[K-Mind-Brain] 回滚 F04 写入失败", snapshot.path, error);
      }
    }
    return failures;
  }

  private async ensureFolderForPath(filePath: string): Promise<void> {
    const folder = dirname(filePath);
    if (!folder) return;
    const existing = this.app.vault.getAbstractFileByPath(folder);
    if (existing instanceof TFolder) return;
    if (existing) throw new Error(`路径被文件占用：${folder}`);
    await this.app.vault.createFolder(folder);
  }

  async openNode(path: string, mode: NoteOpenMode = "reuse"): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice("K-Mind-Brain：找不到这篇笔记");
      return;
    }
    const workspace = this.app.workspace;
    const existingLeaf = this.findOpenLeafForPath(file);
    const mainLeaf = workspace.getMostRecentLeaf(workspace.rootSplit);
    const target = resolveNoteOpenTarget(mode, {
      hasOpenLeaf: existingLeaf !== null,
      mainLeafKind: this.describeMainLeaf(mainLeaf),
      mainLeafPinned: mainLeaf?.getViewState().pinned === true,
    });
    if (target === "focus-existing" && existingLeaf) {
      workspace.setActiveLeaf(existingLeaf, { focus: true });
      return;
    }
    let leaf: WorkspaceLeaf;
    switch (target) {
      case "reuse-main":
        leaf = mainLeaf ?? workspace.getLeaf("tab");
        break;
      case "split-right":
      case "split-down":
        leaf = mainLeaf
          ? workspace.createLeafBySplit(
              mainLeaf,
              target === "split-right" ? "vertical" : "horizontal",
              false
            )
          : workspace.getLeaf("tab");
        break;
      case "new-tab":
      case "focus-existing":
      default:
        leaf = workspace.getLeaf("tab");
        break;
    }
    await leaf.openFile(file, { active: true });
  }

  private findOpenLeafForPath(file: TFile): WorkspaceLeaf | null {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view instanceof FileView && leaf.view.file?.path === file.path) return leaf;
    }
    return null;
  }

  /** 只看主编辑区最近使用的标签页；焦点在右侧栏时不会把侧栏当成分屏基准。 */
  private describeMainLeaf(leaf: WorkspaceLeaf | null): MainLeafKind {
    if (!leaf) return "none";
    const viewType = leaf.view.getViewType();
    if (viewType === "markdown") return "markdown";
    if (viewType === "empty") return "empty";
    return "other";
  }

  private async persist(): Promise<void> {
    await this.saveData(this.data);
  }
}
