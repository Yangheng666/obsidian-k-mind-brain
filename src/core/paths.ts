/** Vault 路径工具：统一使用正斜杠、Vault 相对路径。 */

export function normalizeFolderPath(input: string): string {
  if (typeof input !== "string") return "";
  let value = input.trim().replace(/\\/g, "/");
  value = value.replace(/^\.\//, "").replace(/^\/+/, "");
  value = value.replace(/\/+/g, "/");
  while (value.endsWith("/")) value = value.slice(0, -1);
  return value === "." ? "" : value;
}

export function normalizeVaultPath(input: string): string {
  if (typeof input !== "string") return "";
  let value = input.trim().replace(/\\/g, "/");
  value = value.replace(/^\.\//, "").replace(/^\/+/, "");
  value = value.replace(/\/+/g, "/");
  while (value.endsWith("/")) value = value.slice(0, -1);
  return value === "." ? "" : value;
}

/** 规范化笔记路径，缺省补 `.md`。 */
export function normalizeMdPath(input: string): string {
  let value = normalizeVaultPath(input);
  if (value.length === 0) return "";
  if (!value.toLowerCase().endsWith(".md")) value += ".md";
  return value;
}

export function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

export function basename(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? path : path.slice(index + 1);
}

export function stripMd(path: string): string {
  return path.replace(/\.md$/i, "");
}

export function titleFromPath(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
}

export function joinVaultPath(...parts: string[]): string {
  return parts
    .flatMap((part) => normalizeFolderPath(part).split("/"))
    .filter((part) => part.length > 0)
    .join("/");
}

export function isInFolder(path: string, folder: string): boolean {
  const normalizedFolder = normalizeFolderPath(folder);
  const normalizedPath = normalizeVaultPath(path);
  if (normalizedFolder.length === 0) return normalizedPath.length > 0;
  return normalizedPath.startsWith(`${normalizedFolder}/`);
}

export function relativeToFolder(path: string, folder: string): string {
  const normalizedFolder = normalizeFolderPath(folder);
  const normalizedPath = normalizeVaultPath(path);
  if (normalizedFolder.length === 0) return normalizedPath;
  const prefix = `${normalizedFolder}/`;
  return normalizedPath.startsWith(prefix) ? normalizedPath.slice(prefix.length) : normalizedPath;
}

/** 默认根笔记：<知识区>/<文件夹同名>.md。 */
export function defaultRootPath(folder: string): string {
  const normalized = normalizeFolderPath(folder);
  if (normalized.length === 0) return "";
  const name = normalized.slice(normalized.lastIndexOf("/") + 1);
  return `${normalized}/${name}.md`;
}

/** 把新笔记子文件夹与标题拼成 Vault 路径（不含冲突编号）。 */
export function newNotePath(folder: string, subfolder: string, fileNameWithoutExt: string): string {
  const base = normalizeFolderPath(folder);
  const sub = normalizeFolderPath(subfolder);
  return `${joinVaultPath(base, sub)}/${fileNameWithoutExt}.md`;
}
