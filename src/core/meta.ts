import { flattenStrings, normalizeLinkText } from "./links";
import { normalizeHexColor } from "./color";
import { normalizeOrder } from "./order";

export interface RawNodeMeta {
  path: string;
  title: string;
  aliases: string[];
  /** 保留全部值，由结构校验发现多值问题。 */
  parentLinks: string[];
  /** 用户手动选择的节点颜色（#RRGGBB）；未设置 / 非法为 null。 */
  color: string | null;
  /** 同父兄弟间的手动排序序号；未设置 / 非法为 null。 */
  order: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAliases(frontmatter: Record<string, unknown>): string[] {
  const raw = frontmatter.aliases ?? frontmatter.alias;
  const result: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) result.push(trimmed);
    } else if (Array.isArray(value)) {
      for (const entry of value) push(entry);
    }
  };
  push(raw);
  return [...new Set(result)];
}

/** 从 metadataCache 的 frontmatter 对象构造节点元数据（不读正文）。 */
export function rawMetaFromFrontmatter(path: string, frontmatter: unknown): RawNodeMeta {
  const fm = isRecord(frontmatter) ? frontmatter : {};
  const title = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  const parentLinks: string[] = [];
  for (const entry of flattenStrings(fm.kmb_parent)) {
    const link = normalizeLinkText(entry);
    if (link !== null) parentLinks.push(link);
  }
  return {
    path,
    title,
    aliases: parseAliases(fm),
    parentLinks,
    color: normalizeHexColor(fm.kmb_color),
    order: normalizeOrder(fm.kmb_order),
  };
}
