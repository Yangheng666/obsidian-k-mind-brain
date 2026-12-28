import { defaultRootPath, normalizeFolderPath, normalizeMdPath, normalizeVaultPath } from "./core/paths";
import {
  KMB_DATA_SCHEMA_VERSION,
  type DeleteReminderMode,
  type KmbData,
  type KmbSettings,
  type KmbUiState,
} from "./types";

export const DEFAULT_KNOWLEDGE_FOLDER = "个人知识区";
export const DEFAULT_AREA_LIMIT = 6;

export function createDefaultSettings(): KmbSettings {
  return {
    knowledgeFolder: DEFAULT_KNOWLEDGE_FOLDER,
    rootPath: "",
    areaLimit: DEFAULT_AREA_LIMIT,
    deleteReminder: "always",
  };
}

export function createDefaultUi(): KmbUiState {
  return { centerPath: "" };
}

export function createDefaultData(): KmbData {
  return {
    schemaVersion: KMB_DATA_SCHEMA_VERSION,
    settings: createDefaultSettings(),
    ui: createDefaultUi(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 接受旧版 / 缺失 / 手改的 data.json，总是返回本版本需要的字段。 */
export function normalizeKmbData(raw: unknown): KmbData {
  const defaults = createDefaultData();
  if (!isRecord(raw)) return defaults;
  const rawSettings = isRecord(raw.settings) ? raw.settings : raw;
  const rawUi = isRecord(raw.ui) ? raw.ui : {};

  const folderRaw =
    typeof rawSettings.knowledgeFolder === "string"
      ? rawSettings.knowledgeFolder
      : defaults.settings.knowledgeFolder;
  const knowledgeFolder = normalizeFolderPath(folderRaw) || DEFAULT_KNOWLEDGE_FOLDER;
  // 根笔记也必须是知识区内节点；区外路径保留原值，由设置页提示、视图给出明确设置引导，
  // 不在读取设置时静默丢弃用户的自定义根路径。
  const rootPath = normalizeMdPath(
    typeof rawSettings.rootPath === "string" ? rawSettings.rootPath : ""
  );

  const rawLimit =
    typeof rawSettings.areaLimit === "number" ? rawSettings.areaLimit : defaults.settings.areaLimit;
  const areaLimit = Math.max(
    1,
    Math.min(30, Math.round(Number.isFinite(rawLimit) ? rawLimit : DEFAULT_AREA_LIMIT))
  );
  const rawReminder = rawSettings.deleteReminder;
  const deleteReminder: DeleteReminderMode =
    rawReminder === "always" || rawReminder === "batch" || rawReminder === "never"
      ? rawReminder
      : defaults.settings.deleteReminder;

  return {
    schemaVersion: KMB_DATA_SCHEMA_VERSION,
    settings: { knowledgeFolder, rootPath, areaLimit, deleteReminder },
    ui: {
      centerPath: normalizeVaultPath(typeof rawUi.centerPath === "string" ? rawUi.centerPath : ""),
    },
  };
}

export function effectiveRootPath(data: KmbData): string {
  return data.settings.rootPath.length > 0
    ? data.settings.rootPath
    : defaultRootPath(data.settings.knowledgeFolder);
}
