export interface NativeLink {
  /** 链接内文（Obsidian 解析用）。 */
  raw: string;
  /** 解析到的 Vault 路径（不限知识区）；未解析为 null。 */
  target: string | null;
}

/** 正文原生链接索引：用于聚焦视图的“Obsidian 链接”辅助层，不进入结构。 */
export class NativeLinkIndex {
  private outgoingMap = new Map<string, NativeLink[]>();
  private incomingMap = new Map<string, Set<string>>();

  clear(): void {
    this.outgoingMap.clear();
    this.incomingMap.clear();
  }

  setFileLinks(sourcePath: string, links: NativeLink[]): void {
    this.removeFile(sourcePath);
    const copy = links.map((link) => ({ raw: link.raw, target: link.target }));
    this.outgoingMap.set(sourcePath, copy);
    for (const link of copy) {
      if (!link.target) continue;
      let sources = this.incomingMap.get(link.target);
      if (!sources) {
        sources = new Set<string>();
        this.incomingMap.set(link.target, sources);
      }
      sources.add(sourcePath);
    }
  }

  removeFile(sourcePath: string): void {
    const old = this.outgoingMap.get(sourcePath);
    if (!old) return;
    for (const link of old) {
      if (!link.target) continue;
      const sources = this.incomingMap.get(link.target);
      if (!sources) continue;
      sources.delete(sourcePath);
      if (sources.size === 0) this.incomingMap.delete(link.target);
    }
    this.outgoingMap.delete(sourcePath);
  }

  getOutgoing(sourcePath: string): NativeLink[] {
    return this.outgoingMap.get(sourcePath) ?? [];
  }

  getIncoming(targetPath: string): string[] {
    return [...(this.incomingMap.get(targetPath) ?? [])];
  }

  get fileCount(): number {
    return this.outgoingMap.size;
  }
}
