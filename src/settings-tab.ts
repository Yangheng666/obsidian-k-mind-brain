import { App, Notice, PluginSettingTab, Setting } from "obsidian";

import { defaultRootPath, normalizeFolderPath, normalizeMdPath } from "./core/paths";
import type KMindBrainPlugin from "./main";
import type { GlobalDepth } from "./types";

export class KMBSettingTab extends PluginSettingTab {
  plugin: KMindBrainPlugin;

  constructor(app: App, plugin: KMindBrainPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  override display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("kmb-settings");
    containerEl.createEl("h2", { text: "K-Mind-Brain" });

    const data = this.plugin.data;
    const status = containerEl.createDiv({ cls: "kmb-settings-status" });
    status.setText(
      `知识区内笔记：${this.plugin.graph.size()} 篇 · 根笔记：${
        this.plugin.hasRoot() ? this.plugin.getRootPath() : "未找到"
      } · 问题：${this.plugin.graph.issues.length} 项`
    );

    containerEl.createEl("h3", { text: "知识区" });
    new Setting(containerEl)
      .setName("知识区文件夹")
      .setDesc("只管理这一个文件夹内的 Markdown 笔记（Vault 相对路径）。")
      .addText((text) => {
        text
          .setPlaceholder("个人知识区")
          .setValue(data.settings.knowledgeFolder)
          .onChange((value) => {
            data.settings.knowledgeFolder = normalizeFolderPath(value);
            void this.plugin.persist();
            this.plugin.scheduleFullReindex(250);
          });
      });
    new Setting(containerEl)
      .setName("根笔记")
      .setDesc("留空 = <知识区>/<文件夹同名>.md。根笔记不能删除、不能有父节点。")
      .addText((text) => {
        text
          .setPlaceholder(defaultRootPath(data.settings.knowledgeFolder) || "个人知识区/个人知识区.md")
          .setValue(data.settings.rootPath)
          .onChange((value) => {
            data.settings.rootPath = normalizeMdPath(value);
            void this.plugin.persist();
            this.plugin.scheduleFullReindex(250);
          });
      });
    new Setting(containerEl)
      .setName("新笔记子文件夹")
      .setDesc("相对知识区的子文件夹，留空 = 知识区根目录。")
      .addText((text) => {
        text
          .setPlaceholder("可留空")
          .setValue(data.settings.newNoteSubfolder)
          .onChange((value) => {
            data.settings.newNoteSubfolder = normalizeFolderPath(value);
            void this.plugin.persist();
          });
      });
    new Setting(containerEl)
      .setName("初始化知识区")
      .setDesc("补建尚不存在的知识区文件夹和根笔记（只新建空白笔记，不动已有笔记正文）。")
      .addButton((button) => {
        button
          .setButtonText("创建缺失的文件夹和根笔记")
          .setCta()
          .onClick(async () => {
            button.setDisabled(true);
            const ok = await this.plugin.ensureRootNote();
            button.setDisabled(false);
            if (ok) new Notice("K-Mind-Brain：知识区已就绪");
          });
      });
    new Setting(containerEl)
      .setName("重新索引")
      .setDesc("手动重新读取知识区笔记属性（一般不需要）。")
      .addButton((button) => {
        button.setButtonText("重建索引").onClick(() => {
          void this.plugin.rebuildIndex().then(() => new Notice("K-Mind-Brain：已重建索引"));
        });
      });

    containerEl.createEl("h3", { text: "视图与交互" });
    new Setting(containerEl)
      .setName("聚焦视图每区显示上限")
      .setDesc("父 / 子 / 相关 / 兄弟 / Obsidian 链接分组默认最多显示几个；超出用 +N 展开。")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.inputEl.max = "50";
        text.setValue(String(data.settings.areaLimit)).onChange((value) => {
          const parsed = Number(value);
          if (!Number.isFinite(parsed)) return;
          data.settings.areaLimit = Math.max(1, Math.min(50, Math.round(parsed)));
          void this.plugin.persist();
          this.plugin.refreshViews();
        });
      });
    new Setting(containerEl)
      .setName("全局视图默认层数")
      .setDesc("以中心为根，默认向下显示几层（之后可在视图工具条临时切换）。")
      .addDropdown((dropdown) => {
        dropdown
          .addOption("2", "2 层")
          .addOption("3", "3 层")
          .addOption("-1", "全部")
          .setValue(String(data.settings.globalDefaultDepth))
          .onChange((value) => {
            const depth = Number(value) as GlobalDepth;
            data.settings.globalDefaultDepth = depth;
            data.ui.globalDepth = depth;
            void this.plugin.persist();
            this.plugin.refreshViews();
          });
      });
    new Setting(containerEl)
      .setName("聚焦视图显示 Obsidian 链接分组")
      .setDesc("正文里的出链 / 反链作为辅助层显示在相关区下方，与显式相关去重；不改结构。")
      .addToggle((toggle) => {
        toggle.setValue(data.settings.showObsidianLinks).onChange((value) => {
          data.settings.showObsidianLinks = value;
          void this.plugin.persist();
          this.plugin.refreshViews();
        });
      });
    new Setting(containerEl)
      .setName("活跃笔记变化时同步中心")
      .setDesc("默认关：从别处打开笔记只更新选中 / 高亮，中心保持不变。")
      .addToggle((toggle) => {
        toggle.setValue(data.settings.syncCenterWithActive).onChange((value) => {
          data.settings.syncCenterWithActive = value;
          void this.plugin.persist();
          this.plugin.refreshViews();
        });
      });

    containerEl.createEl("h3", { text: "结构字段说明" });
    const help = containerEl.createDiv({ cls: "kmb-settings-help" });
    help.createDiv({ text: "kmb_parent：主父（决定知识族谱与默认树）；根笔记没有。" });
    help.createDiv({ text: "kmb_reuse：复用父列表（额外父）；同一笔记因此出现在多个父节点下。" });
    help.createDiv({ text: "kmb_related：显式相关；语义双向，单边存储，索引合并去重。" });
    help.createDiv({ text: "kmb_order：同级排序（数字小在前，缺省按标题）。" });
    help.createDiv({ text: "kmb_type：material = 素材；缺省 / knowledge = 知识（切换 UI 在后续版本）。" });
  }
}
