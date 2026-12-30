import { App, Notice, PluginSettingTab, Setting, TextComponent } from "obsidian";

import { isInFolder, normalizeMdPath } from "./core/paths";
import type KMindBrainPlugin from "./main";
import type { DeleteReminderMode } from "./types";

const TEXT_COMMIT_DELAY_MS = 500;

export class KmbSettingTab extends PluginSettingTab {
  private readonly plugin: KMindBrainPlugin;
  private readonly pendingFlushes = new Set<() => void>();

  constructor(app: App, plugin: KMindBrainPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  override hide(): void {
    this.flushPending();
    super.hide();
  }

  private flushPending(): void {
    const flushes = [...this.pendingFlushes];
    this.pendingFlushes.clear();
    for (const flush of flushes) flush();
  }

  /** 输入即防抖保存；失焦 / 回车立即保存；设置页关闭时冲刷未保存的输入。 */
  private wireTextCommit(text: TextComponent, commit: () => void): void {
    let timer: number | null = null;
    let lastCommitted = text.getValue();
    const run = (): void => {
      const current = text.getValue();
      if (current === lastCommitted) return;
      lastCommitted = current;
      commit();
    };
    const flush = (): void => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      run();
    };
    this.pendingFlushes.add(flush);
    text.inputEl.addEventListener("input", () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        run();
      }, TEXT_COMMIT_DELAY_MS);
    });
    text.inputEl.addEventListener("change", flush);
  }

  override display(): void {
    this.flushPending();
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName("K-Mind-Brain").setHeading();
    containerEl.createEl("p", {
      text: "管理知识区、单父结构与节点新建 / 关联。只索引知识区内的 Markdown 笔记。",
    });

    let rootText: TextComponent | null = null;
    let rootSetting: Setting | null = null;
    const refreshRootDesc = (): void => {
      const effective = this.plugin.getRootPath();
      const outside =
        effective.length > 0 && !isInFolder(effective, this.plugin.getKnowledgeFolder());
      rootSetting?.setDesc(
        outside
          ? `当前根笔记「${effective}」不在知识区文件夹内，请改到知识区内的笔记或点击“使用默认”。`
          : `必须位于知识区文件夹内；留空时使用 <知识区>/<文件夹同名>.md。当前生效：${effective || "（未设置）"}`
      );
    };
    const syncRootInput = (force = false): void => {
      if (!rootText) return;
      const current = this.plugin.data.settings.rootPath;
      if (force || rootText.inputEl.ownerDocument.activeElement !== rootText.inputEl) {
        rootText.setValue(current);
      }
    };

    new Setting(containerEl)
      .setName("知识区文件夹")
      .setDesc("只管理这个文件夹（递归包含子文件夹）内的 Markdown 笔记；附件不是节点。")
      .addText((text) => {
        text.setPlaceholder("个人知识区").setValue(this.plugin.getKnowledgeFolder());
        this.wireTextCommit(text, () => {
          void this.plugin.updateSettings({ knowledgeFolder: text.getValue() }).then(() => {
            const current = this.plugin.getKnowledgeFolder();
            if (text.inputEl.ownerDocument.activeElement !== text.inputEl) text.setValue(current);
            syncRootInput();
            refreshRootDesc();
          });
        });
      });

    rootSetting = new Setting(containerEl)
      .setName("根笔记")
      .setDesc("")
      .addText((text) => {
        rootText = text;
        text.setPlaceholder("留空使用默认").setValue(this.plugin.data.settings.rootPath);
        this.wireTextCommit(text, () => {
          const raw = text.getValue();
          const normalized = normalizeMdPath(raw);
          if (normalized.length > 0 && !isInFolder(normalized, this.plugin.getKnowledgeFolder())) {
            new Notice("K-Mind-Brain：根笔记必须位于知识区文件夹内，已恢复为当前设置");
            syncRootInput(true);
            return;
          }
          void this.plugin.updateSettings({ rootPath: raw }).then(() => {
            if (text.inputEl.ownerDocument.activeElement !== text.inputEl) {
              text.setValue(this.plugin.data.settings.rootPath);
            }
            refreshRootDesc();
          });
        });
      });
    rootSetting.addButton((button) => {
      button.setButtonText("使用默认");
      button.onClick(() => {
        void this.plugin.updateSettings({ rootPath: "" }).then(() => {
          syncRootInput(true);
          refreshRootDesc();
        });
      });
    });
    refreshRootDesc();

    new Setting(containerEl)
      .setName("每区默认显示上限")
      .setDesc("聚焦视图的父 / 子 / 兄弟 / 链接区默认显示多少个节点；其余用 +N 展开。")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.inputEl.max = "30";
        text.setValue(String(this.plugin.data.settings.areaLimit));
        text.inputEl.addEventListener("change", () => {
          const value = Number(text.getValue());
          if (!Number.isFinite(value) || value < 1 || value > 30) {
            text.setValue(String(this.plugin.data.settings.areaLimit));
            return;
          }
          void this.plugin.updateSettings({ areaLimit: Math.round(value) }).then(() => {
            if (text.inputEl.ownerDocument.activeElement !== text.inputEl) {
              text.setValue(String(this.plugin.data.settings.areaLimit));
            }
          });
        });
      });

    new Setting(containerEl)
      .setName("删除提醒")
      .setDesc("通过节点右键菜单删除笔记时是否先确认；删除仍走 Obsidian 自己的回收站 / 删除设置。多选：Shift + 单击节点。")
      .addDropdown((dropdown) => {
        dropdown
          .addOptions({
            always: "每次删除都提醒",
            batch: "仅一次删除多个节点时提醒",
            never: "不提醒",
          })
          .setValue(this.plugin.data.settings.deleteReminder)
          .onChange((value) => {
            void this.plugin.updateSettings({
              deleteReminder: value as DeleteReminderMode,
            });
          });
      });

    containerEl.createEl("p", {
      text: "结构只使用 kmb_parent（单父）；不改正文与其他属性，不写 kmb_reuse / kmb_related。",
    });
  }
}
