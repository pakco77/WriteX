import type { ThemeMarkdownNode as Block } from "./themeMarkdown.ts";

const STYLES = ["heading", "focus", "quote", "tip", "plain"] as const;
export type BlockStyle = typeof STYLES[number];

export interface BlockTarget {
  key: string;
  style?: BlockStyle;
}

export function isBlockStyle(value: unknown): value is BlockStyle {
  return STYLES.includes(value as BlockStyle);
}

function editableSource(block: Block) {
  if ("sourceText" in block && block.kind !== "heading1") return block;
  if ("original" in block && block.original) return block.original;
  if ((block.kind === "quoteCard" || block.kind === "blockquote")
    && block.children.length === 1 && block.children[0].kind === "paragraph") return block.children[0];
  return undefined;
}

export function prepareBlockStyles(
  blocks: Block[],
  digest: (text: string) => string,
  options: { blockStyles?: Readonly<Record<string, BlockStyle>>; interactive?: boolean; paletteId?: string },
) {
  const { blockStyles: styles, interactive, paletteId } = options;
  // 复用微信草稿的内容标识算法。存入设置的是段落 ID 和样式，不存段落、链接或上下文。
  const shortId = (text: string) => digest(text).slice(0, 24);
  const targets = new Map<Block, BlockTarget>();
  const applied: Array<[string, BlockStyle]> = [];
  let nodes = blocks;
  if (interactive || (styles && Object.keys(styles).length)) {
    const sources = blocks.map(editableSource);
    const counts = new Map<string, number>();
    const identities = blocks.map((node, i) => {
      const source = sources[i];
      if (!source) return node.kind === "image" ? shortId(node.source) : node.kind;
      const id = "b" + shortId(source.sourceText);
      counts.set(id, (counts.get(id) ?? 0) + 1);
      return id;
    });
    const occurrences = new Map<string, number>();
    nodes = blocks.map((node, i): Block => {
      const source = sources[i];
      if (!source) return node;
      let key = identities[i];
      const count = counts.get(key)!;
      // 重复段落结合前后文、出现次数与顺序；上下文变化时放弃匹配，防止误套样式。
      if (count > 1) {
        const occurrence = (occurrences.get(key) ?? 0) + 1;
        occurrences.set(key, occurrence);
        key = "b" + shortId(JSON.stringify([identities[i - 1], key, identities[i + 1], count, occurrence]));
      }
      const style = styles?.[key];
      if (isBlockStyle(style)) {
        applied.push([key, style]);
        // 标题先进入结构树，目录和章号由主题原有渲染逻辑生成；不改缓存中的原节点。
        const { sourceText, inline } = source;
        const styled: Block = style === "heading"
          ? { kind: "heading2", sourceText, inline, inferred: true }
          : { kind: "paragraph", sourceText, inline };
        targets.set(styled, { key, style });
        return styled;
      }
      if (interactive) targets.set(node, { key });
      return node;
    });
  }
  // 微信草稿内容标识包含实际生效的选择，忽略历史孤立键、交互标记和图片地址。
  const layoutSignature = applied.length || paletteId
    ? ":visual-v1:" + shortId(JSON.stringify([paletteId ?? "", applied]))
    : "";
  return { nodes, targets, layoutSignature };
}
