/** 链接解析、标题清洗、自然排序。 */

const TITLE_COLLATOR = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
/** 单个文件名主体的 UTF-8 字节上限：给“ 2”“ 999999”“.md”留出余量（常见文件系统上限 255 字节）。 */
const MAX_TITLE_BYTES = 200;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const utf8Encoder = new TextEncoder();

export function compareTitles(a: string, b: string): number {
  return TITLE_COLLATOR.compare(a, b);
}

/** 把 frontmatter 里可能出现的字符串 / 嵌套数组压平为字符串数组。 */
export function flattenStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "number" && Number.isFinite(value)) return [String(value)];
  if (Array.isArray(value)) return value.flatMap((entry) => flattenStrings(entry));
  return [];
}

/**
 * 把 `[[目标#标题|显示]]`、`目标` 等写法规范成链接内文（链接路径）：
 * 去掉括号、显示文本和标题锚点。空值返回 null。
 */
export function normalizeLinkText(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (value.length === 0) return null;
  const wrapped = /^\[\[([\s\S]*)\]\]$/.exec(value);
  if (wrapped) value = wrapped[1];
  // 表格里的转义竖线 `\|` 仍是别名分隔符；先还原再切显示文本
  value = value.replace(/\\\|/g, "|");
  // 显示文本（|）与标题锚点（#）
  const pipe = value.indexOf("|");
  if (pipe >= 0) value = value.slice(0, pipe);
  const hash = value.indexOf("#");
  if (hash >= 0) value = value.slice(0, hash);
  value = value.trim();
  // 行内代码 / 反引号等异常写法不在这里猜测
  return value.length === 0 ? null : value;
}

/** 单个字段值 → 第一个链接内文（用于 kmb_parent）。 */
export function parseSingleLink(value: unknown): string | null {
  for (const entry of flattenStrings(value)) {
    const link = normalizeLinkText(entry);
    if (link !== null) return link;
  }
  return null;
}

/** 列表字段值 → 链接内文数组（保留重复项，供问题检测）。 */
export function parseLinkList(value: unknown): string[] {
  const result: string[] = [];
  for (const entry of flattenStrings(value)) {
    const link = normalizeLinkText(entry);
    if (link !== null) result.push(link);
  }
  return result;
}

/** 链接内文 → frontmatter 中的 `[[...]]` 写法。 */
export function toWikilink(link: string): string {
  return `[[${link}]]`;
}

export function fromWikilinkValue(value: unknown): string[] {
  return parseLinkList(value);
}

/** 按 UTF-8 字节截断，按码点迭代，避免切开代理对。 */
function truncateUtf8(value: string, maxBytes: number): string {
  if (utf8Encoder.encode(value).length <= maxBytes) return value;
  let result = "";
  let bytes = 0;
  for (const char of value) {
    const size = utf8Encoder.encode(char).length;
    if (bytes + size > maxBytes) break;
    result += char;
    bytes += size;
  }
  return result;
}

/** 清洗用户输入的标题，得到可用作文件名的文本。 */
export function sanitizeNoteTitle(input: string): string {
  let value = (typeof input === "string" ? input : "").trim();
  // 用户输入“笔记.md”时按标题处理，避免生成“笔记.md.md”
  value = value.replace(/\.md$/i, "");
  value = value.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, " ");
  value = value.replace(/\s+/g, " ").trim();
  value = value.replace(/^\.+/, "").replace(/\.+$/, "").trim();
  value = truncateUtf8(value, MAX_TITLE_BYTES);
  // 截断后可能重新露出尾点 / 尾空格
  value = value.replace(/^\.+/, "").replace(/\.+$/, "").trim();
  if (value.length === 0) value = "未命名笔记";
  if (WINDOWS_RESERVED_NAME.test(value)) value = `${value}_`;
  return value;
}

/**
 * 在目标目录里为新笔记找一个不冲突的路径。
 * @param basePathNoExt 不带 .md 的目标路径
 * @param exists 判断某个完整 .md 路径是否已被占用（含任意文件）
 */
export function uniqueNotePath(basePathNoExt: string, exists: (path: string) => boolean): string {
  let candidate = `${basePathNoExt}.md`;
  if (!exists(candidate)) return candidate;
  for (let i = 2; i < 100000; i += 1) {
    candidate = `${basePathNoExt} ${i}.md`;
    if (!exists(candidate)) return candidate;
  }
  return `${basePathNoExt} ${Date.now()}.md`;
}

/** 大小写不敏感的路径占用判断（Windows / macOS 上同名不同大小写不能共存）。 */
export function caseInsensitivePathExists(paths: Iterable<string>): (path: string) => boolean {
  const taken = new Set<string>();
  for (const path of paths) taken.add(path.toLocaleLowerCase());
  return (candidate) => taken.has(candidate.toLocaleLowerCase());
}

/** 生成指向某目标（Vault 路径，.md）的链接内文：basename 唯一时用短链接，否则用路径。 */
export function linkTextForPath(targetPath: string, existingMarkdownPaths: Iterable<string>): string {
  const base = targetPath.slice(targetPath.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  const baseLower = base.toLowerCase();
  let others = 0;
  for (const path of existingMarkdownPaths) {
    const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
    if (name.toLowerCase() === baseLower && path !== targetPath) {
      others += 1;
      break;
    }
  }
  const noExt = targetPath.replace(/\.md$/i, "");
  return others > 0 ? noExt : base;
}
