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
import { KnowledgeGraph, type GraphEdit, type GraphNode, type KmbFieldEdit } from "./core/graph";
import { linkTextForPath, sanitizeNoteTitle, toWikilink, uniqueNotePath } from "./core/links";
import { rawMetaFromFrontmatter, type RawNodeMeta } from "./core/meta";
import { NativeLinkIndex, type NativeLink } from "./core/native-links";
import {
  planAddReuseParent,
  planDisconnectPrimaryParent,
  planDisconnectRelated,
  planDisconnectReuseParent,
  planDeletionCoordination,
  planRepair,
  planRelationAction,
  planSetPrimaryParent,
  type DeletionPlan,
  type OperationContext,
  type PlanStep,
  type WritePlan,
} from "./core/operations";
import {
  dirname,
  isInFolder,
  newNotePath,
  normalizeFolderPath,
  titleFromPath,
} from "./core/paths";
import { SearchIndex } from "./core/search";
import { KMBSettingTab } from "./settings-tab";
import { effectiveRootPath, normalizeKmbData } from "./settings";
import type { GlobalDepth, KmbData, TargetPickerOptions } from "./types";
import { HelpModal, RenameFallbackModal } from "./modals";
import { KMBView } from "./view/kmb-view";

type RenameRef = { source: string; field: "kmb_parent" | "kmb_reuse" | "kmb_related"; link: string };

interface FileManagerWithPrompt {
  promptForFileRename?: (file: TAbstractFile) => void | Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 把字段编辑写入 Obsidian frontmatter 对象；未涉及字段保持不动。 */
export function applyEditToFrontmatter(fm: Record<string, unknown>, edit: KmbFieldEdit): void {
  if (edit.parent !== undefined) {
    if (edit.parent === null) delete fm.kmb_parent;
    else fm.kmb_parent = toWikilink(edit.parent);
  }
  if (edit.reuse !== undefined) {
    if (edit.reuse === null || edit.reuse.length === 0) delete fm.kmb_reuse;
    else fm.kmb_reuse = edit.reuse.map((link) => toWikilink(link));
  }
  if (edit.related !== undefined) {
    if (edit.related === null || edit.related.length === 0) delete fm.kmb_related;
    else fm.kmb_related = edit.related.map((link) => toWikilink(link));
  }
  if (edit.order !== undefined) {
    if (edit.order === null) delete fm.kmb_order;
    else fm.kmb_order = edit.order;
  }
  if (edit.type !== undefined) {
    if (edit.type === null) delete fm.kmb_type;
    else fm.kmb_type = edit.type;
  }
}

function metaMatchesNode(node: GraphNode | undefined, meta: RawNodeMeta): boolean {
  if (!node) return false;
  if (node.title !== meta.title) return false;
  if (node.order !== meta.order) return false;
  if (node.type !== meta.type) return false;
  if ((node.parent?.link ?? null) !== (meta.parent ?? null)) return false;
  if (node.reuse.length !== meta.reuse.length) return false;
  if (node.related.length !== meta.related.length) return false;
  if (node.aliases.length !== meta.aliases.length) return false;
  for (let i = 0; i < node.reuse.length; i += 1) if (node.reuse[i].link !== meta.reuse[i]) return false;
  for (let i = 0; i < node.related.length; i += 1) if (node.related[i].link !== meta.related[i]) return false;
  for (let i = 0; i < node.aliases.length; i += 1) if (node.aliases[i] !== meta.aliases[i]) return false;
  return true;
}

interface WriteSnapshot {
  path: string;
  created: boolean;
  previous: Record<string, unknown>;
}

const FIELD_YAML_KEYS: [keyof KmbFieldEdit, string][] = [
  ["parent", "kmb_parent"],
  ["reuse", "kmb_reuse"],
  ["related", "kmb_related"],
  ["order", "kmb_order"],
  ["type", "kmb_type"],
];

function cloneFrontmatterValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => cloneFrontmatterValue(entry));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = cloneFrontmatterValue(entry);
    }
    return out;
  }
  return value;
}

export default class KMindBrainPlugin extends Plugin {
  data: KmbData = normalizeKmbData(null);
  graph: KnowledgeGraph = new KnowledgeGraph(() => null);
  searchIndex = new SearchIndex();
  linkIndex = new NativeLinkIndex();
  selectedPath: string | null = null;
  ready = false;
  nativeLinksReady = false;

  private saveChain: Promise<void> = Promise.resolve();
  private reindexTimer: number | null = null;
  private nativeLinksTimer: number | null = null;
  private initialResolved = false;

  override async onload(): Promise<void> {
    this.data = normalizeKmbData(await this.loadData());
    this.registerView(KMB_VIEW_TYPE, (leaf: WorkspaceLeaf) => new KMBView(leaf, this));
    this.addRibbonIcon(KMB_ICON, "K-Mind-Brain：打开知识区视图", () => {
      void this.activateView("sidebar");
    });
    this.addSettingTab(new KMBSettingTab(this.app, this));
    this.registerCommands();
    this.registerEvents();
    this.app.workspace.onLayoutReady(() => {
      void this.initialize();
    });
  }

  override onunload(): void {
    if (this.reindexTimer !== null) window.clearTimeout(this.reindexTimer);
    if (this.nativeLinksTimer !== null) window.clearTimeout(this.nativeLinksTimer);
    this.app.workspace.detachLeavesOfType(KMB_VIEW_TYPE);
  }

  // ── 基础状态 ──────────────────────────────────────────────────────────────

  getKnowledgeFolder(): string {
    return this.data.settings.knowledgeFolder;
  }

  getRootPath(): string {
    return effectiveRootPath(this.data);
  }

  folderExists(): boolean {
    const folder = this.getKnowledgeFolder();
    if (!folder) return false;
    const target = this.app.vault.getAbstractFileByPath(folder);
    return target instanceof TFolder;
  }

  hasRoot(): boolean {
    return this.graph.has(this.getRootPath());
  }

  titleOfPath(path: string): string {
    return this.graph.get(path)?.title ?? titleFromPath(path);
  }

  operationContext(): OperationContext {
    return {
      linkFor: (targetPath) => this.linkFor(targetPath),
      newNotePath: (title) => this.newNotePath(title),
    };
  }

  linkFor(targetPath: string): string {
    const paths: string[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) paths.push(file.path);
    return linkTextForPath(targetPath, paths);
  }

  newNotePath(title: string): string {
    const safe = sanitizeNoteTitle(title);
    const folder = this.getKnowledgeFolder();
    const base = newNotePath(folder, this.data.settings.newNoteSubfolder, safe).replace(/\.md$/i, "");
    return uniqueNotePath(base, (candidate) => this.app.vault.getAbstractFileByPath(candidate) !== null);
  }

  getTFile(path: string): TFile | null {
    const file = this.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? file : null;
  }

  persist(): Promise<void> {
    const write = async (): Promise<void> => {
      try {
        await this.saveData(this.data);
      } catch (error) {
        new Notice(`K-Mind-Brain：无法保存插件数据（${errorMessage(error)}）`, 6000);
      }
    };
    this.saveChain = this.saveChain.then(write, write);
    return this.saveChain;
  }

  private notify(message: string, timeout = 3000): void {
    new Notice(`K-Mind-Brain：${message}`, timeout);
  }

  // ── 初始化与索引 ──────────────────────────────────────────────────────────

  async initialize(): Promise<void> {
    try {
      this.initialResolved = false;
      await this.rebuildIndex();
      this.ready = true;
      this.ensureCenterValid();
      this.refreshViews();
      this.scheduleNativeLinksRebuild(60);
    } catch (error) {
      this.notify(`初始化失败：${errorMessage(error)}`, 8000);
      console.error("[K-Mind-Brain] initialize failed", error);
    }
  }

  private resolveLink(link: string, sourcePath: string): { path: string; inArea: boolean } | null {
    const dest = this.app.metadataCache.getFirstLinkpathDest(link, sourcePath);
    if (!dest) return null;
    const inArea =
      dest.extension.toLowerCase() === "md" && isInFolder(dest.path, this.getKnowledgeFolder());
    return { path: dest.path, inArea };
  }

  async rebuildIndex(): Promise<void> {
    const folder = this.getKnowledgeFolder();
    const rootPath = this.getRootPath();
    const graph = new KnowledgeGraph((link, source) => this.resolveLink(link, source), rootPath);
    if (folder) {
      for (const file of this.app.vault.getMarkdownFiles()) {
        if (!isInFolder(file.path, folder)) continue;
        const cache = this.app.metadataCache.getFileCache(file);
        graph.upsertNode(rawMetaFromFrontmatter(file.path, cache?.frontmatter));
      }
    }
    graph.resolveAllLinks();
    graph.rebuildDerived();
    this.graph = graph;
    this.searchIndex.rebuild(graph);
    if (this.selectedPath !== null && !graph.has(this.selectedPath)) this.selectedPath = null;
    this.ensureCenterValid();
    this.refreshViews();
  }

  private ensureCenterValid(persist = true): boolean {
    const current = this.data.ui.centerPath;
    if (current && this.graph.has(current)) return false;
    const root = this.getRootPath();
    let next = "";
    if (root && this.graph.has(root)) next = root;
    if (next === current) return false;
    this.data.ui.centerPath = next;
    if (persist) void this.persist();
    return true;
  }

  private refreshWithCenter(): void {
    this.ensureCenterValid();
    this.refreshViews();
  }

  refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(KMB_VIEW_TYPE)) {
      if (leaf.view instanceof KMBView) leaf.view.requestRender();
    }
  }

  /** 只更新选中高亮，不重建视图（避免滚动位置跳动）。 */
  updateSelectionViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(KMB_VIEW_TYPE)) {
      if (leaf.view instanceof KMBView) leaf.view.updateSelection();
    }
  }

  scheduleFullReindex(delay = 140): void {
    if (this.reindexTimer !== null) window.clearTimeout(this.reindexTimer);
    this.reindexTimer = window.setTimeout(() => {
      this.reindexTimer = null;
      void this.rebuildIndex().then(() => {
        this.refreshViews();
        this.scheduleNativeLinksRebuild();
      });
    }, delay);
  }

  // ── Obsidian 原生链接索引 ─────────────────────────────────────────────────

  private extractNativeLinks(file: TFile): NativeLink[] {
    const cache = this.app.metadataCache.getFileCache(file);
    const links: NativeLink[] = [];
    for (const link of cache?.links ?? []) {
      const dest = this.app.metadataCache.getFirstLinkpathDest(link.link, file.path);
      links.push({ raw: link.link, target: dest ? dest.path : null });
    }
    return links;
  }

  scheduleNativeLinksRebuild(delay = 150): void {
    if (this.nativeLinksTimer !== null) window.clearTimeout(this.nativeLinksTimer);
    this.nativeLinksTimer = window.setTimeout(() => {
      this.nativeLinksTimer = null;
      this.rebuildNativeLinks();
    }, delay);
  }

  rebuildNativeLinks(): void {
    const index = new NativeLinkIndex();
    for (const file of this.app.vault.getMarkdownFiles()) {
      index.setFileLinks(file.path, this.extractNativeLinks(file));
    }
    this.linkIndex = index;
    this.nativeLinksReady = true;
    this.refreshViews();
  }

  // ── 事件 ──────────────────────────────────────────────────────────────────

  private registerEvents(): void {
    this.registerEvent(
      this.app.vault.on("create", (file) => {
        void this.onVaultCreate(file);
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        this.onVaultDelete(file);
      })
    );
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        void this.onVaultRename(file, oldPath);
      })
    );
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        this.onMetadataChanged(file);
      })
    );
    this.registerEvent(
      this.app.metadataCache.on("resolved", () => {
        this.onMetadataResolved();
      })
    );
    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        this.onFileOpen(file);
      })
    );
  }

  private onVaultCreate(file: TAbstractFile): void {
    if (!this.ready) return;
    if (file instanceof TFolder) {
      if (file.path === this.getKnowledgeFolder()) this.refreshViews();
      return;
    }
    if (!(file instanceof TFile)) return;
    const folder = this.getKnowledgeFolder();
    if (file.extension.toLowerCase() === "md") {
      if (isInFolder(file.path, folder)) {
        const cache = this.app.metadataCache.getFileCache(file);
        this.graph.upsertNode(rawMetaFromFrontmatter(file.path, cache?.frontmatter));
        this.graph.resolveAllLinks();
        this.graph.rebuildDerived();
        this.searchIndex.rebuild(this.graph);
        this.refreshWithCenter();
      } else {
        // 区外笔记出现可能改变 kmb_* 链接的解析结果
        this.graph.resolveAllLinks();
        this.graph.rebuildDerived();
        this.refreshWithCenter();
      }
    }
    this.scheduleNativeLinksRebuild();
  }

  private onVaultDelete(file: TAbstractFile): void {
    if (!this.ready) return;
    if (file instanceof TFolder) {
      const prefix = `${file.path}/`;
      let changed = false;
      for (const node of this.graph.nodeList()) {
        if (node.path === file.path || node.path.startsWith(prefix)) {
          this.graph.removeNode(node.path);
          changed = true;
        }
      }
      if (changed) {
        this.searchIndex.rebuild(this.graph);
      }
      if (this.selectedPath !== null && !this.graph.has(this.selectedPath)) this.selectedPath = null;
      this.graph.resolveAllLinks();
      this.graph.rebuildDerived();
      this.refreshWithCenter();
      this.scheduleNativeLinksRebuild();
      return;
    }
    if (file instanceof TFile) {
      const inArea = isInFolder(file.path, this.getKnowledgeFolder());
      if (inArea) {
        this.graph.removeNode(file.path);
        this.searchIndex.rebuild(this.graph);
      }
      if (this.selectedPath === file.path) this.selectedPath = null;
      this.graph.resolveAllLinks();
      this.graph.rebuildDerived();
      this.refreshWithCenter();
      this.scheduleNativeLinksRebuild();
    }
  }

  private onMetadataChanged(file: TFile): void {
    if (!this.ready) return;
    if (file.extension.toLowerCase() === "md") {
      this.linkIndex.setFileLinks(file.path, this.extractNativeLinks(file));
    }
    if (!isInFolder(file.path, this.getKnowledgeFolder())) return;
    const cache = this.app.metadataCache.getFileCache(file);
    const meta = rawMetaFromFrontmatter(file.path, cache?.frontmatter);
    const node = this.graph.get(file.path);
    if (node && metaMatchesNode(node, meta)) return;
    this.graph.upsertNode(meta);
    this.graph.rebuildDerived();
    this.searchIndex.rebuild(this.graph);
    this.refreshWithCenter();
  }

  private onMetadataResolved(): void {
    if (!this.ready || this.initialResolved) return;
    this.initialResolved = true;
    this.graph.resolveAllLinks();
    this.graph.rebuildDerived();
    this.searchIndex.rebuild(this.graph);
    this.refreshWithCenter();
    this.scheduleNativeLinksRebuild();
  }

  private onFileOpen(file: TFile | null): void {
    if (!this.ready || !file) return;
    if (!this.graph.has(file.path)) return;
    let changed = false;
    if (this.selectedPath !== file.path) {
      this.selectedPath = file.path;
      changed = true;
    }
    if (this.data.settings.syncCenterWithActive && this.data.ui.centerPath !== file.path) {
      this.data.ui.centerPath = file.path;
      void this.persist();
      changed = true;
    }
    if (changed) this.updateSelectionViews();
  }

  private captureRenameRefs(oldPath: string): RenameRef[] {
    const refs: RenameRef[] = [];
    for (const node of this.graph.nodes.values()) {
      if (node.parent && node.parent.target === oldPath) {
        refs.push({ source: node.path, field: "kmb_parent", link: node.parent.link });
      }
      for (const ref of node.reuse) {
        if (ref.target === oldPath) refs.push({ source: node.path, field: "kmb_reuse", link: ref.link });
      }
      for (const ref of node.related) {
        if (ref.target === oldPath) refs.push({ source: node.path, field: "kmb_related", link: ref.link });
      }
    }
    return refs;
  }

  private async onVaultRename(file: TAbstractFile, oldPath: string): Promise<void> {
    if (!this.ready) return;
    const folder = this.getKnowledgeFolder();
    let persistNeeded = false;

    if (file instanceof TFolder) {
      const newForestPath = file.path;
      if (oldPath === folder) {
        this.data.settings.knowledgeFolder = newForestPath;
        persistNeeded = true;
      } else if (folder.startsWith(`${oldPath}/`)) {
        this.data.settings.knowledgeFolder = `${newForestPath}${folder.slice(oldPath.length)}`;
        persistNeeded = true;
      }
      if (this.data.settings.rootPath.startsWith(`${oldPath}/`)) {
        this.data.settings.rootPath = `${newForestPath}${this.data.settings.rootPath.slice(oldPath.length)}`;
        persistNeeded = true;
      }
      this.remapUiPaths(oldPath, newForestPath);
      if (persistNeeded) void this.persist();
      this.refreshWithCenter();
      if (
        isInFolder(oldPath, this.getKnowledgeFolder()) ||
        isInFolder(newForestPath, this.getKnowledgeFolder()) ||
        oldPath === this.getKnowledgeFolder() ||
        newForestPath === this.getKnowledgeFolder()
      ) {
        this.scheduleFullReindex();
      }
      this.scheduleNativeLinksRebuild();
      return;
    }

    if (!(file instanceof TFile)) return;
    const oldRoot = this.getRootPath();
    const oldNode = this.graph.get(oldPath);
    const oldInArea = isInFolder(oldPath, folder);
    const newInArea = isInFolder(file.path, folder) && file.extension.toLowerCase() === "md";
    const refs = this.captureRenameRefs(oldPath);

    if (oldPath === oldRoot) {
      this.data.settings.rootPath = file.path;
      persistNeeded = true;
    }
    if (this.data.ui.centerPath === oldPath) this.data.ui.centerPath = file.path;
    if (this.selectedPath === oldPath) this.selectedPath = file.path;
    this.remapUiPaths(oldPath, file.path);

    if (oldInArea || newInArea) {
      if (oldInArea) this.graph.removeNode(oldPath);
      if (newInArea) {
        const cache = this.app.metadataCache.getFileCache(file);
        let meta: RawNodeMeta;
        if (cache?.frontmatter) {
          meta = rawMetaFromFrontmatter(file.path, cache.frontmatter);
        } else if (oldNode) {
          meta = {
            path: file.path,
            title: titleFromPath(file.path),
            aliases: oldNode.aliases,
            parent: oldNode.parent?.link ?? null,
            reuse: oldNode.reuse.map((ref) => ref.link),
            related: oldNode.related.map((ref) => ref.link),
            order: oldNode.order,
            type: oldNode.type,
          };
        } else {
          meta = rawMetaFromFrontmatter(file.path, undefined);
        }
        this.graph.upsertNode(meta);
      }
      this.graph.setRootPath(this.getRootPath());
      this.graph.resolveAllLinks();
      this.graph.rebuildDerived();
      this.searchIndex.rebuild(this.graph);
      this.refreshWithCenter();
      if (refs.length > 0) {
        window.setTimeout(() => {
          void this.repairLinksAfterRename(refs, file.path, newInArea);
        }, 350);
      }
    } else {
      this.graph.resolveAllLinks();
      this.graph.rebuildDerived();
      this.refreshWithCenter();
    }
    if (persistNeeded) void this.persist();
    this.scheduleNativeLinksRebuild();
  }

  private remapUiPaths(oldPath: string, newPath: string): void {
    const ui = this.data.ui;
    if (ui.centerPath === oldPath) ui.centerPath = newPath;
    const remap = (paths: string[]): string[] =>
      paths.map((path) => {
        if (path === oldPath) return newPath;
        if (path.startsWith(`${oldPath}/`)) return `${newPath}${path.slice(oldPath.length)}`;
        return path;
      });
    ui.collapsed = [...new Set(remap(ui.collapsed))];
    ui.locallyExpanded = [...new Set(remap(ui.locallyExpanded))];
  }

  /** 重命名后修复仍指向旧路径的 kmb_* 链接（Obsidian 自动更新关闭时尤其需要）。 */
  private async repairLinksAfterRename(refs: RenameRef[], newPath: string, newInArea: boolean): Promise<void> {
    if (!newInArea || refs.length === 0) return;
    const newLink = this.linkFor(newPath);
    const bySource = new Map<string, Map<RenameRef["field"], Set<string>>>();
    for (const ref of refs) {
      const file = this.getTFile(ref.source);
      if (!file) continue;
      const cache = this.app.metadataCache.getFileCache(file);
      const meta = rawMetaFromFrontmatter(ref.source, cache?.frontmatter);
      const current =
        ref.field === "kmb_parent"
          ? meta.parent === null
            ? []
            : [meta.parent]
          : ref.field === "kmb_reuse"
            ? meta.reuse
            : meta.related;
      if (!current.includes(ref.link)) continue; // Obsidian 已经自动更新或已被手动修改
      let fields = bySource.get(ref.source);
      if (!fields) {
        fields = new Map();
        bySource.set(ref.source, fields);
      }
      let links = fields.get(ref.field);
      if (!links) {
        links = new Set();
        fields.set(ref.field, links);
      }
      links.add(ref.link);
    }
    const edits: { path: string; edit: KmbFieldEdit }[] = [];
    for (const [source, fields] of bySource) {
      const file = this.getTFile(source);
      if (!file) continue;
      const meta = rawMetaFromFrontmatter(source, this.app.metadataCache.getFileCache(file)?.frontmatter);
      const edit: KmbFieldEdit = {};
      const replaceAll = (list: string[], oldLinks: Set<string>): string[] =>
        list.map((entry) => (oldLinks.has(entry) ? newLink : entry));
      if (fields.has("kmb_parent") && meta.parent) edit.parent = newLink;
      if (fields.has("kmb_reuse")) edit.reuse = replaceAll(meta.reuse, fields.get("kmb_reuse") as Set<string>);
      if (fields.has("kmb_related")) edit.related = replaceAll(meta.related, fields.get("kmb_related") as Set<string>);
      if (Object.keys(edit).length > 0) edits.push({ path: source, edit });
    }
    if (edits.length > 0) {
      await this.writeEdits(edits);
    }
  }

  // ── 写入 ──────────────────────────────────────────────────────────────────

  async ensureFolderExists(folder: string): Promise<void> {
    const normalized = normalizeFolderPath(folder);
    if (!normalized) return;
    let prefix = "";
    for (const segment of normalized.split("/")) {
      prefix = prefix ? `${prefix}/${segment}` : segment;
      const existing = this.app.vault.getAbstractFileByPath(prefix);
      if (existing instanceof TFolder) continue;
      if (existing) throw new Error(`路径被文件占用：${prefix}`);
      await this.app.vault.createFolder(prefix);
    }
  }

  private async ensureFolderForPath(filePath: string): Promise<void> {
    const folder = dirname(filePath);
    if (folder) await this.ensureFolderExists(folder);
  }

  private optimisticAfterWrites(created: PlanStep[], updates: { path: string; edit: KmbFieldEdit }[]): void {
    for (const step of created) {
      this.graph.addNodeFromEdit(step.path, step.edit, step.title);
    }
    const edits: GraphEdit[] = updates.map((item) => ({ path: item.path, edit: item.edit }));
    if (edits.length > 0) this.graph.applyEdits(edits);
    this.graph.resolveAllLinks();
    this.graph.rebuildDerived();
    this.searchIndex.rebuild(this.graph);
    this.refreshViews();
    this.scheduleNativeLinksRebuild();
  }

  private snapshotTouchedFields(file: TFile, edit: KmbFieldEdit): Record<string, unknown> {
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter as
      | Record<string, unknown>
      | undefined;
    const snapshot: Record<string, unknown> = {};
    for (const [field, yamlKey] of FIELD_YAML_KEYS) {
      if (edit[field] === undefined) continue;
      snapshot[yamlKey] = cloneFrontmatterValue(frontmatter ? frontmatter[yamlKey] : undefined);
    }
    return snapshot;
  }

  /** 写入失败时按相反顺序尽力恢复已改动文件；返回未能恢复的文件数。 */
  private async rollbackSnapshots(snapshots: WriteSnapshot[]): Promise<number> {
    let failures = 0;
    for (const snapshot of [...snapshots].reverse()) {
      const file = this.getTFile(snapshot.path);
      if (!file) continue;
      try {
        if (snapshot.created) {
          await this.app.vault.delete(file, true);
        } else {
          await this.app.fileManager.processFrontMatter(file, (fm) => {
            const target = fm as Record<string, unknown>;
            for (const [key, value] of Object.entries(snapshot.previous)) {
              if (value === undefined || value === null) delete target[key];
              else target[key] = cloneFrontmatterValue(value);
            }
          });
        }
      } catch (error) {
        failures += 1;
        console.error("[K-Mind-Brain] 回滚写入失败", snapshot.path, error);
      }
    }
    return failures;
  }

  private reportWriteFailure(error: unknown, snapshots: WriteSnapshot[], failures: number): void {
    if (snapshots.length === 0 || failures > 0) {
      this.notify(
        `写入失败（${errorMessage(error)}）${
          failures > 0 ? `；有 ${failures} 篇笔记未能自动恢复，请检查` : ""
        }`,
        8000
      );
    } else if (snapshots.length > 0) {
      this.notify(`写入失败（${errorMessage(error)}），已撤销本次写入`, 8000);
    } else {
      this.notify(`写入失败（${errorMessage(error)}）`, 8000);
    }
  }

  /** 写入一组字段编辑（仅更新已有笔记）。失败时尽力回滚并重新读取知识区。 */
  async writeEdits(edits: { path: string; edit: KmbFieldEdit }[]): Promise<boolean> {
    if (edits.length === 0) return true;
    const snapshots: WriteSnapshot[] = [];
    try {
      for (const { path, edit } of edits) {
        const file = this.getTFile(path);
        if (!file) throw new Error(`找不到笔记：${path}`);
        snapshots.push({ path, created: false, previous: this.snapshotTouchedFields(file, edit) });
        await this.app.fileManager.processFrontMatter(file, (fm) => applyEditToFrontmatter(fm, edit));
      }
    } catch (error) {
      const failures = await this.rollbackSnapshots(snapshots);
      await this.rebuildIndex();
      this.reportWriteFailure(error, snapshots, failures);
      return false;
    }
    this.optimisticAfterWrites([], edits);
    return true;
  }

  async applyPlan(plan: WritePlan): Promise<boolean> {
    if (plan.rejected) {
      this.notify(plan.rejected);
      return false;
    }
    for (const noticeText of plan.notices) this.notify(noticeText, 2600);
    if (plan.steps.length === 0) {
      if (plan.selectedPath && this.graph.has(plan.selectedPath)) {
        this.selectedPath = plan.selectedPath;
        this.refreshViews();
      }
      return true;
    }
    const created: PlanStep[] = [];
    const updates: { path: string; edit: KmbFieldEdit }[] = [];
    const snapshots: WriteSnapshot[] = [];
    try {
      for (const step of plan.steps) {
        if (step.kind === "create") {
          await this.ensureFolderForPath(step.path);
          if (this.app.vault.getAbstractFileByPath(step.path)) {
            throw new Error(`文件已存在：${step.path}`);
          }
          const file = await this.app.vault.create(step.path, "");
          snapshots.push({ path: step.path, created: true, previous: {} });
          await this.app.fileManager.processFrontMatter(file, (fm) => applyEditToFrontmatter(fm, step.edit));
          created.push(step);
        } else {
          const file = this.getTFile(step.path);
          if (!file) throw new Error(`找不到笔记：${step.path}`);
          snapshots.push({
            path: step.path,
            created: false,
            previous: this.snapshotTouchedFields(file, step.edit),
          });
          await this.app.fileManager.processFrontMatter(file, (fm) => applyEditToFrontmatter(fm, step.edit));
          updates.push({ path: step.path, edit: step.edit });
        }
      }
    } catch (error) {
      const failures = await this.rollbackSnapshots(snapshots);
      await this.rebuildIndex();
      this.reportWriteFailure(error, snapshots, failures);
      return false;
    }
    if (plan.selectedPath && (this.graph.has(plan.selectedPath) || created.some((s) => s.path === plan.selectedPath))) {
      this.selectedPath = plan.selectedPath;
    }
    this.optimisticAfterWrites(created, updates);
    return true;
  }

  // ── 视图与中心 ────────────────────────────────────────────────────────────

  isLeafInSidebar(leaf: WorkspaceLeaf): boolean {
    try {
      const candidate = leaf as unknown as { getRoot?: () => unknown };
      if (typeof candidate.getRoot === "function") {
        const root = candidate.getRoot();
        if (root === this.app.workspace.rightSplit || root === this.app.workspace.leftSplit) return true;
        if (root) return false;
      }
    } catch {
      // fall through
    }
    let item = leaf as unknown as { parent?: unknown };
    while (item && item.parent) item = item.parent as { parent?: unknown };
    return item === (this.app.workspace.rightSplit as unknown) || item === (this.app.workspace.leftSplit as unknown);
  }

  async activateView(location: "sidebar" | "main" = "sidebar"): Promise<KMBView | null> {
    const existing = this.app.workspace.getLeavesOfType(KMB_VIEW_TYPE);
    let leaf: WorkspaceLeaf | null = null;
    if (location === "sidebar") {
      leaf = existing.find((candidate) => this.isLeafInSidebar(candidate)) ?? null;
    } else {
      leaf = existing.find((candidate) => !this.isLeafInSidebar(candidate)) ?? null;
    }
    if (!leaf) {
      if (location === "sidebar") {
        leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getRightLeaf(true);
      } else {
        leaf = this.app.workspace.getLeaf("tab");
      }
    }
    if (!leaf) {
      this.notify("无法打开知识区视图");
      return null;
    }
    await leaf.setViewState({ type: KMB_VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
    return leaf.view instanceof KMBView ? leaf.view : null;
  }

  getActiveKmbView(): KMBView | null {
    const leaves = this.app.workspace.getLeavesOfType(KMB_VIEW_TYPE);
    for (const leaf of leaves) {
      if (leaf.view instanceof KMBView) return leaf.view;
    }
    return null;
  }

  async ensureView(location: "sidebar" | "main" = "sidebar"): Promise<KMBView | null> {
    const views = this.app.workspace.getLeavesOfType(KMB_VIEW_TYPE);
    if (views.length > 0) {
      const view = this.getActiveKmbView();
      if (view) return view;
    }
    return this.activateView(location);
  }

  setSelectedPath(path: string | null): void {
    if (path !== null && !this.graph.has(path)) return;
    if (this.selectedPath === path) return;
    this.selectedPath = path;
    this.updateSelectionViews();
  }

  /** 拖拽落点自动展开：清除折叠状态并允许越过默认层数显示这一支。 */
  autoExpandNode(path: string): void {
    const ui = this.data.ui;
    let changed = false;
    if (ui.collapsed.includes(path)) {
      ui.collapsed = ui.collapsed.filter((entry) => entry !== path);
      changed = true;
    }
    if (!ui.locallyExpanded.includes(path)) {
      ui.locallyExpanded = [...ui.locallyExpanded, path];
      changed = true;
    }
    if (!changed) return;
    void this.persist();
    this.refreshViews();
  }

  setCenter(path: string | null): void {
    if (path !== null && !this.graph.has(path)) return;
    const next = path ?? "";
    if (this.data.ui.centerPath === next) return;
    this.data.ui.centerPath = next;
    void this.persist();
    this.refreshViews();
  }

  switchMode(mode: "focus" | "global"): void {
    if (this.data.ui.mode === mode) return;
    this.data.ui.mode = mode;
    void this.persist();
    this.refreshViews();
  }

  setGlobalDepth(depth: GlobalDepth): void {
    if (this.data.ui.globalDepth === depth) return;
    this.data.ui.globalDepth = depth;
    void this.persist();
    this.refreshViews();
  }

  setZoom(zoom: number): void {
    const next = Math.max(0.5, Math.min(2, Math.round(zoom * 100) / 100));
    if (this.data.ui.zoom === next) return;
    this.data.ui.zoom = next;
    void this.persist();
    this.refreshViews();
  }

  toggleCollapsed(path: string): void {
    const ui = this.data.ui;
    const set = new Set(ui.collapsed);
    if (set.has(path)) set.delete(path);
    else {
      set.add(path);
      ui.locallyExpanded = ui.locallyExpanded.filter((entry) => entry !== path);
    }
    ui.collapsed = [...set];
    void this.persist();
    this.refreshViews();
  }

  expandLocally(path: string): void {
    const ui = this.data.ui;
    ui.collapsed = ui.collapsed.filter((entry) => entry !== path);
    if (!ui.locallyExpanded.includes(path)) ui.locallyExpanded = [...ui.locallyExpanded, path];
    void this.persist();
    this.refreshViews();
  }

  setTrayCollapsed(collapsed: boolean): void {
    if (this.data.ui.trayCollapsed === collapsed) return;
    this.data.ui.trayCollapsed = collapsed;
    void this.persist();
    this.refreshViews();
  }

  setProblemsOpen(open: boolean): void {
    if (this.data.ui.problemsOpen === open) return;
    this.data.ui.problemsOpen = open;
    void this.persist();
    this.refreshViews();
  }

  toggleObsidianLinks(): void {
    this.data.settings.showObsidianLinks = !this.data.settings.showObsidianLinks;
    void this.persist();
    this.refreshViews();
  }

  toggleSyncCenter(): void {
    this.data.settings.syncCenterWithActive = !this.data.settings.syncCenterWithActive;
    void this.persist();
    this.refreshViews();
  }

  // ── 打开 / 重命名 / 删除 / 复制 ───────────────────────────────────────────

  async openNode(path: string): Promise<void> {
    const file = this.getTFile(path);
    if (!file) {
      this.notify("找不到这篇笔记");
      return;
    }
    this.selectedPath = path;
    this.updateSelectionViews();
    const leaf = this.findEditorLeaf(file);
    await leaf.openFile(file, { active: true });
  }

  private findEditorLeaf(file: TFile): WorkspaceLeaf {
    const workspace = this.app.workspace;
    const markdownLeaves = workspace.getLeavesOfType("markdown");
    for (const leaf of markdownLeaves) {
      if (leaf.view instanceof FileView && leaf.view.file?.path === file.path) return leaf;
    }
    const active = workspace.activeLeaf;
    if (active && active.view.getViewType() === "markdown") return active;
    const recent = workspace.getMostRecentLeaf();
    if (recent && recent.view.getViewType() === "markdown") return recent;
    if (markdownLeaves.length > 0) return markdownLeaves[0];
    return workspace.getLeaf("tab");
  }

  async openNodeAndCenter(path: string): Promise<void> {
    if (!this.graph.has(path)) return;
    this.setCenter(path);
    await this.openNode(path);
  }

  async renameNode(path: string): Promise<void> {
    const file = this.getTFile(path);
    if (!file) {
      this.notify("找不到这篇笔记");
      return;
    }
    const manager = this.app.fileManager as unknown as FileManagerWithPrompt;
    if (typeof manager.promptForFileRename === "function") {
      try {
        await manager.promptForFileRename(file);
        return;
      } catch (error) {
        console.warn("[K-Mind-Brain] native rename prompt failed, falling back", error);
      }
    }
    new RenameFallbackModal(this.app, {
      initialName: titleFromPath(path),
      onSubmit: async (newName) => {
        const safe = sanitizeNoteTitle(newName);
        const folder = dirname(path);
        const target = folder ? `${folder}/${safe}.md` : `${safe}.md`;
        if (target === file.path) return;
        await this.app.fileManager.renameFile(file, target);
      },
    }).open();
  }

  async deleteNode(path: string): Promise<void> {
    const file = this.getTFile(path);
    if (!file) {
      this.notify("找不到这篇笔记");
      return;
    }
    if (path === this.getRootPath()) {
      this.notify("根笔记不可删除");
      return;
    }
    const plan = planDeletionCoordination(this.graph, path, this.operationContext());
    if ("rejected" in plan) {
      this.notify(plan.rejected);
      return;
    }
    const title = this.titleOfPath(path);
    const lines: string[] = [];
    if (plan.primaryChildren.length > 0) {
      const promoted = plan.primaryChildren.filter((child) => child.promotedTo !== null).length;
      const uncategorized = plan.primaryChildren.length - promoted;
      lines.push(
        `将调整 ${plan.primaryChildren.length} 个直接子节点：${promoted} 个由复用父提升为主父，${uncategorized} 个进入未归类。`
      );
      const names = plan.primaryChildren.slice(0, 4).map((child) => `「${child.title}」`).join("、");
      const more = plan.primaryChildren.length > 4 ? ` 等 ${plan.primaryChildren.length} 个` : "";
      lines.push(`涉及子节点：${names}${more}`);
    } else {
      lines.push("没有直接子节点需要调整。");
    }
    if (plan.referenceOnly > 0) {
      lines.push(`另有 ${plan.referenceOnly} 篇笔记中指向它的复用 / 相关引用会被清理。`);
    }
    const trashOption = this.getTrashOption();
    if (trashOption === "none") {
      lines.push(
        "按 Obsidian 当前设置，这篇笔记会被永久删除（无法恢复）；可在 设置 → 文件与链接 → 删除的文件 中改为回收站。"
      );
    } else {
      lines.push("笔记将移入 Obsidian 回收站（可恢复）；不会删除子节点。");
    }
    const { ConfirmModal } = await import("./modals");
    new ConfirmModal(this.app, {
      title: `删除「${title}」？`,
      lines,
      confirmText: trashOption === "none" ? "永久删除" : "移入回收站",
      warning: true,
      onConfirm: async () => {
        await this.executeDeletion(path, plan);
      },
    }).open();
  }

  private getTrashOption(): "system" | "local" | "none" {
    const manager = this.app.fileManager as unknown as { getTrashOption?: () => unknown };
    try {
      const value = manager.getTrashOption?.();
      if (value === "system" || value === "local" || value === "none") return value;
    } catch {
      // fall through
    }
    const vault = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
    try {
      const value = vault.getConfig?.("trashOption");
      if (value === "system" || value === "local" || value === "none") return value;
    } catch {
      // fall through
    }
    return "system";
  }

  private async executeDeletion(path: string, plan: DeletionPlan): Promise<void> {
    if (plan.edits.length > 0) {
      const ok = await this.writeEdits(plan.edits);
      if (!ok) return; // 写入失败时不继续删文件
    }
    const file = this.getTFile(path);
    if (!file) {
      this.notify("找不到要删除的笔记");
      return;
    }
    let removed = false;
    try {
      removed = await this.app.fileManager.trashFile(file);
    } catch (error) {
      removed = false;
      console.warn("[K-Mind-Brain] trashFile failed, trying local trash", error);
    }
    if (!removed) {
      // 系统回收站不可用时退回 Obsidian 本地回收站（.trash），保证删除可恢复
      try {
        await this.app.vault.trash(file, false);
        removed = true;
      } catch (error) {
        this.notify(`移入回收站失败：${errorMessage(error)}`, 7000);
        return;
      }
    }
    if (!removed) {
      this.notify("未能移入回收站，笔记未被删除");
      return;
    }
    this.graph.removeNode(path);
    if (this.selectedPath === path) this.selectedPath = null;
    if (this.data.ui.centerPath === path) this.data.ui.centerPath = "";
    this.graph.resolveAllLinks();
    this.graph.rebuildDerived();
    this.searchIndex.rebuild(this.graph);
    this.refreshWithCenter();
    this.notify(this.getTrashOption() === "none" ? "已永久删除" : "已移入回收站");
  }

  async copyNodeLink(path: string): Promise<void> {
    if (!this.graph.has(path)) return;
    const link = toWikilink(this.linkFor(path));
    try {
      await navigator.clipboard.writeText(link);
      this.notify(`已复制链接 ${link}`);
    } catch (error) {
      this.notify(`复制失败：${errorMessage(error)}`);
    }
  }

  // ── 初始化向导 ────────────────────────────────────────────────────────────

  async ensureRootNote(): Promise<boolean> {
    const folder = this.getKnowledgeFolder();
    if (!folder) {
      this.notify("请先在设置中填写知识区文件夹");
      return false;
    }
    try {
      await this.ensureFolderExists(folder);
      const rootPath = this.getRootPath();
      if (!isInFolder(rootPath, folder) || !rootPath.toLowerCase().endsWith(".md")) {
        this.notify("根笔记必须在知识区文件夹内，且为 Markdown 笔记；请到设置中修改根笔记");
        return false;
      }
      const existing = this.app.vault.getAbstractFileByPath(rootPath);
      if (existing instanceof TFile) {
        await this.rebuildIndex();
      } else if (existing) {
        this.notify(`根笔记路径被其它内容占用：${rootPath}`);
        return false;
      } else {
        await this.ensureFolderForPath(rootPath);
        await this.app.vault.create(rootPath, "");
        await this.rebuildIndex();
      }
      if (!this.data.ui.centerPath) {
        this.data.ui.centerPath = rootPath;
      }
      await this.persist();
      this.refreshViews();
      return true;
    } catch (error) {
      this.notify(`创建根笔记失败：${errorMessage(error)}`, 7000);
      return false;
    }
  }

  openPluginSettings(): void {
    const setting = (this.app as unknown as { setting?: { openTabById?: (id: string) => void } }).setting;
    setting?.openTabById?.(KMB_PLUGIN_ID);
  }

  showHelp(): void {
    new HelpModal(this.app).open();
  }

  // ── 命令 ──────────────────────────────────────────────────────────────────

  private withSelected(action: (path: string) => void | Promise<void>): void {
    const path = this.selectedPath;
    if (!path || !this.graph.has(path)) {
      this.notify("请先在知识区视图中选中一个节点");
      return;
    }
    void action(path);
  }

  private candidates(exclude: string[] = []): { path: string; title: string; subtitle?: string }[] {
    const excluded = new Set(exclude);
    return this.graph
      .nodeList()
      .filter((node) => !excluded.has(node.path))
      .map((node) => ({ path: node.path, title: node.title, subtitle: node.path }));
  }

  private async showPicker(options: TargetPickerOptions): Promise<void> {
    const view = await this.ensureView("sidebar");
    if (!view) return;
    view.openTargetPicker(options);
  }

  private registerCommands(): void {
    this.addCommand({
      id: "open-view-sidebar",
      name: "打开知识区视图（侧栏）",
      callback: () => {
        void this.activateView("sidebar");
      },
    });
    this.addCommand({
      id: "open-view-main",
      name: "在主区打开知识区视图",
      callback: () => {
        void this.activateView("main");
      },
    });
    this.addCommand({
      id: "search",
      name: "搜索知识区",
      callback: () => {
        void this.ensureView("sidebar").then((view) => view?.focusSearch());
      },
    });
    this.addCommand({
      id: "toggle-mode",
      name: "切换聚焦 / 全局视图",
      callback: () => {
        const next = this.data.ui.mode === "focus" ? "global" : "focus";
        this.switchMode(next);
      },
    });
    this.addCommand({
      id: "set-center",
      name: "将所选笔记设为中心",
      callback: () => {
        this.withSelected((path) => {
          this.setCenter(path);
        });
      },
    });
    this.addCommand({
      id: "set-primary-parent",
      name: "设为主父…（为所选笔记选择主父）",
      callback: () => {
        this.withSelected(async (path) => {
          const view = await this.ensureView("sidebar");
          if (!view) return;
          view.openTargetPicker({
            title: `把「${this.titleOfPath(path)}」的主父设为…`,
            candidates: this.candidates([path]),
            onPick: (target) => {
              void this.applyPlan(planSetPrimaryParent(this.graph, path, target, this.operationContext()));
            },
          });
        });
      },
    });
    this.addCommand({
      id: "add-reuse-parent",
      name: "加为复用父…（为所选笔记选择复用父）",
      callback: () => {
        this.withSelected(async (path) => {
          const view = await this.ensureView("sidebar");
          if (!view) return;
          view.openTargetPicker({
            title: `为「${this.titleOfPath(path)}」添加复用父…`,
            candidates: this.candidates([path]),
            onPick: (target) => {
              void this.applyPlan(planAddReuseParent(this.graph, path, target, this.operationContext()));
            },
          });
        });
      },
    });
    this.addCommand({
      id: "disconnect-primary",
      name: "断开所选笔记的主父",
      callback: () => {
        this.withSelected((path) => {
          void this.applyPlan(planDisconnectPrimaryParent(this.graph, path, this.operationContext()));
        });
      },
    });
    this.addCommand({
      id: "disconnect-reuse",
      name: "断开所选笔记的复用父…",
      callback: () => {
        this.withSelected(async (path) => {
          const reuse = this.graph.getReuseParents(path);
          if (reuse.length === 0) {
            this.notify("这篇笔记没有复用父");
            return;
          }
          const view = await this.ensureView("sidebar");
          if (!view) return;
          view.openTargetPicker({
            title: `断开「${this.titleOfPath(path)}」与…的复用父关系`,
            candidates: reuse.map((target) => ({
              path: target,
              title: this.titleOfPath(target),
              subtitle: target,
            })),
            onPick: (target) => {
              void this.applyPlan(planDisconnectReuseParent(this.graph, path, target));
            },
          });
        });
      },
    });
    this.addCommand({
      id: "disconnect-related",
      name: "断开所选笔记的相关…",
      callback: () => {
        this.withSelected(async (path) => {
          const related = this.graph.getRelated(path);
          if (related.length === 0) {
            this.notify("这篇笔记没有显式相关");
            return;
          }
          const view = await this.ensureView("sidebar");
          if (!view) return;
          view.openTargetPicker({
            title: `断开「${this.titleOfPath(path)}」与…的相关`,
            candidates: related.map((target) => ({
              path: target,
              title: this.titleOfPath(target),
              subtitle: target,
            })),
            onPick: (target) => {
              void this.applyPlan(planDisconnectRelated(this.graph, path, target));
            },
          });
        });
      },
    });
    this.addCommand({
      id: "rename-selected",
      name: "重命名所选笔记",
      callback: () => {
        this.withSelected((path) => this.renameNode(path));
      },
    });
    this.addCommand({
      id: "delete-selected",
      name: "删除所选笔记…",
      callback: () => {
        this.withSelected((path) => this.deleteNode(path));
      },
    });
    this.addCommand({
      id: "copy-selected-link",
      name: "复制所选笔记链接",
      callback: () => {
        this.withSelected((path) => this.copyNodeLink(path));
      },
    });
    this.addCommand({
      id: "toggle-problems",
      name: "打开 / 关闭问题列表",
      callback: () => {
        this.setProblemsOpen(!this.data.ui.problemsOpen);
        void this.ensureView("sidebar");
      },
    });
    this.addCommand({
      id: "rebuild-index",
      name: "重建知识区索引",
      callback: () => {
        void this.rebuildIndex().then(() => {
          this.notify("已重建索引");
        });
      },
    });
    this.addCommand({
      id: "ensure-root",
      name: "创建根笔记（初始化知识区）",
      callback: () => {
        void this.ensureRootNote();
      },
    });
    this.addCommand({
      id: "show-help",
      name: "快捷键帮助",
      callback: () => {
        void this.ensureView("sidebar").then(() => this.showHelp());
      },
    });
  }

  // ── 供视图调用 ────────────────────────────────────────────────────────────

  applyRelationAction(centerPath: string, action: "child" | "parent" | "related" | "sibling", input: string, existingPath: string | null): Promise<boolean> {
    return this.applyPlan(planRelationAction(this.graph, centerPath, action, input, existingPath, this.operationContext()));
  }

  applyRepair(issueId: string): Promise<boolean> {
    const issue = this.graph.issues.find((entry) => entry.id === issueId);
    if (!issue) {
      this.notify("问题已变化，请重试");
      return Promise.resolve(false);
    }
    return this.applyPlan(planRepair(this.graph, issue));
  }

  getRelatedSources(nodePath: string, neighborPath: string): string[] {
    return this.graph.getRelatedSources(nodePath, neighborPath);
  }

  getNativeOutgoing(path: string): NativeLink[] {
    return this.linkIndex.getOutgoing(path);
  }

  getNativeIncoming(path: string): string[] {
    return this.linkIndex.getIncoming(path);
  }
}

