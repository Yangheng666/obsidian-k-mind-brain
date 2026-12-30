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

/** 节点内联输入框的内容宽度（与 styles.css 的 .kmb-node-input 保持一致）。 */
export const NODE_INLINE_INPUT_WIDTH = 108;

/** 与 styles.css 中的节点字体 / 内边距保持一致（改动时两边一起改）。 */
export function nodeMetrics(isRoot: boolean): NodeMetrics {
  return isRoot
    ? { fontSize: 17, fontWeight: 700, paddingX: 10, paddingY: 6, lineHeight: 1.35, borderWidth: 0 }
    : { fontSize: 14, fontWeight: 600, paddingX: 7, paddingY: 4, lineHeight: 1.35, borderWidth: 0 };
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
    width: Math.ceil(textWidth) + metrics.paddingX * 2 + metrics.borderWidth * 2 + 2,
    height: Math.ceil(
      metrics.fontSize * metrics.lineHeight + metrics.paddingY * 2 + metrics.borderWidth * 2
    ),
  };
}

/** 节点进入内联命名时的最小外框宽度：输入框宽度 + 左右内边距 + 2px 余量。 */
export function inlineNodeWidth(isRoot: boolean): number {
  const metrics = nodeMetrics(isRoot);
  return (
    NODE_INLINE_INPUT_WIDTH + metrics.paddingX * 2 + metrics.borderWidth * 2 + 2
  );
}

/** 没有自定义测量函数时的默认节点尺寸。 */
export function nodeSizeForTitle(title: string, isRoot: boolean): NodeSize {
  return nodeSizeFromTextWidth(estimateTextWidth(title, nodeMetrics(isRoot).fontSize), isRoot);
}
