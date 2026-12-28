import { normalizeHexColor } from "../core/color";
import type KMindBrainPlugin from "../main";

const COLOR_PRESETS = [
  "#2F6FDE",
  "#808080",
  "#ECF0F1",
  "#6A9955",
  "#519ABA",
  "#5AC3C3",
  "#B180D7",
  "#FFC732",
  "#FF8C00",
  "#C83C1E",
  "#9F650F",
];

export interface PopoverAnchor {
  x: number;
  y: number;
}

/** 不遮挡页面的节点颜色浮层：点色块立即生效，点击外部或 Esc 关闭。 */
export function openNodeColorPopover(
  plugin: KMindBrainPlugin,
  path: string,
  anchor?: PopoverAnchor
): void {
  const doc = plugin.app.workspace.containerEl.ownerDocument;
  doc.querySelectorAll(".kmb-color-popover").forEach((el) => el.remove());
  if (!plugin.graph.has(path)) return;

  const popover = doc.createElement("div");
  popover.className = "kmb-color-popover";
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", "节点颜色");

  const title = doc.createElement("div");
  title.className = "kmb-color-title";
  title.textContent = `节点颜色 · ${plugin.graph.get(path)?.title ?? path}`;
  popover.append(title);

  const selected = plugin.graph.get(path)?.color ?? null;
  const swatches = doc.createElement("div");
  swatches.className = "kmb-color-swatches";
  for (const color of COLOR_PRESETS) {
    const swatch = doc.createElement("button");
    swatch.type = "button";
    swatch.className = "kmb-color-swatch";
    swatch.title = color;
    swatch.setAttribute("aria-label", color);
    swatch.style.backgroundColor = color;
    if (selected?.toUpperCase() === color) swatch.classList.add("is-selected");
    swatch.addEventListener("click", () => {
      close();
      void plugin.setNodeColor(path, color);
    });
    swatches.append(swatch);
  }
  popover.append(swatches);

  const footer = doc.createElement("div");
  footer.className = "kmb-color-footer";
  const label = doc.createElement("span");
  label.textContent = "自定义";
  const input = doc.createElement("input");
  input.type = "color";
  input.className = "kmb-color-input";
  input.value = (selected ?? "#2F6FDE").toLowerCase();
  input.addEventListener("change", () => {
    const color = normalizeHexColor(input.value);
    if (!color) return;
    close();
    void plugin.setNodeColor(path, color);
  });
  const reset = doc.createElement("button");
  reset.type = "button";
  reset.className = "kmb-color-reset";
  reset.textContent = "恢复默认";
  reset.addEventListener("click", () => {
    close();
    void plugin.setNodeColor(path, null);
  });
  footer.append(label, input, reset);
  popover.append(footer);

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("keydown", onKeyDown, true);
    popover.remove();
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (!popover.contains(event.target as Node)) close();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("keydown", onKeyDown, true);

  doc.body.append(popover);
  const rect = popover.getBoundingClientRect();
  const viewportWidth = doc.defaultView?.innerWidth ?? 0;
  const viewportHeight = doc.defaultView?.innerHeight ?? 0;
  const anchorX = anchor?.x ?? window.innerWidth / 2;
  const anchorY = anchor?.y ?? window.innerHeight / 2;
  let left = anchorX + 6;
  let top = anchorY + 8;
  if (viewportWidth > 0 && left + rect.width > viewportWidth - 8) {
    left = viewportWidth - rect.width - 8;
  }
  if (viewportHeight > 0 && top + rect.height > viewportHeight - 8) {
    top = anchorY - rect.height - 8;
  }
  popover.style.left = `${Math.max(8, left)}px`;
  popover.style.top = `${Math.max(8, top)}px`;
}
