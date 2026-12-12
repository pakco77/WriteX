import { isEditorialMeasure } from "./proseFormatting.ts";
import {
  escapeThemeHtml, parseThemeMarkdown, type InlineNode, type ThemeMarkdownNode,
} from "./themeMarkdown.ts";

export interface VisualPage { title: string; body: string }
export type VisualMode = "svg" | "video";
export type MeasureText = (text: string, size: number, bold: boolean) => number;
export const CARD_FONT = "'Songti SC','Noto Serif CJK SC','STSong','SimSun',serif";
const segmenter = new Intl.Segmenter("zh-CN", { granularity: "grapheme" });
const words = new Intl.Segmenter("zh-CN", { granularity: "word" });
const graphemes = (text: string) => Array.from(segmenter.segment(text), part => part.segment);

function prose(nodes: InlineNode[]): string {
  return nodes.map(n => "children" in n ? prose(n.children) : n.value).join("")
    .replace(/<\/?u>|==/g, "")
    .replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, "$1")
    .trim();
}

// 优先在标点处分卡。无标点的长句按字素分割，保留表情和组合字符。
function paginate(text: string): string[] {
  const chars = graphemes(text);
  const pages: string[] = [];
  for (let start = 0; start < chars.length;) {
    let end = start, breaks = 0;
    while (end < chars.length && end - start < 84) {
      if (chars[end] === "\n" && ++breaks > 3) break;
      end++;
    }
    if (end < chars.length) {
      for (let i = end; i > start + 35; i--) {
        if (/[。！？；.!?;\n]/u.test(chars[i - 1])) { end = i; break; }
      }
    }
    const content = chars.slice(start, end).join("");
    if (content.trim()) pages.push(content);
    start = end;
  }
  return pages;
}

export function cardPages(markdown: string, title: string): VisualPage[] {
  if (markdown.length > 120_000 || markdown.split("\n", 8001).length > 8000) {
    throw new Error("原稿过长。请选择一节或一篇短稿导出。");
  }
  const pages: VisualPage[] = [];
  let heading = title.trim();
  const add = (text: string) => {
    for (const body of paginate(text.trim())) pages.push({ title: heading, body });
  };
  const visit = (blocks: ThemeMarkdownNode[]) => {
    for (const block of blocks) {
      if (block.kind === "paragraph") add(prose(block.inline));
      else if ("inline" in block) heading = prose(block.inline) || title;
      else if ("items" in block) block.items.forEach(visit);
      else if ("children" in block) {
        if ("title" in block && block.title) add(block.title);
        visit(block.children);
      } else if (block.kind === "table") {
        add([block.header, ...block.rows].map(row => row.map(prose).join(" · ")).join("\n"));
      }
    }
  };
  const text = markdown.replace(/^\uFEFF/, "")
    .replace(/%%[\s\S]*?%%|<!--[\s\S]*?-->|<img\b[^>]*>/gi, "")
    .replace(/^[ \t]+>/gm, ">")
    .replace(/^[ \t]*~{3,}[^\n]*\n[\s\S]*?(?:^[ \t]*~{3,}[ \t]*$|(?![\s\S]))/gm, "");
  visit(parseThemeMarkdown(text));
  return pages;
}

// 标点和前一个词一起测量，避免标点单独出现在行首。
function wordGroups(text: string): string[] {
  const tokens: string[] = [];
  for (const { segment } of words.segment(text)) {
    const previous = tokens.length - (tokens.at(-1) === " " ? 2 : 1);
    const measure = tokens.slice(previous).join("") + segment;
    if (previous >= 0 && isEditorialMeasure(measure)) tokens.splice(previous, tokens.length - previous, measure);
    else if (tokens.length && /^[，。、；：？！）》」”％,.?!%]/.test(segment)) tokens[tokens.length - 1] += segment;
    else tokens.push(segment);
  }
  return tokens;
}

function layout(text: string, sizes: number[], height: number, bold: boolean, measure: MeasureText) {
  const paragraphs = text.split("\n").map(wordGroups);
  for (const size of sizes) {
    const lines: string[] = [];
    const step = Math.round(size * (bold ? 1.35 : 1.55));
    for (const tokens of paragraphs) {
      let row = "";
      for (const token of tokens) {
        const units = measure(token, size, bold) > 884 ? graphemes(token) : [token];
        for (const value of units) {
          if (row && measure(row + value, size, bold) > 884) {
            lines.push(row.trimEnd());
            row = "";
          }
          row += row ? value : value.trimStart();
        }
      }
      lines.push(row);
    }
    if (lines.length * step <= height) return { lines, size, step, height: lines.length * step };
  }
  throw new Error(`${bold ? "标题" : "正文"}超出卡片，请减少字数或换行。`);
}

const xml = (value: string) => escapeThemeHtml(value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, ""));
const pad = (n: number) => String(n).padStart(2, "0");

export function cardSvg(
  page: VisualPage, mode: VisualMode, accent: string, index: number, count: number, measure: MeasureText,
): string {
  if (!page.body.trim()) throw new Error("请填写卡片正文。");
  if (page.body.length > 1400 || page.title.length > 400) throw new Error("文字超出卡片，请减少字数。");
  const color = /^#[0-9a-f]{6}$/i.test(accent) ? accent : "#207654";
  const h = mode === "svg" ? 1440 : 1920;
  const headline = layout(page.title.trim(), [54, 46, 40, 35], 150, true, measure);
  const content = layout(page.body.trim(), [88, 76, 68, 60, 54, 48, 42], h - 565 - headline.height, false, measure);
  const y = Math.round((h - headline.height - content.height - 76) / 2);
  const rows = (part: typeof content, baseline: number, bold: boolean) => part.lines.map((line, i) =>
    `<text x="94" y="${baseline + i * part.step}" font-family="${CARD_FONT}" font-size="${part.size}" font-weight="${bold ? 700 : 400}" fill="${bold ? "#455049" : "#18231f"}" xml:space="preserve">${xml(line)}</text>`
  ).join("");
  const contours = Array.from({ length: 14 }, (_, i) =>
    `<path d="M ${686 + 18 * i} -12 C ${813 + 17 * i} 64 ${741 + 16 * i} ${231 - i * 6} 1092 ${301 - i * 12}"/>`
  ).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${h}" viewBox="0 0 1080 ${h}">
<rect width="1080" height="${h}" fill="#f8f6ef"/>
<path d="M 686 -12 C 813 64 741 231 1092 301 V -12Z" fill="${color}" opacity=".09"/>
<g fill="none" stroke="${color}" stroke-width="1.7" opacity=".52">${contours}</g>
<g transform="translate(93 102)" fill="${color}">
<circle cx="30" cy="30" r="30"/><path d="M 72 0 H 148 L 72 60Z"/>
</g>
${rows(headline, y + headline.size, true)}
<rect x="94" y="${y + headline.height + 23}" width="89" height="7" fill="${color}"/>
${rows(content, y + headline.height + 76 + content.size, false)}
<g transform="translate(94 ${h - 134})">
<rect width="890" height="3" fill="#d4d6ca"/><rect width="${Math.round(890 * index / count)}" height="5" fill="${color}"/>
<text y="61" font-family="Arial,sans-serif" font-weight="bold" font-size="34" fill="#24342b">${pad(index)}<tspan fill="#68756e" font-weight="normal"> / ${pad(count)}</tspan></text>
<g transform="translate(842 42) rotate(30)" stroke="${color}" stroke-width="6">
<path d="M-20 0H20 M0 -20V20 M-14 -14L14 14 M-14 14L14 -14"/>
</g></g></svg>`;
}

export function recordingFormat(supported: (mime: string) => boolean) {
  return [
    { mime: "video/mp4;codecs=avc1.42001f", extension: "mp4" },
    { mime: "video/webm;codecs=vp9", extension: "webm" },
    { mime: "video/webm;codecs=vp8", extension: "webm" },
    { mime: "video/webm", extension: "webm" },
  ].find(({ mime }) => supported(mime));
}

export function videoDuration(total: number, seconds: number): number {
  if (total < 1) throw new Error("请选择要加入短片的段落。");
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > 15) throw new Error("单页时长应为 3 至 15 秒。");
  if (total * seconds > 120) throw new Error("短片时长上限 120 秒，请减少选页或缩短单页时长。");
  return total * seconds;
}

export function downloadName(title: string, extension: string, index?: number): string {
  const safe = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/^[.\s]+|[.\s]+$/g, "");
  const stem = Array.from(safe).slice(0, 50).join("") || "WriteX";
  return `${stem}-${index ? pad(index) : "文字短片"}.${extension}`;
}
