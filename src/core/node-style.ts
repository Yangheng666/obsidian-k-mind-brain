export interface NodeMetrics {
  fontSize: number;
  fontWeight: number;
  paddingX: number;
  paddingY: number;
  lineHeight: number;
  borderWidth: number;
}

export interface NodeSize {
  width: number;
  height: number;
}

/** 与 styles.css 中的节点字体 / 内边距保持一致（改动时两边一起改）。 */
export function nodeMetrics(isRoot: boolean): NodeMetrics {
  return isRoot
    ? { fontSize: 17, fontWeight: 700, paddingX: 16, paddingY: 9, lineHeight: 1.35, borderWidth: 1 }
    : { fontSize: 14, fontWeight: 600, paddingX: 12, paddingY: 6, lineHeight: 1.35, borderWidth: 1 };
}

/** 纯逻辑环境（测试 / 无 canvas）下的保守文字宽度估算。 */
export function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const wide =
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef) ||
      (code >= 0x1f000 && code <= 0x1faff);
    if (wide) width += fontSize;
    else if (/\s/.test(char)) width += fontSize * 0.34;
    else width += fontSize * 0.6;
  }
  return width;
}

/** 根据实际测量（或估算）的文字宽度得到节点外框尺寸。 */
export function nodeSizeFromTextWidth(textWidth: number, isRoot: boolean): NodeSize {
  const metrics = nodeMetrics(isRoot);
  return {
    width: Math.ceil(textWidth) + metrics.paddingX * 2 + metrics.borderWidth * 2 + 4,
    height: Math.ceil(
      metrics.fontSize * metrics.lineHeight + metrics.paddingY * 2 + metrics.borderWidth * 2
    ),
  };
}

/** 没有自定义测量函数时的默认节点尺寸。 */
export function nodeSizeForTitle(title: string, isRoot: boolean): NodeSize {
  return nodeSizeFromTextWidth(estimateTextWidth(title, nodeMetrics(isRoot).fontSize), isRoot);
}
