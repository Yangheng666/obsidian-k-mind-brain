import { defaultRootPath, normalizeFolderPath, normalizeMdPath, normalizeVaultPath } from "./core/paths";
import { KMB_DATA_SCHEMA_VERSION, type GlobalDepth, type KmbData, type KmbSettings, type KmbUiState } from "./types";

export function createDefaultSettings(): KmbSettings {
  return {
    knowledgeFolder: "个人知识区",
    rootPath: "",
    newNoteSubfolder: "",
    areaLimit: 8,
    globalDefaultDepth: 2,
    showObsidianLinks: true,
    syncCenterWithActive: false,
  };
}

export function createDefaultUi(): KmbUiState {
  return {
    centerPath: "",
    mode: "focus",
    globalDepth: 2,
    collapsed: [],
    locallyExpanded: [],
    zoom: 1,
    trayCollapsed: false,
    problemsOpen: false,
  };
}

export function createDefaultKmbData(): KmbData {
  return {
    schemaVersion: KMB_DATA_SCHEMA_VERSION,
    settings: createDefaultSettings(),
    ui: createDefaultUi(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeDepth(value: unknown, fallback: GlobalDepth): GlobalDepth {
  if (value === -1 || value === "all" || value === "全部") return -1;
  if (value === 3 || value === "3") return 3;
  if (value === 2 || value === "2") return 2;
  return fallback;
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const path = normalizeVaultPath(entry);
    if (path.length === 0 || seen.has(path)) continue;
    seen.add(path);
    result.push(path);
  }
  return result;
}

/** 接受缺失 / 手改的 data.json，总是返回完整数据。 */
export function normalizeKmbData(raw: unknown): KmbData {
  const defaults = createDefaultKmbData();
  if (!isRecord(raw)) return defaults;
  const rawSettings = isRecord(raw.settings) ? raw.settings : {};
  const rawUi = isRecord(raw.ui) ? raw.ui : {};

  const knowledgeFolder = normalizeFolderPath(
    typeof rawSettings.knowledgeFolder === "string" ? rawSettings.knowledgeFolder : defaults.settings.knowledgeFolder
  );
  const rootPath = normalizeMdPath(typeof rawSettings.rootPath === "string" ? rawSettings.rootPath : "");
  const newNoteSubfolder = normalizeFolderPath(
    typeof rawSettings.newNoteSubfolder === "string" ? rawSettings.newNoteSubfolder : ""
  );
  const rawLimit = typeof rawSettings.areaLimit === "number" ? rawSettings.areaLimit : defaults.settings.areaLimit;
  const areaLimit = Math.max(1, Math.min(50, Math.round(Number.isFinite(rawLimit) ? rawLimit : 8)));

  const settings: KmbSettings = {
    knowledgeFolder,
    rootPath,
    newNoteSubfolder,
    areaLimit,
    globalDefaultDepth: normalizeDepth(rawSettings.globalDefaultDepth, defaults.settings.globalDefaultDepth),
    showObsidianLinks:
      typeof rawSettings.showObsidianLinks === "boolean"
        ? rawSettings.showObsidianLinks
        : defaults.settings.showObsidianLinks,
    syncCenterWithActive:
      typeof rawSettings.syncCenterWithActive === "boolean"
        ? rawSettings.syncCenterWithActive
        : defaults.settings.syncCenterWithActive,
  };

  const zoomRaw = typeof rawUi.zoom === "number" && Number.isFinite(rawUi.zoom) ? rawUi.zoom : 1;
  const ui: KmbUiState = {
    centerPath: normalizeVaultPath(typeof rawUi.centerPath === "string" ? rawUi.centerPath : ""),
    mode: rawUi.mode === "global" ? "global" : "focus",
    globalDepth: normalizeDepth(rawUi.globalDepth, settings.globalDefaultDepth),
    collapsed: normalizeStringArray(rawUi.collapsed),
    locallyExpanded: normalizeStringArray(rawUi.locallyExpanded),
    zoom: Math.max(0.5, Math.min(2, zoomRaw)),
    trayCollapsed: rawUi.trayCollapsed === true,
    problemsOpen: rawUi.problemsOpen === true,
  };

  return { schemaVersion: KMB_DATA_SCHEMA_VERSION, settings, ui };
}

export function effectiveRootPath(data: KmbData): string {
  if (data.settings.rootPath.length > 0) return data.settings.rootPath;
  return defaultRootPath(data.settings.knowledgeFolder);
}
