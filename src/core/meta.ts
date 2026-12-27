import { parseLinkList, parseSingleLink } from "./links";

/** 笔记里 kmb_* 字段的原始（链接内文）形态。 */
export interface RawKmbFields {
  parent: string | null;
  reuse: string[];
  related: string[];
  order: number | null;
  type: string | null;
}

export interface RawNodeMeta extends RawKmbFields {
  path: string;
  title: string;
  aliases: string[];
}

function parseOrder(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function parseType(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function parseAliases(frontmatter: Record<string, unknown>): string[] {
  const raw = frontmatter.aliases ?? frontmatter.alias;
  const list: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) list.push(trimmed);
    } else if (Array.isArray(value)) {
      for (const entry of value) push(entry);
    }
  };
  push(raw);
  return [...new Set(list)];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 从 metadataCache 的 frontmatter 对象构造节点元数据（不读正文）。 */
export function rawMetaFromFrontmatter(path: string, frontmatter: unknown): RawNodeMeta {
  const fm = isRecord(frontmatter) ? frontmatter : {};
  const title = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  return {
    path,
    title,
    aliases: parseAliases(fm),
    parent: parseSingleLink(fm.kmb_parent),
    reuse: parseLinkList(fm.kmb_reuse),
    related: parseLinkList(fm.kmb_related),
    order: parseOrder(fm.kmb_order),
    type: parseType(fm.kmb_type),
  };
}
