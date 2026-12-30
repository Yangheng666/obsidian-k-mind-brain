import { uniqueNotePath } from "./links";
import {
  isInFolder,
  normalizeFolderPath,
  normalizeVaultPath,
  titleFromPath,
} from "./paths";

export interface ExternalNoteImportPlan {
  sourcePath: string;
  targetPath: string;
  title: string;
}

function isMarkdownPath(path: string): boolean {
  return path.toLowerCase().endsWith(".md");
}

/** 只保留知识区外、可移动的 Markdown 路径；大小写不敏感去重并保持输入顺序。 */
export function filterExternalMarkdownPaths(
  paths: readonly string[],
  knowledgeFolder: string
): string[] {
  const folder = normalizeFolderPath(knowledgeFolder);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of paths) {
    const path = normalizeVaultPath(raw);
    if (!path || !isMarkdownPath(path) || isInFolder(path, folder)) continue;
    const key = path.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(path);
  }
  return result;
}

/**
 * 为每篇外部笔记在知识区根目录规划不冲突的目标路径。
 * 保留原文件名；与现有文件或同批目标重名时按 `名称 2.md` 递增。
 */
export function planExternalNoteImports(
  paths: readonly string[],
  knowledgeFolder: string,
  takenPaths: Iterable<string>
): ExternalNoteImportPlan[] {
  const folder = normalizeFolderPath(knowledgeFolder);
  const taken = new Set<string>();
  for (const path of takenPaths) taken.add(normalizeVaultPath(path).toLocaleLowerCase());
  const plans: ExternalNoteImportPlan[] = [];
  for (const sourcePath of filterExternalMarkdownPaths(paths, folder)) {
    const title = titleFromPath(sourcePath);
    const base = folder.length > 0 ? `${folder}/${title}` : title;
    const targetPath = uniqueNotePath(base, (candidate) =>
      taken.has(candidate.toLocaleLowerCase())
    );
    taken.add(targetPath.toLocaleLowerCase());
    plans.push({ sourcePath, targetPath, title });
  }
  return plans;
}
