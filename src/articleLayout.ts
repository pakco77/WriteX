import { isEditorialMeasure } from "./proseFormatting.ts";
import { parseInlineMarkdown, type InlineNode, type ThemeMarkdownNode as Block } from "./themeMarkdown.ts";
import type { NoteState } from "./types.ts";

export type ArticleLayoutMode = "source" | "auto";
export interface ArticleLayoutOptions {
  mode: ArticleLayoutMode;
  title: string;
  paletteId?: string;
  blockStyles?: NoteState["blockStyles"];
  interactive?: boolean;
}

export function layoutForNote(state: Pick<NoteState, "articleLayout" | "layoutPalette" | "blockStyles">, path: string): ArticleLayoutOptions {
  return {
    mode: state.articleLayout === "auto" ? "auto" : "source",
    title: (path.split("/").pop() ?? "").replace(/\.md$/i, ""),
    paletteId: state.layoutPalette,
    blockStyles: state.blockStyles,
  };
}

type Paragraph = Extract<Block, { kind: "paragraph" }>;
const para = (sourceText: string): Paragraph => ({ kind: "paragraph", sourceText, inline: parseInlineMarkdown(sourceText) });
const plain = (b: Paragraph) => b.inline.every(x => x.kind === "text") && !/[<>`]|==|\[\[|https?:\/\//i.test(b.sourceText);
const shortLabel = (s: string) => s.length >= 2 && s.length <= 28 && !/[，,。；;：:、！!…\n]/u.test(s) && !/[.。]$/.test(s) && !/^(?:图\s*\d|表\s*\d|figure\b|done$|end$|https?:|\d+$)/i.test(s);
const sectionCue = /^(?:[一二三四五六七八九十百]+[、.．]|第[一二三四五六七八九十\d]+[步章节部分]|\d{1,2}\s*[｜|、]|结语$|总结$|写在最后$|尾声$)/u;
const endsSentence = /[。！？!?；;：:][”’」』）)]?$/u;

function visibleLabel(b: Paragraph): string {
  return b.inline.length === 1 && b.inline[0].kind === "strong" && b.inline[0].children.every(x => x.kind === "text")
    ? b.inline[0].children.map(x => "value" in x ? x.value : "").join("").trim() : b.sourceText.trim();
}
function authoredLabel(b: Paragraph): boolean {
  return b.inline.length === 1 && b.inline[0].kind === "strong" && b.inline[0].children.every(x => x.kind === "text");
}
function possibleSection(b: Paragraph): boolean {
  const s = visibleLabel(b);
  if (!s || s.length > 42 || /\n|^\s*(?:图|表)\s*\d/u.test(s)) return false;
  return authoredLabel(b) || (plain(b) && (shortLabel(s) || sectionCue.test(s)));
}
// Separate a heading pasted on the line above its body; leave ordinary soft wraps together.
function openLines(b: Paragraph): Paragraph[] {
  if (!b.sourceText.includes("\n")) return [b];
  const lines = b.sourceText.split("\n");
  if (!plain(b)) {
    // A bold label on its own line is common; otherwise keep authored multi-line
    // marks, links and code intact instead of reparsing their fragments.
    const head = para(lines[0]), tail = lines.slice(1).join("\n");
    return authoredLabel(head) && possibleSection(head) && tail.trim().length >= 10 ? [head, para(tail)] : [b];
  }
  const out: Paragraph[] = []; let joined = "";
  const flush = () => { if (joined.trim()) out.push(para(joined)); joined = ""; };
  for (let i = 0; i < lines.length; i++) {
    const current = para(lines[i]), next = lines[i + 1]?.trim();
    if (next && next.length >= 10 && possibleSection(current) && (!joined || endsSentence.test(joined.trimEnd()))) {
      flush(); out.push(current);
    } else {
      if (joined && endsSentence.test(joined.trimEnd())) flush();
      joined += (joined ? "\n" : "") + lines[i];
    }
  }
  flush(); return out;
}
function readingParagraphs(b: Paragraph): Paragraph[] {
  if (b.sourceText.length < 155 || !plain(b)) return [b];
  const out: Paragraph[] = []; let start = 0;
  for (const m of b.sourceText.matchAll(/[。！？]+[”’」』）)]?|[.!?]+(?=\s+[A-Z])/gu)) {
    const end = m.index + m[0].length;
    if (end - start >= 68 && b.sourceText.length - end >= 35) { out.push(para(b.sourceText.slice(start, end))); start = end; }
  }
  if (!out.length) return [b];
  out.push(para(b.sourceText.slice(start))); return out;
}
function labelledBlock(b: Paragraph): Block | undefined {
  if (!plain(b)) return;
  const s = b.sourceText.trim();
  if (s.length >= 8 && s.length <= 115 && /^(?:“[^”]+”|「[^」]+」|『[^』]+』|"[^"]+")$/u.test(s)) {
    return { kind: "quoteCard", children: [b], original: b };
  }
  const m = /^(注意[：:]|警告[：:]|提示[：:]|小贴士[：:]|备注[：:])\s*(\S[\s\S]*)$/u.exec(s);
  if (m) return { kind: /^(注意|警告)/.test(m[1]) ? "calloutWarning" : m[1].startsWith("备注") ? "calloutNote" : "calloutTip", title: m[1], children: [para(m[2])], original: b };
}
const segmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });
const noise = /^(?:一个|这个|那个|这些|那些|这次|这里|那里|一段|一下|一定|一些|一样|自己|我们|你们|他们|它们|什么|怎么|因为|所以|然后|但是|不过|只是|已经|还是|没有|就是|可以|需要|觉得|知道|开始|看到|看了|时候|时间|之前|之后|现在|那种|这样|这样子|进行|如果|一直|其实|东西|出来|起来|进去|下来|可能|不是|说的|用了|第一|第二|到了|之间|文章|问题|地方|结果|大伙儿?|咱们|人家|各位|别人|直接|分别|往上|往下|往前|往后|隔壁|折腾|一共|一般|几乎|当然|同样|一直|大概|首先|其次|反而|好像|基本|本来|其实|哪怕|只是|大部分|(?:一|两|几)[个条句话段张种次块本份步层点些侧])$/u;
interface Term { text: string; rank: number; }
function termsFor(blocks: Block[]): Term[] {
  const terms = new Map<string, number>(), counts = new Map<string, number>(), names = new Map<string, number>();
  const take = (s: string, rank: number) => { if (s.length >= 2 && s.length <= 28 && !noise.test(s)) terms.set(s, Math.max(terms.get(s) ?? 0, rank)); };
  for (const b of blocks) {
    if (b.kind !== "paragraph") continue;
    const s = b.inline.map(n => editableText(n) ? n.value : n.kind === "strong" && n.children.length === 1 && n.children[0].kind === "text" ? n.children[0].value : "\n").join("");
    if (!s) continue;
    for (const m of s.matchAll(/[「“]([^」”\s，,。！？]{2,14})[」”]/gu)) take(m[1], 90);
    for (const m of s.matchAll(/(?:^|[，。；：\s])(?:所谓)?([\p{Script=Han}A-Za-z]{2,10})(?:是指|指的是|是从|是衡量|是用来)/gu)) take(m[1], 100);
    for (const m of s.matchAll(/(?:称为|叫做|也叫)([\p{Script=Han}A-Za-z]{2,10})(?=[，。；：\s]|$)/gu)) take(m[1], 95);
    for (const m of s.matchAll(/\b[A-Z]{2,8}\b/g)) take(m[0], 75);
    // Recurrent product names outrank conversational vocabulary. Don't code-style names.
    const named = new Set(Array.from(s.matchAll(/\b[A-Z][A-Za-z0-9-]{2,}(?: [A-Z][A-Za-z0-9-]{1,}){0,2}\b/g), m => m[0]));
    for (const n of named) names.set(n, (names.get(n) ?? 0) + 1);
    const seen = new Set<string>(); let last = "";
    for (const word of segmenter.segment(s)) {
      const w = word.segment, ok = word.isWordLike && /^[\p{Script=Han}]{2,6}$/u.test(w) && !noise.test(w);
      if (ok) { seen.add(w); if (last && last.length + w.length <= 9) seen.add(last + w); last = w; }
      else last = "";
    }
    for (const term of seen) counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  for (const [name, count] of names) if (count >= 2) take(name, 82 + Math.min(count, 5));
  for (const [term, count] of counts) if (count >= (term.length >= 4 ? 2 : 3)) take(term, Math.min(6, count) * 3 + term.length);
  const budget = Math.min(16, Math.max(4, Math.ceil(blocks.reduce((n, b) => n + (b.kind === "paragraph" ? b.sourceText.length : 0), 0) / 280)));
  return [...terms].map(([text, rank]) => ({ text, rank })).sort((a, b) => b.rank - a.rank || b.text.length - a.text.length).slice(0, budget);
}
interface Mark { start: number; end: number; node: InlineNode }
function editableText(n: InlineNode): n is Extract<InlineNode, { kind: "text" }> {
  return n.kind === "text" && !/[<>`]|==|\[\[|https?:\/\//i.test(n.value);
}
function accentText(s: string, terms: Term[], used: Set<string>, budget: { term: boolean; metric: boolean }): InlineNode[] {
  const marks: Mark[] = [];
  const add = (start: number, value: string, kind: "layoutTerm" | "layoutMetric" | "inlineCode") => {
    const end = start + value.length;
    if (marks.some(m => m.start < end && m.end > start)) return false;
    marks.push({ start, end, node: kind === "inlineCode" ? { kind, value, inferred: true } : { kind, value } }); return true;
  };
  // A field is code wherever it appears; don't infer code from ordinary English words.
  for (const m of s.matchAll(/\b(?:[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+|[a-z]+(?:[A-Z][A-Za-z0-9]*)+)\b/g)) add(m.index, m[0], "inlineCode");
  const metric = s.match(/(?<![\w.])\d+(?:[.,]\d+)?[ \t]?(?:毫秒|微秒|秒钟|秒|分钟|小时|倍|万字|%|％|ms\b|GB\b|MB\b|kHz\b|MHz\b|tokens?\/s\b)/iu);
  if (budget.metric && metric && !used.has(metric[0]) && add(metric.index!, metric[0], "layoutMetric")) {
    used.add(metric[0]); budget.metric = false;
  }
  if (budget.term && used.size < 36) for (const term of terms) {
    if (used.has(term.text) || [...used].some(previous => previous.includes(term.text))) continue;
    const pos = s.indexOf(term.text);
    if (pos < 0 || /^[A-Z]/.test(term.text) && (/[A-Za-z0-9_]/.test(s[pos - 1] ?? "") || /[A-Za-z0-9_]/.test(s[pos + term.text.length] ?? ""))) continue;
    if (add(pos, term.text, "layoutTerm")) { used.add(term.text); budget.term = false; break; }
  }
  if (!marks.length) return [{ kind: "text", value: s }];
  const inline: InlineNode[] = []; let pos = 0;
  for (const m of marks.sort((a, b) => a.start - b.start)) { if (m.start > pos) inline.push({ kind: "text", value: s.slice(pos, m.start) }); inline.push(m.node); pos = m.end; }
  if (pos < s.length) inline.push({ kind: "text", value: s.slice(pos) });
  return inline;
}
function accentParagraph(b: Paragraph, terms: Term[], used: Set<string>): Paragraph {
  const boldText = (n: InlineNode) => n.kind === "strong" && n.children.length === 1 && n.children[0].kind === "text" ? n.children[0].value : "";
  const hasMetric = b.inline.some(n => isEditorialMeasure(boldText(n)));
  const key = (value: string) => terms.some(t => t.text === value);
  const budget = { term: !b.inline.some(n => boldText(n).length >= 10 || key(boldText(n))), metric: !hasMetric };
  const inline = b.inline.flatMap<InlineNode>(n => {
    const value = boldText(n);
    if (isEditorialMeasure(value) || (hasMetric && /^[+−-]?\d+(?:[.,]\d+)?$/.test(value))) return [{ kind: "layoutMetric", value, bold: true }];
    if (value && key(value)) { used.add(value); return [{ kind: "layoutTerm", value, bold: true }]; }
    return editableText(n) ? accentText(n.value, terms, used, budget) : [n];
  });
  return { ...b, inline };
}

/** Derive a presentation from the parsed original. Never edit the cache or the note. */
export function inferArticleLayout(original: Block[], articleTitle = "", metadataTitle = ""): Block[] {
  if (!original.some(b => b.kind === "paragraph")) return original;
  const blocks = original.flatMap<Block>(b => b.kind === "paragraph" ? openLines(b) : [b]);
  const title = (metadataTitle || articleTitle).trim(), hasTitle = blocks.some(b => b.kind === "heading1");
  const first = blocks[0];
  if (!hasTitle && first?.kind === "paragraph" && (plain(first) || authoredLabel(first)) && (
    title && visibleLabel(first) === title ||
    !metadataTitle && blocks.length > 1 && shortLabel(visibleLabel(first)) && !sectionCue.test(visibleLabel(first))
  )) {
    blocks[0] = { kind: "heading1", inferred: true, inline: first.inline, sourceText: visibleLabel(first) };
  } else if (!hasTitle && title && !/^(?:未命名|Untitled)(?:[ -]?\d+)?$/i.test(title)) {
    blocks.unshift({ kind: "heading1", inferred: true, inline: [{ kind: "text", value: title }], sourceText: title });
  }
  const manualSections = blocks.some(n => /^heading[2-6]$/.test(n.kind));
  const structured: Block[] = []; let sinceSection = 0;
  const proseCount = blocks.filter(b => b.kind === "paragraph").length;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.kind !== "paragraph") { structured.push(b); continue; }
    const next = blocks[i + 1];
    const previous = blocks[i-1];
    const authoredVerdict = authoredLabel(b) && previous?.kind === "paragraph" && /[：:]\s*$/u.test(previous.sourceText);
    if (!manualSections && !authoredVerdict && next?.kind === "paragraph" && next.sourceText.length >= 8 && possibleSection(b)
      && (i === 0 || blocks[i - 1]?.kind === "heading1" || sinceSection >= 2 || sectionCue.test(visibleLabel(b)) || /[？?]$/.test(visibleLabel(b)))) {
      structured.push({ kind: "heading2", inferred: true, sourceText: visibleLabel(b), inline: b.inline }); sinceSection = 0; continue;
    }
    const feature = labelledBlock(b);
    if (feature) structured.push(feature);
    else {
      // A plain draft need not contain standalone labels. Lift a short, self-contained
      // topic sentence at a real break; consume it once, never write a substitute title.
      const lead = !manualSections && proseCount >= 4 && sinceSection >= 2 && plain(b)
        ? /^([^。！？?!：:\n]{3,23}[。！？?：:])([\s\S]{12,})$/u.exec(b.sourceText) : null;
      if (lead && (/[？?：:]$/u.test(lead[1]) || /^(?:问题|关键|转折|区别|原因|结论|但有|接下来|另一|相反|真正)/u.test(lead[1]))) {
        structured.push({ kind: "heading2", inferred: true, sourceText: lead[1], inline: [{ kind: "text", value: lead[1] }] }, ...readingParagraphs(para(lead[2]))); sinceSection = 0;
      } else structured.push(...readingParagraphs(b));
    }
    sinceSection++;
  }
  const terms = termsFor(structured), used = new Set<string>();
  return structured.map(b => b.kind === "paragraph" ? accentParagraph(b, terms, used) : b);
}
