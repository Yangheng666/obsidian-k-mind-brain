const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** 规范化用户选择的节点颜色；只接受 #RRGGBB，非法 / 缺失返回 null。 */
export function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return HEX_COLOR.test(trimmed) ? trimmed.toUpperCase() : null;
}

function parseHex(color: string): [number, number, number] {
  const normalized = normalizeHexColor(color) ?? "#2F6FDE";
  return [
    parseInt(normalized.slice(1, 3), 16),
    parseInt(normalized.slice(3, 5), 16),
    parseInt(normalized.slice(5, 7), 16),
  ];
}

/** 根据背景亮度选择可读的深 / 浅文字颜色。 */
export function textColorForBackground(color: string): string {
  const [red, green, blue] = parseHex(color);
  // 感知亮度近似（0–1），超过阈值用深色文字，否则用白色文字。
  const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
  return luminance > 0.62 ? "#111111" : "#FFFFFF";
}

export function hexToRgba(color: string, alpha: number): string {
  const [red, green, blue] = parseHex(color);
  return `rgba(${red}, ${green}, ${blue}, ${Math.min(1, Math.max(0, alpha))})`;
}
