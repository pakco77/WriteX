import type { BlockTarget } from "./blockStyle.ts";
import {
  escapeThemeHtml,
  extractThemeFrontmatter,
  parseThemeMarkdown,
  parseInlineMarkdown,
  type ThemeFrontmatter,
  type InlineNode,
  type ThemeMarkdownNode,
} from "./themeMarkdown.ts";
import {
  validateThemePackage,
  type ThemeNodeKind,
  type WriteXThemePackage,
} from "./themeSchema.ts";

export interface ThemeRenderResult {
  blockKeys?: string[];
  html: string;
  themeId: string;
  themeVersion: string;
  imageSources: string[];
  nodeCount: number;
}

export class ThemeRenderError extends Error {
  readonly themeId: string;
  readonly nodeKind: string;
  readonly stage: "validation" | "mapping" | "resolver";

  constructor(
    message: string,
    themeId: string,
    nodeKind: string,
    stage: "validation" | "mapping" | "resolver",
  ) {
    super(message);
    this.name = "ThemeRenderError";
    this.themeId = themeId;
    this.nodeKind = nodeKind;
    this.stage = stage;
  }
}

interface RenderContext {
  targets?: ReadonlyMap<ThemeMarkdownNode, BlockTarget>;
  blockKeys?: string[];
  portableBody: boolean;
  theme: WriteXThemePackage;
  resolveImage: (source: string) => string;
  imageSources: string[];
  nodeCount: number;
  heading2Index: number;
  sections: ReadonlyMap<ThemeMarkdownNode, number>;
}

function escapeScalar(value: string): string {
  return escapeThemeHtml(value).replace(/(\bon[a-z]+\s*)=/gi, "$1&#61;");
}

function safeImageUrl(value: string): string {
  const trimmed = value.trim();
  if (/^(?:https?:\/\/|app:|blob:|write-image:|data:image\/(?:png|jpe?g|gif|webp);base64,)/i.test(trimmed)) {
    return trimmed;
  }
  return "";
}

function safeLinkUrl(value: string): string {
  const trimmed = value.trim();
  if (/^(?:https?:\/\/|mailto:|tel:|#|\/)/i.test(trimmed)) return trimmed;
  return "";
}

function compressPlainCss(css: string): string {
  const compact = css.replace(/rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/gi, (match, red, green, blue) => {
    const channels = [Number(red), Number(green), Number(blue)];
    if (channels.some(channel => channel > 255)) return match;
    const hex = channels.map(channel => channel.toString(16).padStart(2, "0")).join("");
    return `#${hex[0] === hex[1] && hex[2] === hex[3] && hex[4] === hex[5] ? `${hex[0]}${hex[2]}${hex[4]}` : hex}`;
  });
  return compact.replace(/\s+/g, (spaces, index) => {
    const before = compact[index - 1] ?? "";
    const after = compact[index + spaces.length] ?? "";
    // calc() needs spaces around binary +/-; quoted CSS is handled before this helper.
    return /[:;,]/.test(before) || /[:;,]/.test(after) ? "" : " ";
  });
}

function compressInlineCss(css: string): string {
  let result = "";
  let plain = "";
  let quote = "";
  let escaped = false;
  const flushPlain = () => { result += compressPlainCss(plain); plain = ""; };
  for (const character of css) {
    if (quote) {
      result += character;
      if (!escaped && character === quote) quote = "";
      escaped = !escaped && character === "\\";
      continue;
    }
    if (character === '"' || character === "'") {
      flushPlain();
      quote = character;
      result += character;
    } else {
      plain += character;
    }
  }
  flushPlain();
  return result.trim().replace(/;$/, "");
}

/** Keeps article text untouched; only trusted template style attributes are compacted. */
export function compressThemeHtml(html: string): string {
  return html.replace(/\sstyle=(['"])([\s\S]*?)\1/gi, (_match, quote: string, css: string) => ` style=${quote}${compressInlineCss(css)}${quote}`);
}

type TemplateValues = Partial<Record<"content" | "children" | "summary" | "index" | "language" | "src" | "alt" | "caption" | "title", string>>;

function component(
  context: RenderContext,
  kind: ThemeNodeKind,
  values: TemplateValues,
): string {
  const componentName = context.theme.mapping[kind];
  if (!componentName && context.portableBody) {
    // These four native Markdown roles can be newly introduced by body formatting.
    // A sparse pack still displays them, without borrowing another theme's design.
    switch (kind) {
      case "strong": return `<strong>${values.children ?? ""}</strong>`;
      case "inlineCode": return `<code>${escapeScalar(values.content ?? "")}</code>`;
      case "unorderedList": return `<ul>${values.children ?? ""}</ul>`;
      case "listItem": return `<li>${values.children ?? ""}</li>`;
    }
  }
  if (!componentName) {
    throw new ThemeRenderError(
      `排版 ${context.theme.manifest.name} 缺少 ${kind} 映射`,
      context.theme.manifest.id,
      kind,
      "mapping",
    );
  }
  const definition = context.theme.components[componentName];
  if (!definition) {
    throw new ThemeRenderError(
      `排版 ${context.theme.manifest.name} 的 ${kind} 组件不存在`,
      context.theme.manifest.id,
      kind,
      "mapping",
    );
  }
  return fillTemplate(context, definition.template, values);
}

function fillTemplate(context: RenderContext, template: string, values: TemplateValues): string {
  return template.replace(/{{([^{}]+)}}/g, (_match, rawName: string) => {
    const name = rawName.trim();
    if (name === "sectionCount") return String(context.sections.size);
    if (name.startsWith("tokens.")) {
      // 色值来自主题包本身，与模板同信任级，原样注入。
      return context.theme.tokens[name.slice(7)] ?? "";
    }
    const value = values[name as keyof typeof values] ?? "";
    return name === "children" || name === "summary" ? value : escapeScalar(value);
  });
}

/** 按色板 id 解析 tokens：色板覆盖的键生效，其余沿用主题默认。id 无效时返回原主题。 */
export function resolveThemePalette(theme: WriteXThemePackage, paletteId?: string): WriteXThemePackage {
  const palette = paletteId
    ? theme.palettes?.find(candidate => candidate.id === paletteId)
    : undefined;
  if (!palette) return theme;
  return { ...theme, tokens: { ...theme.tokens, ...palette.tokens } };
}

/** Highlight only explicitly marked plain text in participating themes. Identifiers in
 * backticks and fenced blocks take independent paths; code comparisons stay literal. */
function renderHighlightedText(value: string, context: RenderContext): string {
  if (!context.theme.mapping.highlight || !value.includes("==")) return escapeScalar(value);
  const markers = /(?<![A-Za-z0-9_=\\])==([^=\s](?:[^=\r\n]*?[^=\s])?)==(?!=)/gu;
  let output = "", start = 0;
  for (const match of value.matchAll(markers)) {
    output += escapeScalar(value.slice(start, match.index))
      + component(context, "highlight", { content: match[1] });
    start = match.index + match[0].length;
  }
  return output + escapeScalar(value.slice(start));
}

// In participating themes a plain <u> pair is an author mark, never an HTML passthrough.
function renderText(value: string, context: RenderContext): string {
  if (!context.theme.mapping.underline || !value.includes("<u>")) return renderHighlightedText(value, context);
  let output = "", start = 0;
  for (const match of value.matchAll(/(?<!\\)<u>([^<>\r\n]+)<\/u>/gu)) {
    output += renderHighlightedText(value.slice(start, match.index), context)
      + component(context, "underline", { content: match[1] });
    start = match.index + match[0].length;
  }
  return output + renderHighlightedText(value.slice(start), context);
}

function renderInline(nodes: InlineNode[], context: RenderContext): string {
  return nodes.map(node => {
    context.nodeCount += 1;
    switch (node.kind) {
      case "text":
        return renderText(node.value, context);
      case "strong":
      case "emphasis":
      case "delete":
        return component(context, node.kind, { children: renderInline(node.children, context) });
      case "layoutTerm":
      case "layoutMetric": {
        const role = node.kind === "layoutTerm" ? "underline" : "highlight";
        if (context.theme.mapping[role]) {
          const mark = component(context, role, { content: node.value });
          return node.bold && context.theme.mapping.strong ? component(context, "strong", { children: mark }) : mark;
        }
        const escaped = escapeScalar(node.value);
        return context.theme.mapping.strong ? component(context, "strong", { children: escaped }) : escaped;
      }
      case "inlineCode":
        if (node.inferred && !context.theme.mapping.inlineCode) return escapeScalar(node.value);
        return component(context, "inlineCode", { content: node.value });
      case "link":
        return component(context, "link", {
          children: renderInline(node.children, context),
          src: safeLinkUrl(node.destination),
        });
    }
  }).join("");
}

function isSummaryHeading(value: string): boolean {
  return /^(?:总结|结语|写在最后|最后|尾声)(?:$|[：:\s])/.test(value.trim());
}

function isHeadingNode(
  node: ThemeMarkdownNode,
): node is Extract<ThemeMarkdownNode, { kind: `heading${1 | 2 | 3 | 4 | 5 | 6}` }> {
  return /^heading[1-6]$/.test(node.kind);
}

function markTarget(html: string, node: ThemeMarkdownNode | undefined, context: RenderContext, tag = "section"): string {
  const target = node && context.targets?.get(node);
  if (!target || !context.blockKeys) return html;
  context.blockKeys.push(target.key);
  return `<${tag} class="wx-paragraph-target" data-wx-block="${escapeScalar(target.key)}">${html}</${tag}>`;
}

function renderParagraph(node: Extract<ThemeMarkdownNode, { kind: "paragraph" }>, context: RenderContext): string {
  const style = context.targets?.get(node)?.style;
  const mapping = context.theme.mapping;
  let children = renderInline(style === "plain" ? parseInlineMarkdown(node.sourceText) : node.inline, context);
  if (style === "focus") {
    children = mapping.strong ? component(context, "strong", { children }) : `<strong>${children}</strong>`;
  }
  const body = component(context, "paragraph", { children });
  if (style === "quote") {
    if (mapping.quoteCard) return component(context, "quoteCard", { children: body });
    if (mapping.blockquote) return component(context, "blockquote", { children: body });
    return `<blockquote>${body}</blockquote>`;
  }
  if (style === "tip") {
    if (mapping.calloutTip) return renderCallout(context, "calloutTip", "", body);
    return `<section style="margin:16px 8px;padding:8px 12px;border-left:3px solid #398269;background:#eef7f3">${body}</section>`;
  }
  return body;
}

function renderCallout(context: RenderContext, kind: ThemeNodeKind, title: string, children: string): string {
  const html = component(context, kind, { title, children });
  // 主题生成的 12px 标签行在无标题时不占位。
  return title.trim() ? html : html.replace(/<p style="[^"]*font-size:12px[^"]*"><\/p>/, "");
}

function renderBlocks(nodes: ThemeMarkdownNode[], context: RenderContext): string {
  const rendered = nodes.map(node => {
    context.nodeCount += 1;
    if (isHeadingNode(node)) {
      if (node.inferred && !context.theme.mapping[node.kind]) {
        if (context.targets?.get(node)?.style === "heading") return `<h2>${renderInline(node.inline, context)}</h2>`;
        return component(context, "paragraph", { children: renderInline(node.inline, context) });
      }
      let index = "";
      if (node.kind === "heading2") {
        const section = context.sections.get(node);
        const numbered = context.theme.contents?.numberSections;
        const closing = context.theme.mapping.heading2Closing;
        if ((numbered || closing) && section === undefined) {
          return component(context, context.theme.mapping.heading3 ? "heading3" : "paragraph", { children: renderInline(node.inline, context) });
        }
        if (closing && isSummaryHeading(node.sourceText)) {
          return component(context, "heading2Closing", { children: renderInline(node.inline, context) });
        }
        if (numbered) index = String(section).padStart(2, "0");
        else if (isSummaryHeading(node.sourceText)) index = "∞";
        else {
          context.heading2Index += 1;
          index = String(context.heading2Index).padStart(2, "0");
        }
      }
      return component(context, node.kind as ThemeNodeKind, {
        children: renderInline(node.inline, context),
        index,
      });
    }
    switch (node.kind) {
      case "paragraph":
        return renderParagraph(node, context);
      case "blockquote":
        return component(context, "blockquote", { children: renderBlocks(node.children, context) });
      case "calloutNote":
      case "calloutTip":
      case "calloutWarning": {
        if (node.original && !context.theme.mapping[node.kind]) return renderBlocks([node.original], context);
        return renderCallout(context, node.kind, node.title, renderBlocks(node.children, context));
      }
      case "quoteCard":
        if (node.original && !context.theme.mapping.quoteCard) {
          const children = renderBlocks([node.original], context);
          return context.theme.mapping.blockquote ? component(context, "blockquote", { children }) : children;
        }
        return component(context, "quoteCard", { children: renderBlocks(node.children, context) });
      case "unorderedList":
      case "orderedList": {
        const children = node.items.map(item => component(context, "listItem", {
          children: renderBlocks(item, context),
        })).join("");
        return component(context, node.kind, { children });
      }
      case "codeBlock":
        return component(context, "codeBlock", { content: node.value, language: node.language });
      case "image": {
        context.imageSources.push(node.source);
        let resolved = "";
        try {
          resolved = safeImageUrl(context.resolveImage(node.source));
        } catch (error) {
          throw new ThemeRenderError(
            `图片 ${node.source} 解析失败：${error instanceof Error ? error.message : String(error)}`,
            context.theme.manifest.id,
            "image",
            "resolver",
          );
        }
        const image = component(context, "image", { src: resolved, alt: node.alt });
        const caption = node.alt.trim()
          ? component(context, "imageCaption", { caption: node.alt })
          : "";
        return image + caption;
      }
      case "horizontalRule":
        return component(context, "horizontalRule", {});
      case "table": {
        const headerCells = node.header.map(cell => component(context, "tableHeaderCell", {
          children: renderInline(cell, context),
        })).join("");
        const head = component(context, "tableHead", {
          children: component(context, "tableRow", { children: headerCells }),
        });
        const rows = node.rows.map(row => component(context, "tableRow", {
          children: row.map(cell => component(context, "tableCell", {
            children: renderInline(cell, context),
          })).join(""),
        })).join("");
        const body = component(context, "tableBody", { children: rows });
        return component(context, "table", { children: head + body });
      }
    }
  });
  return context.blockKeys
    ? rendered.map((html, i) => markTarget(html, nodes[i], context)).join("")
    : rendered.join("");
}

function inlineText(nodes: InlineNode[]): string {
  return nodes.map(node => "value" in node ? node.value : inlineText(node.children)).join("");
}

function renderContents(context: RenderContext): string {
  const outline = context.theme.contents;
  if (!outline || !context.sections.size) return "";
  const items: string[] = [];
  for (const node of context.sections.keys()) {
    if (node.kind !== "heading2") continue;
    items.push(fillTemplate(context, context.theme.components[outline.item].template, {
      index: outline.markers[items.length], content: inlineText(node.inline),
    }));
    if (items.length === outline.markers.length) break;
  }
  return fillTemplate(context, context.theme.components[outline.container].template, {
    children: items.join(escapeScalar(outline.separator ?? "")),
  });
}

function renderArticleBody(nodes: ThemeMarkdownNode[], context: RenderContext): string {
  if (!context.theme.contents || context.theme.contents.placement === "beforeHeader") return renderBlocks(nodes, context);
  const first = nodes.findIndex(node => node.kind === "heading2");
  if (first < 0) return renderBlocks(nodes, context);
  return renderBlocks(nodes.slice(0, first), context) + renderContents(context) + renderBlocks(nodes.slice(first), context);
}

function articleLead(node: ThemeMarkdownNode | undefined): InlineNode[] | undefined {
  if (node?.kind === "paragraph") return node.inline;
  if (node?.kind === "blockquote" && node.children.length === 1 && node.children[0].kind === "paragraph") {
    return node.children[0].inline;
  }
  return undefined;
}

function renderArticle(nodes: ThemeMarkdownNode[], context: RenderContext, frontmatter: ThemeFrontmatter): string {
  const route = context.theme.contents?.placement === "beforeHeader" ? renderContents(context) : "";
  if (!context.theme.mapping.articleHeader || nodes[0]?.kind !== "heading1") return route + renderArticleBody(nodes, context);
  const heading = nodes[0];
  let bodyStart = 1;
  const isOpeningQuote = (node: ThemeMarkdownNode | undefined) =>
    context.theme.openingQuote && (node?.kind === "blockquote" || node?.kind === "quoteCard");
  let quote = isOpeningQuote(nodes[bodyStart]) ? renderBlocks([nodes[bodyStart++]], context) : "";
  let plate = "";
  const fallback = context.theme.frontispiece;
  if (fallback && nodes[bodyStart]?.kind === "image") plate = renderBlocks([nodes[bodyStart++]], context);
  let summary = frontmatter.summary ? parseInlineMarkdown(frontmatter.summary) : undefined;
  let lead: ThemeMarkdownNode | undefined;
  // 有局部样式的首段走正文渲染，避免题头吞掉样式。元数据摘要不参与正文点选。
  if (!summary && !context.targets?.get(nodes[bodyStart])?.style) {
    summary = articleLead(nodes[bodyStart]);
    if (summary) lead = nodes[bodyStart++];
  }
  if (!quote && isOpeningQuote(nodes[bodyStart])) quote = renderBlocks([nodes[bodyStart++]], context);
  if (fallback && !plate) {
    plate = nodes[bodyStart]?.kind === "image" ? renderBlocks([nodes[bodyStart++]], context)
      : fillTemplate(context, context.theme.components[fallback].template, {});
  }
  const opening = route + quote + plate;
  if (!summary?.length) {
    if (!quote && !fallback) return opening + renderArticleBody(nodes, context);
    return opening + renderBlocks([heading], context) + renderArticleBody(nodes.slice(bodyStart), context);
  }
  context.nodeCount += 1;
  return opening + component(context, "articleHeader", {
    children: renderInline(heading.inline, context), summary: markTarget(renderInline(summary, context), lead, context, "span"),
  }) + renderArticleBody(nodes.slice(bodyStart), context);
}

export function renderTheme(
  markdown: string,
  theme: WriteXThemePackage,
  resolveImage: (source: string) => string = source => source,
): ThemeRenderResult {
  return renderParsedTheme(parseThemeMarkdown(markdown), theme, resolveImage, extractThemeFrontmatter(markdown));
}

export function renderParsedTheme(
  nodes: ThemeMarkdownNode[],
  theme: WriteXThemePackage,
  resolveImage: (source: string) => string = source => source,
  frontmatter: ThemeFrontmatter = {},
  portableBody = false,
  targets?: ReadonlyMap<ThemeMarkdownNode, BlockTarget>,
  interactive = false,
): ThemeRenderResult {
  const validation = validateThemePackage(theme);
  if (!validation.ok || !validation.theme) {
    throw new ThemeRenderError(
      `排版 ${theme.manifest?.id ?? "unknown"} 校验失败：${validation.errors.join("；")}`,
      theme.manifest?.id ?? "unknown",
      "document",
      "validation",
    );
  }
  const context: RenderContext = {
    targets,
    blockKeys: interactive ? [] : undefined,
    portableBody,
    theme: validation.theme,
    resolveImage,
    imageSources: [],
    nodeCount: 0,
    heading2Index: 0,
    sections: new Map(nodes.filter(node => node.kind === "heading2").map((node, i) => [node, i + 1])),
  };
  const children = renderArticle(nodes, context, frontmatter);
  context.nodeCount += 1;
  return {
    ...(interactive ? { blockKeys: context.blockKeys } : {}),
    html: compressThemeHtml(component(context, "document", { children })),
    themeId: theme.manifest.id,
    themeVersion: theme.manifest.version,
    imageSources: context.imageSources,
    nodeCount: context.nodeCount,
  };
}
