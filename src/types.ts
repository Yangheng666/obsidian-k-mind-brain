export type GlobalDepth = 2 | 3 | -1;

export interface KmbSettings {
  /** 知识区文件夹（Vault 相对路径，不含首尾斜杠）。 */
  knowledgeFolder: string;
  /** 根笔记路径；空字符串表示使用默认 <知识区>/<文件夹同名>.md。 */
  rootPath: string;
  /** 新笔记子文件夹（相对知识区，可留空）。 */
  newNoteSubfolder: string;
  /** 聚焦视图每区默认显示上限。 */
  areaLimit: number;
  /** 全局视图默认层数。 */
  globalDefaultDepth: GlobalDepth;
  /** 是否在聚焦视图显示 Obsidian 原生链接分组。 */
  showObsidianLinks: boolean;
  /** 活跃笔记变化时是否同步中心（默认关）。 */
  syncCenterWithActive: boolean;
}

export interface KmbUiState {
  centerPath: string;
  mode: "focus" | "global";
  globalDepth: GlobalDepth;
  collapsed: string[];
  locallyExpanded: string[];
  zoom: number;
  trayCollapsed: boolean;
  problemsOpen: boolean;
}

export interface KmbData {
  schemaVersion: number;
  settings: KmbSettings;
  ui: KmbUiState;
}

export const KMB_DATA_SCHEMA_VERSION = 1;

export interface TargetPickerOptions {
  title: string;
  candidates: { path: string; title: string; subtitle?: string }[];
  onPick: (path: string) => void;
}
