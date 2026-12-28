export const KMB_DATA_SCHEMA_VERSION = 2;

/** 通过视图删除笔记前的提醒方式。 */
export type DeleteReminderMode = "always" | "batch" | "never";

export interface KmbSettings {
  /** 知识区文件夹（Vault 相对路径，含子文件夹）。 */
  knowledgeFolder: string;
  /** 根笔记路径；空字符串表示使用默认 <知识区>/<文件夹同名>.md。 */
  rootPath: string;
  /** 聚焦视图每区默认显示上限。 */
  areaLimit: number;
  /** 删除提醒：always 每次提醒 / batch 仅一次删除多个节点时提醒 / never 不提醒。 */
  deleteReminder: DeleteReminderMode;
}

export interface KmbUiState {
  /** 当前中心笔记路径；空字符串表示回退到根笔记。 */
  centerPath: string;
}

export interface KmbData {
  schemaVersion: number;
  settings: KmbSettings;
  ui: KmbUiState;
}
