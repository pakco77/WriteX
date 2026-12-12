import { parseThemeMarkdown, type InlineNode, type ThemeMarkdownNode } from "./themeMarkdown.ts";
import { countArticleChars } from "./growth.ts";
import type { AgentSettings, PersistedData } from "./types.ts";

// 类型是浏览入口，不能改变笔记。新导入包按原 ID 归类，陌生包保留在「其他模板」。
const catalog: [string, string[]][] = [
  ["通用图文", ["default", "zen", "graphite", "xiaohei", "compact"]],
  ["技术教程", ["bench-manual", "jiamu-terracotta-tech", "neurapress-smartisan", "tech-whitepaper", "api-handbook", "blueprint-field"]],
  ["产品评测", ["letterpress-weekly", "baoyu-modern", "cyberpunk", "yituo-pixel-console", "moyu-green"]],
  ["人物与随笔", ["oral-history", "olive", "yituo-tide-journal", "vd-night-walk", "jk-aegean-blue"]],
  ["摄影与画报", ["contact-print", "dsh-poster", "vd-folded-fan", "museum-label", "risograph-poster"]],
  ["资讯与清单", ["morning-brief", "ticket", "red-white", "jk-denmark-red"]],
];

export function themeGroups<T extends { id: string }>(items: readonly T[]): { label: string; items: T[] }[] {
  const rest = new Map(items.map(item => [item.id, item]));
  const groups = catalog.map(([label, ids]) => ({
    label, items: ids.flatMap(id => {
      const hit = rest.get(id);
      if (!hit) return [];
      rest.delete(id);
      return [hit];
    }),
  }));
  groups.push({ label: "其他模板", items: [...rest.values()] });
  return groups.filter(group => group.items.length);
}

export type LayoutPreset = NonNullable<PersistedData["layoutPresets"]>[number];

export function updatePresets(existing: LayoutPreset[], change: LayoutPreset | string): LayoutPreset[] {
  if (typeof change === "string") return existing.filter(item => item.name !== change);
  const name = change.name.trim();
  if (!name || name.length > 30) throw new Error("方案名称需要 1–30 个字符。");
  if (existing.some(p => p.name === name)) throw new Error("存在同名方案，请换个名称。");
  if (existing.length >= 30) throw new Error("方案数量达到 30 个，请删除闲置方案。");
  return [{ name, themeId: change.themeId, paletteId: change.paletteId, mode: change.mode }, ...existing];
}

export function hasDraftRoute(settings: AgentSettings): boolean {
  return settings.syncRoute === "self-hosted"
    ? Boolean(settings.relayUrl && settings.hasRelayKey)
    : Boolean(settings.cloudUrl && settings.hasCloudToken && settings.cloudConnectionId && settings.cloudAccountId);
}

function plain(nodes: InlineNode[]): string {
  return nodes.map(n => "children" in n ? plain(n.children) : n.value).join("");
}

export function shortSample(markdown: string, title: string): string {
  const blocks = parseThemeMarkdown(markdown);
  const parts: string[] = [];
  if (blocks[0]?.kind !== "heading1") parts.push("# " + Array.from(title).slice(0, 24).join(""));
  for (const block of blocks) {
    if (!("inline" in block)) continue;
    const text = plain(block.inline).trim();
    if (!text) continue;
    const heading = block.kind === "paragraph" ? "" : "#".repeat(Number(block.kind.at(-1))) + " ";
    parts.push(heading + Array.from(text).slice(0, heading ? 24 : 90).join(""));
    if (parts.length === 8) break;
  }
  return parts.join("\n\n");
}

export function articleCheck(markdown: string, exists: (source: string) => boolean) {
  const missing = new Set<string>(), remote = new Set<string>();
  const links = new Set<string>();
  let imageCount = 0;
  function inline(nodes: InlineNode[]) {
    for (const n of nodes) {
      if (n.kind === "link" && /^https?:/i.test(n.destination)) links.add(n.destination);
      if ("children" in n) inline(n.children);
    }
  }
  function visit(nodes: ThemeMarkdownNode[]) {
    for (const n of nodes) {
      if (n.kind === "image") {
        imageCount++;
        if (/^(?:https?:|data:|blob:|app:)/i.test(n.source)) remote.add(n.source);
        else if (!exists(n.source)) missing.add(n.source);
      } else if ("inline" in n) inline(n.inline);
      else if ("children" in n) visit(n.children);
      else if ("items" in n) n.items.forEach(visit);
      else if (n.kind === "table") [n.header,...n.rows].forEach(row => row.forEach(inline));
    }
  }
  visit(parseThemeMarkdown(markdown));
  return { chars: countArticleChars(markdown), imageCount, missing: [...missing], remote: [...remote], links: links.size };
}
